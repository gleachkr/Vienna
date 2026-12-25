// Reading a repository from a forge's API: resolve the ref to a commit,
// list the proof files with their blob ids, and fetch a file's contents.
// One reader per kind of forge; plain git servers are read by git.ts.

import { i18n } from "../i18n";
import {
  encodePath,
  ForgeError,
  forgeGet,
  type RequestContext,
} from "./http";
import {
  forgejoApi,
  githubApi,
  gitlabApi,
  type RepoSpec,
  withManifest,
} from "./spec";

export interface TreeFile {
  path: string;
  /** Git blob id, used as the cache key for the file's contents. */
  sha: string;
  /** Its size in bytes, where the forge's listing says. */
  size?: number;
}

export interface RepoSnapshot {
  spec: RepoSpec;
  ref: string;
  commit: string;
  files: TreeFile[];
  /** True when the forge listed only part of a very large tree. */
  truncated: boolean;
  /** The opened folder's `vienna.toml`, if it has one; not in `files`. */
  manifest?: TreeFile;
  /**
   * The folder's other files, not loaded: those of a type a plugin
   * declares are, once its plugin.json is read. Absent from a listing
   * saved before there were any.
   */
  others?: TreeFile[];
  /**
   * The files of plugins of its own, under `.vienna/`. Absent from a
   * listing saved before there were any, which is fetched again.
   */
  plugins?: TreeFile[];
  /** When the listing was fetched (ms since the epoch). */
  fetchedAt: number;
}

export interface Reader {
  /** List the repository; `previous` is the listing saved last time. */
  snapshot(
    spec: RepoSpec,
    context: RequestContext,
    previous?: RepoSnapshot,
  ): Promise<RepoSnapshot>;
  read(
    snapshot: RepoSnapshot,
    path: string,
    context: RequestContext,
  ): Promise<string>;
  /** A file's bytes, as they are: an image, say, which a plugin reads. */
  readBytes(
    snapshot: RepoSnapshot,
    path: string,
    context: RequestContext,
  ): Promise<Uint8Array>;
}

/** A file in a listing, of any kind, by its path. */
export function fileIn(
  snapshot: RepoSnapshot,
  path: string,
): TreeFile | undefined {
  const { files, others = [], plugins = [], manifest } = snapshot;
  return [
    ...files,
    ...others,
    ...plugins,
    ...(manifest ? [manifest] : []),
  ].find((f) => f.path === path);
}

/** An entry's size, if its listing gives one. */
const sizeOf = (entry: Record<string, unknown>) =>
  typeof entry.size === "number" ? { size: entry.size } : {};

const bytesOf = async (response: Response) =>
  new Uint8Array(await response.arrayBuffer());

/** Keep the proof files under the spec's folder, sorted, as a snapshot. */
export function snapshotOf(
  spec: RepoSpec,
  ref: string,
  commit: string,
  entries: Iterable<TreeFile>,
  truncated: boolean,
): RepoSnapshot {
  const prefix = spec.path ? `${spec.path}/` : "";
  const { files, manifest, others, plugins } = withManifest(entries, prefix);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    spec,
    ref,
    commit,
    files,
    others,
    plugins,
    truncated,
    fetchedAt: Date.now(),
    ...(manifest ? { manifest } : {}),
  };
}

// ------------------------------------------------------------------ GitHub
//
// The REST API resolves the ref and lists the tree in two or three
// requests. Anonymous reads of contents go to raw.githubusercontent.com,
// which doesn't count against the API's limit; signed in, contents come
// from the API, because the raw host refuses a token across origins.

/** A file on GitHub, as it is: by its blob signed in, else raw. */
async function githubRaw(
  snapshot: RepoSnapshot,
  path: string,
  context: RequestContext,
): Promise<Response> {
  const { spec, commit } = snapshot;
  if (context.token) {
    const sha = fileIn(snapshot, path)?.sha;
    if (sha) {
      const url = `${githubApi(spec)}/git/blobs/${sha}`;
      return forgeGet(url, context, "application/vnd.github.raw+json");
    }
  }
  const url = `https://raw.githubusercontent.com/${spec.owner}/${spec.repo}/${commit}/${encodePath(path)}`;
  return forgeGet(url, { ...context, token: null });
}

export const github: Reader = {
  async snapshot(spec, context) {
    const base = githubApi(spec);
    let ref = spec.ref;
    if (!ref) {
      const info = await (
        await forgeGet(base, context, "application/vnd.github+json")
      ).json();
      ref = String(info.default_branch);
    }
    const commit = (
      await (
        await forgeGet(
          `${base}/commits/${encodeURIComponent(ref)}`,
          context,
          "application/vnd.github.sha",
        )
      ).text()
    ).trim();
    const tree = await (
      await forgeGet(
        `${base}/git/trees/${commit}?recursive=1`,
        context,
        "application/vnd.github+json",
      )
    ).json();
    const entries: TreeFile[] = [];
    for (const entry of tree.tree as Array<Record<string, unknown>>) {
      if (entry.type !== "blob") continue;
      entries.push({
        path: String(entry.path),
        sha: String(entry.sha),
        ...sizeOf(entry),
      });
    }
    return snapshotOf(spec, ref, commit, entries, Boolean(tree.truncated));
  },

  async read(snapshot, path, context) {
    return (await githubRaw(snapshot, path, context)).text();
  },

  async readBytes(snapshot, path, context) {
    return bytesOf(await githubRaw(snapshot, path, context));
  },
};

// ------------------------------------------------------------------ GitLab
//
// Projects are named by their full path, URL-encoded as one segment. The
// tree is listed a hundred entries a page, limited to the folder opened.

/** Pages of a hundred entries GitLab is asked for before giving up. */
const GITLAB_MAX_PAGES = 100;

/** The next page's URL, if it's on the same host (the token goes too). */
export function nextLink(response: Response, base: string): string | null {
  const link = response.headers.get("link") ?? "";
  const match = link.match(/<([^>]+)>;\s*rel="next"/);
  if (!match) return null;
  const next = new URL(match[1] as string, base);
  return next.origin === new URL(base).origin ? next.href : null;
}

export const gitlab: Reader = {
  async snapshot(spec, context) {
    const base = gitlabApi(spec);
    let ref = spec.ref;
    if (!ref) {
      const info = await (await forgeGet(base, context)).json();
      if (!info.default_branch) {
        throw new ForgeError(
          i18n.t("That repository is empty."),
          "not-found",
        );
      }
      ref = String(info.default_branch);
    }
    const commit = String(
      (
        await (
          await forgeGet(
            `${base}/repository/commits/${encodeURIComponent(ref)}`,
            context,
          )
        ).json()
      ).id,
    );
    const params = new URLSearchParams({
      recursive: "true",
      ref: commit,
      per_page: "100",
      pagination: "keyset",
    });
    if (spec.path) params.set("path", spec.path);
    let url: string | null = `${base}/repository/tree?${params}`;
    const entries: TreeFile[] = [];
    let pages = 0;
    while (url && pages < GITLAB_MAX_PAGES) {
      const response = await forgeGet(url, context);
      for (const entry of (await response.json()) as Array<
        Record<string, unknown>
      >) {
        if (entry.type !== "blob") continue;
        entries.push({
          path: String(entry.path),
          sha: String(entry.id),
        });
      }
      url = nextLink(response, base);
      pages++;
    }
    return snapshotOf(spec, ref, commit, entries, url !== null);
  },

  async read(snapshot, path, context) {
    return (await gitlabRaw(snapshot, path, context)).text();
  },

  async readBytes(snapshot, path, context) {
    return bytesOf(await gitlabRaw(snapshot, path, context));
  },
};

// ----------------------------------------------------------------- Forgejo
//
// Forgejo and Gitea (Codeberg among them) list a tree a thousand entries a
// page, the whole repository at once.

const FORGEJO_PAGE = 1000;
const FORGEJO_MAX_PAGES = 20;

export const forgejo: Reader = {
  async snapshot(spec, context) {
    const base = forgejoApi(spec);
    let ref = spec.ref;
    if (!ref) {
      const info = await (await forgeGet(base, context)).json();
      ref = String(info.default_branch);
    }
    const commits = await (
      await forgeGet(
        `${base}/commits?${new URLSearchParams({
          sha: ref,
          limit: "1",
          stat: "false",
          verification: "false",
          files: "false",
        })}`,
        context,
      )
    ).json();
    const commit = Array.isArray(commits) ? commits[0]?.sha : undefined;
    if (!commit) {
      throw new ForgeError(
        i18n.t("There are no commits on {ref}.", { ref }),
        "not-found",
      );
    }
    // Forgejo marks every page but the empty one after the last as
    // truncated, so the total count says when the listing is complete.
    const entries: TreeFile[] = [];
    let total = Number.POSITIVE_INFINITY;
    for (let page = 1; page <= FORGEJO_MAX_PAGES; page++) {
      const tree = await (
        await forgeGet(
          `${base}/git/trees/${commit}?recursive=true&per_page=${FORGEJO_PAGE}&page=${page}`,
          context,
        )
      ).json();
      const listed = (tree.tree ?? []) as Array<Record<string, unknown>>;
      for (const entry of listed) {
        if (entry.type !== "blob") continue;
        entries.push({
          path: String(entry.path),
          sha: String(entry.sha),
          ...sizeOf(entry),
        });
      }
      total = Number(tree.total_count ?? 0);
      if (!tree.truncated || page * FORGEJO_PAGE >= total || !listed.length)
        break;
    }
    const truncated = FORGEJO_MAX_PAGES * FORGEJO_PAGE < total;
    return snapshotOf(spec, ref, String(commit), entries, truncated);
  },

  async read(snapshot, path, context) {
    return (await forgejoRaw(snapshot, path, context)).text();
  },

  async readBytes(snapshot, path, context) {
    return bytesOf(await forgejoRaw(snapshot, path, context));
  },
};

function gitlabRaw(
  snapshot: RepoSnapshot,
  path: string,
  context: RequestContext,
): Promise<Response> {
  const url = `${gitlabApi(snapshot.spec)}/repository/files/${encodeURIComponent(path)}/raw?ref=${snapshot.commit}`;
  return forgeGet(url, context);
}

function forgejoRaw(
  snapshot: RepoSnapshot,
  path: string,
  context: RequestContext,
): Promise<Response> {
  const url = `${forgejoApi(snapshot.spec)}/raw/${encodePath(path)}?ref=${snapshot.commit}`;
  return forgeGet(url, context);
}
