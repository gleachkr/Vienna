// What the workbench opens: a source of proof files. A repository on a
// forge, a plain git server, or a folder on this computer all look the
// same from here.

import {
  type LoadedSnapshot,
  loadSnapshot,
  saveSnapshot,
} from "../snapshots";
import { forgeName, signInTarget, tokenFor } from "./auth";
import { type Change, committerFor } from "./commit";
import { config } from "./config";
import {
  type Fetch,
  ForgeError,
  mirrorBase,
  type RequestContext,
  routed,
} from "./http";
import {
  forgejo,
  github,
  gitlab,
  type Reader,
  type RepoSnapshot,
  type TreeFile,
} from "./readers";
import {
  type Log,
  mergeRequestUrl,
  type Refs,
  readLog,
  readRefs,
} from "./refs";
import {
  type ForgeKind,
  formatRepoSpec,
  GITHUB,
  kindOf,
  originOf,
  type RepoSpec,
  rememberKind,
  repoName,
} from "./spec";

export interface Source {
  /** Keys the language server's URIs, and the person's edits unless... */
  key: string;
  /** ...edits are kept per branch: the key for a branch's. */
  editsKey?: (ref: string) => string;
  /** Where edits were kept before they were kept per branch. */
  legacyEditsKey?: string;
  /** The header: the repository's name, or the folder's. */
  title: string;
  /** What a link names to open this again (`#<text>`, see route.ts). */
  text: string;
  /** How the welcome screen lists it, if not by `text`. */
  recentLabel?: string;
  /**
   * The folder within it that was opened, if any. Settled by `load`: in
   * `@feature/x/spec`, the forge says whether `x` is part of the branch.
   */
  folder?: string;
  /** Who it comes from, for "Reload from …": "GitHub", say. */
  origin: string;
  /** A folder on this computer, or its files copied into the browser. */
  local?: "folder" | "copy";
  /** The host to sign in to when it needs signing in. */
  host?: string;
  /** Whether file contents are immutable per blob id (so worth caching). */
  cacheable: boolean;
  /** Set when edits are written back (a folder opened read-write). */
  write?: (path: string, text: string) => Promise<void>;
  /** With `write`: make a new, empty file, refusing one that exists. */
  create?: (path: string) => Promise<void>;
  /** With `write`: delete a file (a new one, discarded). */
  remove?: (path: string) => Promise<void>;
  /**
   * With `write`: a file's text as it is now (null if it's gone), to check
   * nothing else has changed it before writing over it.
   */
  peek?: (path: string) => Promise<string | null>;
  load(options: { fresh?: boolean }): Promise<LoadedSnapshot>;
  read(snapshot: RepoSnapshot, file: TreeFile): Promise<string>;
  /** A file's bytes as they are (an image a plugin reads, say). */
  readBytes(snapshot: RepoSnapshot, file: TreeFile): Promise<Uint8Array>;
  /**
   * Committing, where the source can take commits: not folders, and not a
   * forge this site can't sign in to.
   */
  commits?: {
    /** Throws a CommitRefusal if committing here can't work. */
    prepare(snapshot: RepoSnapshot): Promise<void>;
    /** Commit every change; returns the new commit's id. */
    commit(
      snapshot: RepoSnapshot,
      changes: Change[],
      message: string,
    ): Promise<string>;
  };
  /** Its branches, tags and history: not a folder's. */
  git?: {
    kind: ForgeKind;
    refs(): Promise<Refs>;
    /** A page of a ref's commits, from 1; null where there's no telling. */
    log(ref: string, page: number): Promise<Log | null>;
    /**
     * What a link names to open `ref`, at the folder open now. The default
     * branch goes unnamed, as it does when the repository is opened.
     */
    textAt(ref: string, defaultBranch?: string): string;
    /** The forge's page for merging `branch` (null: for all of them). */
    mergeRequestUrl(branch: string | null): string | null;
  };
  /** Keep a listing as the saved one (after a commit, say). */
  save?(snapshot: RepoSnapshot): Promise<void>;
}

/**
 * Ask a host Vienna doesn't know what it runs: Forgejo and Gitea answer
 * `/api/v1/version`; GitLab answers `/api/v4/version` with 401 when not
 * signed in. Anything else, or a host that allows no cross-origin requests,
 * is read with git.
 */
export async function detectKind(
  host: string,
  fetchFn: Fetch = fetch,
): Promise<ForgeKind> {
  const probe = async (path: string) => {
    try {
      return await fetchFn(routed(`${originOf(host)}${path}`));
    } catch {
      return null;
    }
  };
  const forgejoVersion = await probe("/api/v1/version");
  if (forgejoVersion?.ok) {
    const body = await forgejoVersion.json().catch(() => null);
    if (body && typeof body.version === "string") return "forgejo";
  }
  const gitlabVersion = await probe("/api/v4/version");
  if (gitlabVersion && [200, 401].includes(gitlabVersion.status))
    return "gitlab";
  return "git";
}

/** Fix up a spec parsed before its host's kind was known. */
export function respell(spec: RepoSpec, kind: ForgeKind): RepoSpec {
  if (kind !== "forgejo" && kind !== "github") {
    return kind === "git"
      ? spec
      : { ...spec, repo: spec.repo.replace(/\.git$/, "") };
  }
  // Flat forges: owner/repo, and the rest is a folder.
  const parts = [...spec.owner.split("/"), spec.repo];
  if (parts.length <= 2)
    return { ...spec, repo: spec.repo.replace(/\.git$/, "") };
  const respelled: RepoSpec = {
    host: spec.host,
    owner: parts[0] as string,
    repo: (parts[1] as string).replace(/\.git$/, ""),
  };
  if (spec.ref) respelled.ref = spec.ref;
  const folder = [...parts.slice(2), ...(spec.path ? [spec.path] : [])];
  if (folder.length) respelled.path = folder.join("/");
  return respelled;
}

/**
 * The ways to read `ref/folder` as a branch and a folder. A branch's name
 * may have slashes (`feature/x`), and nothing in an address says where it
 * ends, so each split is a guess, shortest branch first.
 */
export function splits(spec: RepoSpec): RepoSpec[] {
  if (!spec.ref || !spec.path) return [spec];
  const parts = spec.path.split("/");
  const all = [spec];
  for (let i = 1; i <= parts.length; i++) {
    const split: RepoSpec = {
      ...spec,
      ref: [spec.ref, ...parts.slice(0, i)].join("/"),
    };
    const rest = parts.slice(i).join("/");
    if (rest) split.path = rest;
    else delete split.path;
    all.push(split);
  }
  return all;
}

/**
 * List the repository, asking the forge which split of the address names a
 * branch (or tag): the one that worked last time first, then the rest in
 * turn. Git keeps no branch `a` beside a branch `a/b`, so at most one
 * branch fits.
 */
export async function snapshotAt(
  spec: RepoSpec,
  saved: RepoSnapshot | undefined,
  list: (spec: RepoSpec) => Promise<RepoSnapshot>,
): Promise<RepoSnapshot> {
  const tries = splits(spec);
  const last = tries.findIndex((split) => split.ref === saved?.spec.ref);
  if (last > 0) tries.unshift(...tries.splice(last, 1));
  let first: unknown;
  for (const split of tries) {
    try {
      return await list(split);
    } catch (error) {
      if (!(error instanceof ForgeError && error.kind === "not-found"))
        throw error;
      first ??= error;
    }
  }
  throw first;
}

const READERS: Record<Exclude<ForgeKind, "git">, Reader> = {
  github,
  gitlab,
  forgejo,
};

async function readerFor(kind: ForgeKind): Promise<Reader> {
  if (kind === "git") return (await import("./git")).git;
  return READERS[kind];
}

export async function remoteSource(parsed: RepoSpec): Promise<Source> {
  // A `.git` path on a host that isn't a known forge names a git server:
  // no need to ask the host for an API first.
  let kind =
    kindOf(parsed.host) ?? (parsed.repo.endsWith(".git") ? "git" : undefined);
  if (!kind) {
    kind = await detectKind(parsed.host);
    rememberKind(parsed.host, kind);
  }
  const spec = respell(parsed, kind);
  const reader = await readerFor(kind);
  const name = forgeName(spec.host);
  const context = async (): Promise<RequestContext> => ({
    name,
    host: spec.host,
    token: kind === "git" ? null : await tokenFor(spec.host),
  });
  const text = formatRepoSpec(spec);
  // Listings from a mirror, or seen by a signed-in account, are kept
  // apart from the public ones.
  const snapshotKey = (token: string | null | undefined) =>
    [mirrorBase() ?? "", token ? "signed-in" : "", text]
      .filter(Boolean)
      .join(" ");
  // Plain `owner/name` on GitHub, as before other forges.
  const key = repoName(spec);
  const source: Source = {
    key,
    editsKey: (ref) => `${key}@${ref}`,
    // Edits from before, made on whichever branch, are offered to the
    // default branch only.
    legacyEditsKey: spec.ref ? undefined : key,
    title: repoName(spec),
    text,
    // Until the forge has said where the branch's name ends.
    folder: spec.path,
    origin: name,
    host: spec.host,
    cacheable: true,
    async load(options) {
      const ctx = await context();
      const loaded = await loadSnapshot(
        snapshotKey(ctx.token),
        (saved) =>
          snapshotAt(spec, saved, (split) =>
            reader.snapshot(
              split,
              ctx,
              saved?.spec.ref === split.ref ? saved : undefined,
            ),
          ),
        options,
      );
      source.folder = loaded.snapshot.spec.path;
      return loaded;
    },
    async read(snapshot, file) {
      return reader.read(snapshot, file.path, await context());
    },
    async readBytes(snapshot, file) {
      return reader.readBytes(snapshot, file.path, await context());
    },
    // A forge takes commits only from someone signed in; a git server asks
    // for a user name and password itself.
    commits:
      kind === "git" || signInTarget(spec.host)
        ? {
            async prepare(snapshot) {
              await (await committerFor(kind)).prepare(
                snapshot,
                await context(),
              );
            },
            async commit(snapshot, changes, message) {
              const committer = await committerFor(kind);
              return committer.commit(
                snapshot,
                changes,
                message,
                await context(),
              );
            },
          }
        : undefined,
    git: {
      kind,
      refs: async () => readRefs(kind, spec, await context()),
      log: async (ref, page) =>
        readLog(kind, spec, ref, page, await context()),
      textAt(ref, defaultBranch) {
        const at: RepoSpec = {
          host: spec.host,
          owner: spec.owner,
          repo: spec.repo,
        };
        if (ref !== defaultBranch) at.ref = ref;
        if (source.folder) at.path = source.folder;
        return formatRepoSpec(at);
      },
      mergeRequestUrl: (branch) => mergeRequestUrl(kind, spec, branch),
    },
    async save(snapshot) {
      await saveSnapshot(snapshotKey((await context()).token), snapshot);
    },
  };
  return source;
}

/** Whether a GitHub repository might be hidden because the app isn't installed. */
export const installUrl = (host: string) =>
  host === GITHUB && config.github.app
    ? `https://github.com/apps/${config.github.app}/installations/new`
    : null;
