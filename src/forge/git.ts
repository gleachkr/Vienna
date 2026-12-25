// Git servers without a forge, such as `git http-backend` behind a web
// server, read with git's own HTTP protocol (isomorphic-git). Vienna talks
// to the server directly, so the server must allow Vienna's origin (CORS,
// on every answer); credentials, if it wants them, go only there.
//
// One request asks the server which commit the ref names; if it's the one
// already listed, nothing more is fetched. Otherwise a shallow clone of
// that one commit, kept in memory, gives the listing and the contents.
// This module and isomorphic-git load only when a git server is opened.

import { Buffer } from "buffer";
import { i18n } from "../i18n";
import { messageOf } from "../text";
import { account } from "./auth";
import {
  type Change,
  CommitRefusal,
  type Committer,
  checkUpstream,
  moved,
} from "./commit";
import { ForgeError, routed } from "./http";
import { MemoryFS } from "./memfs";
import {
  fileIn,
  type Reader,
  type RepoSnapshot,
  snapshotOf,
  type TreeFile,
} from "./readers";
import type { Refs } from "./refs";
import { originOf, type RepoSpec } from "./spec";

// isomorphic-git expects Node's Buffer as a global.
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
const [isogit, { default: http }] = await Promise.all([
  import("isomorphic-git"),
  import("isomorphic-git/http/web"),
]);

const urlOf = (spec: RepoSpec) =>
  routed(`${originOf(spec.host)}/${spec.owner}/${spec.repo}`);

/** The saved credentials for a host, as a basic authorization header. */
function headersFor(host: string): Record<string, string> {
  const saved = account(host);
  if (!saved?.basic) return {};
  const bytes = new TextEncoder().encode(`${saved.user}:${saved.token}`);
  return { Authorization: `Basic ${btoa(String.fromCharCode(...bytes))}` };
}

/** Clones made this session, by commit, for reading contents. */
const clones = new Map<string, MemoryFS>();

/** Every ref the server has. */
async function serverRefs(spec: RepoSpec) {
  try {
    return await isogit.listServerRefs({
      http,
      url: urlOf(spec),
      headers: headersFor(spec.host),
      symrefs: true,
      peelTags: true,
    });
  } catch (error) {
    throw explain(error, spec);
  }
}

/** The server's branches and tags. */
export async function gitRefs(spec: RepoSpec): Promise<Refs> {
  const refs = await serverRefs(spec);
  const under = (prefix: string) =>
    refs
      .filter((r) => r.ref.startsWith(prefix))
      .map((r) => ({
        name: r.ref.slice(prefix.length),
        commit: r.peeled ?? r.oid,
      }));
  const head = refs.find((r) => r.ref === "HEAD")?.target ?? "";
  return {
    branches: under("refs/heads/"),
    tags: under("refs/tags/"),
    default: head.replace(/^refs\/heads\//, ""),
    truncated: false,
  };
}

async function resolve(spec: RepoSpec): Promise<{
  ref: string;
  fetchRef: string;
  commit: string;
  branch: boolean;
}> {
  const refs = await serverRefs(spec);
  const find = (name: string) => refs.find((r) => r.ref === name);
  if (!spec.ref) {
    const head = find("HEAD");
    if (!head)
      throw new ForgeError(i18n.t("That repository is empty."), "not-found");
    const branch = head.target?.replace(/^refs\/heads\//, "") ?? "HEAD";
    return {
      ref: branch,
      fetchRef: branch,
      commit: head.oid,
      branch: !!head.target,
    };
  }
  const branch = find(`refs/heads/${spec.ref}`);
  if (branch) {
    return {
      ref: spec.ref,
      fetchRef: spec.ref,
      commit: branch.oid,
      branch: true,
    };
  }
  const tag = find(`refs/tags/${spec.ref}`);
  if (tag) {
    return {
      ref: spec.ref,
      fetchRef: spec.ref,
      commit: tag.peeled ?? tag.oid,
      branch: false,
    };
  }
  throw new ForgeError(
    i18n.t(
      "{host} has no branch or tag called {ref}. (Plain git servers can open branches and tags, not single commits.)",
      { host: spec.host, ref: spec.ref },
    ),
    "not-found",
    spec.host,
  );
}

function explain(error: unknown, spec: RepoSpec): ForgeError {
  if (error instanceof ForgeError) return error;
  const data = (error as { data?: { statusCode?: number } }).data;
  const status = data?.statusCode;
  if (status === 401 || status === 403) {
    return new ForgeError(
      account(spec.host)
        ? i18n.t("{host} didn't accept your user name and password.", {
            host: spec.host,
          })
        : i18n.t("{name} asks you to sign in for that repository.", {
            name: spec.host,
          }),
      "unauthorized",
      spec.host,
      true,
    );
  }
  if (status === 404) {
    return new ForgeError(
      i18n.t("{host} couldn't find that repository.", { host: spec.host }),
      "not-found",
      spec.host,
    );
  }
  if (error instanceof TypeError && /fetch|network/i.test(error.message)) {
    return new ForgeError(
      i18n.t(
        "Couldn't reach {host}. If the server is up, it may not allow requests from this page: it needs to send Vienna's origin in Access-Control-Allow-Origin, on every answer.",
        { host: spec.host },
      ),
      "network",
      spec.host,
    );
  }
  return new ForgeError(
    i18n.t("Reading {host} with git failed: {reason}", {
      host: spec.host,
      reason: messageOf(error),
    }),
    "other",
    spec.host,
  );
}

/**
 * A clone of a ref, wanted at `commit`. The ref may have moved on since
 * `commit` was seen: the clone is kept under the commit it holds, and
 * `at` says which that is.
 */
async function cloneAt(
  spec: RepoSpec,
  fetchRef: string,
  commit: string,
): Promise<{ fs: MemoryFS; at: string }> {
  const cached = clones.get(commit);
  if (cached) return { fs: cached, at: commit };
  const fs = new MemoryFS();
  try {
    await isogit.clone({
      fs,
      http,
      dir: "/",
      url: urlOf(spec),
      headers: headersFor(spec.host),
      ref: fetchRef,
      singleBranch: true,
      depth: 1,
      noCheckout: true,
      noTags: true,
    });
  } catch (error) {
    throw explain(error, spec);
  }
  const at = await isogit.resolveRef({ fs, dir: "/", ref: "HEAD" });
  clones.set(at, fs);
  return { fs, at };
}

/** Every blob under a tree, with its path. */
async function listTree(
  fs: MemoryFS,
  oid: string,
  prefix = "",
): Promise<TreeFile[]> {
  const { tree } = await isogit.readTree({ fs, dir: "/", oid });
  const files: TreeFile[] = [];
  for (const entry of tree) {
    const path = prefix + entry.path;
    if (entry.type === "tree") {
      files.push(...(await listTree(fs, entry.oid, `${path}/`)));
    } else if (entry.type === "blob") {
      files.push({ path, sha: entry.oid });
    }
  }
  return files;
}

export const git: Reader = {
  async snapshot(spec, _context, previous) {
    const { ref, fetchRef, commit } = await resolve(spec);
    if (previous?.commit === commit && previous.plugins) {
      return { ...previous, ref, fetchedAt: Date.now() };
    }
    const { fs, at } = await cloneAt(spec, fetchRef, commit);
    const files = await listTree(fs, at);
    return snapshotOf(spec, ref, at, files, false);
  },

  async read(snapshot: RepoSnapshot, path: string, context) {
    return new TextDecoder().decode(
      await git.readBytes(snapshot, path, context),
    );
  },

  async readBytes(snapshot: RepoSnapshot, path: string) {
    const file = fileIn(snapshot, path);
    if (!file)
      throw new ForgeError(i18n.t("{path} isn't in this listing.", { path }));
    const { fs } = await cloneAt(
      snapshot.spec,
      snapshot.ref,
      snapshot.commit,
    );
    try {
      const { blob } = await isogit.readBlob({ fs, dir: "/", oid: file.sha });
      return blob;
    } catch {
      // The branch moved on since it was listed, and the file with it.
      throw new ForgeError(
        i18n.t(
          "{path} has changed on {host} since it was listed. Reload to read it again.",
          { path, host: snapshot.spec.host },
        ),
      );
    }
  },
};

// ---------------------------------------------------------------- commits
//
// A commit is built in the clone of the branch's head, without a checkout:
// the new blobs, the trees along each changed path rewritten, and a commit
// on top of the head, which is then pushed. Pushing needs the server to
// allow it (git-receive-pack) from Vienna's origin, as reading does.

/** The blob at a path in a tree, or null. */
async function blobAtPath(
  fs: MemoryFS,
  tree: string,
  path: string,
): Promise<string | null> {
  let oid = tree;
  const parts = path.split("/");
  for (const [i, part] of parts.entries()) {
    const entries = (await isogit.readTree({ fs, dir: "/", oid })).tree;
    const entry = entries.find((e) => e.path === part);
    if (!entry) return null;
    // Anything at the path counts, a folder too: a new file there would
    // replace it.
    if (i === parts.length - 1) return entry.oid;
    if (entry.type !== "tree") return null;
    oid = entry.oid;
  }
  return null;
}

/** Git's order for a tree's entries: by name, a folder's as if ending "/". */
function treeOrder(a: { path: string; type: string }, b: typeof a): number {
  const key = (e: typeof a) => (e.type === "tree" ? `${e.path}/` : e.path);
  const [x, y] = [key(a), key(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * A tree with these blobs put at these paths (relative to it); `tree` null
 * for a folder that doesn't exist yet.
 */
async function withBlobs(
  fs: MemoryFS,
  tree: string | null,
  blobs: ReadonlyMap<string, string>,
): Promise<string> {
  const entries = tree
    ? (await isogit.readTree({ fs, dir: "/", oid: tree })).tree
    : [];
  const nested = new Map<string, Map<string, string>>();
  const updated = entries.map((entry) => ({ ...entry }));
  for (const [path, oid] of blobs) {
    const slash = path.indexOf("/");
    if (slash < 0) {
      const entry = updated.find((e) => e.path === path);
      if (entry && entry.type !== "blob")
        throw new ForgeError(
          i18n.t("{path} is a folder at the head, not a file.", { path }),
        );
      if (entry) entry.oid = oid;
      else updated.push({ mode: "100644", path, oid, type: "blob" });
      continue;
    }
    const dir = path.slice(0, slash);
    const inner = nested.get(dir) ?? new Map<string, string>();
    inner.set(path.slice(slash + 1), oid);
    nested.set(dir, inner);
  }
  for (const [dir, inner] of nested) {
    const entry = updated.find((e) => e.path === dir);
    if (entry && entry.type !== "tree")
      throw new ForgeError(
        i18n.t("{path} is a file at the head, not a folder.", { path: dir }),
      );
    const oid = await withBlobs(fs, entry?.oid ?? null, inner);
    if (entry) entry.oid = oid;
    else updated.push({ mode: "040000", path: dir, oid, type: "tree" });
  }
  return isogit.writeTree({ fs, dir: "/", tree: updated.sort(treeOrder) });
}

/** The account to commit with and the branch's head, or a refusal. */
async function signedInBranch(snapshot: RepoSnapshot) {
  const { spec } = snapshot;
  const signedIn = account(spec.host);
  if (!signedIn?.basic) {
    throw new CommitRefusal(
      i18n.t("Sign in to {name} to commit.", { name: spec.host }),
      "credentials",
    );
  }
  const head = await resolve({ ...spec, ref: snapshot.ref });
  if (!head.branch) {
    throw new CommitRefusal(
      i18n.t(
        "{ref} isn't a branch (it's a tag), and only a branch can take a commit.",
        { ref: head.ref },
      ),
    );
  }
  return { signedIn, head };
}

export const gitCommitter: Committer = {
  async prepare(snapshot) {
    await signedInBranch(snapshot);
  },

  async commit(snapshot, changes: Change[], message) {
    const { spec } = snapshot;
    const { signedIn, head } = await signedInBranch(snapshot);
    const { fs, at } = await cloneAt(spec, head.fetchRef, head.commit);
    if (at !== head.commit) throw moved(head.ref);
    const parent = await isogit.readCommit({
      fs,
      dir: "/",
      oid: head.commit,
    });
    await checkUpstream(changes, (path) =>
      blobAtPath(fs, parent.commit.tree, path),
    );
    const blobs = new Map<string, string>();
    for (const change of changes) {
      blobs.set(
        change.path,
        await isogit.writeBlob({
          fs,
          dir: "/",
          blob: new TextEncoder().encode(change.text),
        }),
      );
    }
    const tree = await withBlobs(fs, parent.commit.tree, blobs);
    const now = new Date();
    const who = {
      name: signedIn.user,
      email: "",
      timestamp: Math.floor(now.getTime() / 1000),
      timezoneOffset: now.getTimezoneOffset(),
    };
    const oid = await isogit.writeCommit({
      fs,
      dir: "/",
      commit: {
        message: `${message.trim()}\n`,
        tree,
        parent: [head.commit],
        author: who,
        committer: who,
      },
    });
    const local = `refs/heads/${head.ref}`;
    await isogit.writeRef({
      fs,
      dir: "/",
      ref: local,
      value: oid,
      force: true,
    });
    let result: Awaited<ReturnType<typeof isogit.push>>;
    try {
      result = await isogit.push({
        fs,
        http,
        dir: "/",
        url: urlOf(spec),
        headers: headersFor(spec.host),
        ref: local,
        remoteRef: local,
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "PushRejectedError") throw moved(head.ref);
      throw explain(error, spec);
    }
    if (!result.ok) {
      const why = result.error ?? Object.values(result.refs)[0]?.error;
      throw new ForgeError(
        i18n.t("{host} refused the push: {reason}", {
          host: spec.host,
          reason: why,
        }),
      );
    }
    // The clone now holds the new commit; reading it needs nothing more.
    clones.set(oid, fs);
    return oid;
  },
};
