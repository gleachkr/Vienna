// A repository's branches, tags and history, for the plugins that ask for
// them (the `git` permission, src/git.ts), and the forge's own page for
// asking to merge a branch.

import { encodePath, forgeGet, type RequestContext } from "./http";
import { nextLink } from "./readers";
import {
  type ForgeKind,
  forgejoApi,
  githubApi,
  gitlabApi,
  originOf,
  type RepoSpec,
} from "./spec";

export interface NamedRef {
  name: string;
  commit: string;
}

export interface Refs {
  branches: NamedRef[];
  tags: NamedRef[];
  /** The default branch. */
  default: string;
  /** There are more than these. */
  truncated: boolean;
}

export interface LogEntry {
  id: string;
  /** Its parents' ids. */
  parents: string[];
  /** The message's first line. */
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
}

export interface Log {
  commits: LogEntry[];
  /** There's another page. */
  more: boolean;
}

/** How many commits are in a page of the log. */
const LOG_PAGE = 30;

type Json = Record<string, unknown>;

/** Pages of branches (or tags) asked for before giving up. */
const MAX_PAGES = 10;

/** Every entry of a paged list, up to MAX_PAGES. */
async function every(
  first: string,
  context: RequestContext,
): Promise<{ entries: Json[]; truncated: boolean }> {
  const entries: Json[] = [];
  let url: string | null = first;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const response = await forgeGet(url, context);
    entries.push(...((await response.json()) as Json[]));
    url = nextLink(response, first);
  }
  return { entries, truncated: url !== null };
}

const named = (entries: Json[], id: "sha" | "id"): NamedRef[] =>
  entries.map((entry) => ({
    name: String(entry.name),
    commit: String((entry.commit as Json | null)?.[id] ?? ""),
  }));

async function refsAt(
  api: string,
  lists: string,
  size: string,
  ids: { branch: "sha" | "id"; tag: "sha" | "id" },
  context: RequestContext,
): Promise<Refs> {
  const [info, branches, tags] = await Promise.all([
    forgeGet(api, context).then((r) => r.json() as Promise<Json>),
    every(`${api}${lists}/branches?${size}`, context),
    every(`${api}${lists}/tags?${size}`, context),
  ]);
  return {
    branches: named(branches.entries, ids.branch),
    tags: named(tags.entries, ids.tag),
    default: String(info.default_branch ?? ""),
    truncated: branches.truncated || tags.truncated,
  };
}

export async function readRefs(
  kind: ForgeKind,
  spec: RepoSpec,
  context: RequestContext,
): Promise<Refs> {
  switch (kind) {
    case "github":
      return refsAt(
        githubApi(spec),
        "",
        "per_page=100",
        { branch: "sha", tag: "sha" },
        context,
      );
    case "gitlab":
      return refsAt(
        gitlabApi(spec),
        "/repository",
        "per_page=100",
        { branch: "id", tag: "id" },
        context,
      );
    case "forgejo":
      return refsAt(
        forgejoApi(spec),
        "",
        "limit=50",
        { branch: "id", tag: "sha" },
        context,
      );
    case "git":
      return (await import("./git")).gitRefs(spec);
  }
}

const firstLine = (text: unknown) =>
  (String(text ?? "").split("\n")[0] ?? "").trim();

/**
 * A page of the commits reached from `ref` (a branch, tag or commit),
 * newest first; null from a git server, which gives none without the
 * repository's contents too.
 */
export async function readLog(
  kind: ForgeKind,
  spec: RepoSpec,
  ref: string,
  page: number,
  context: RequestContext,
): Promise<Log | null> {
  if (kind === "git") return null;
  const url = {
    github: () =>
      `${githubApi(spec)}/commits?${new URLSearchParams({
        sha: ref,
        per_page: String(LOG_PAGE),
        page: String(page),
      })}`,
    gitlab: () =>
      `${gitlabApi(spec)}/repository/commits?${new URLSearchParams({
        ref_name: ref,
        per_page: String(LOG_PAGE),
        page: String(page),
      })}`,
    forgejo: () =>
      `${forgejoApi(spec)}/commits?${new URLSearchParams({
        sha: ref,
        limit: String(LOG_PAGE),
        page: String(page),
        stat: "false",
        verification: "false",
        files: "false",
      })}`,
  }[kind]();
  const response = await forgeGet(url, context);
  const listed = (await response.json()) as Json[];
  const commits = listed.map((entry): LogEntry => {
    if (kind === "gitlab")
      return {
        id: String(entry.id),
        parents: ((entry.parent_ids ?? []) as unknown[]).map(String),
        subject: firstLine(entry.title),
        author: String(entry.author_name ?? ""),
        date: String(entry.authored_date ?? entry.created_at ?? ""),
      };
    const commit = (entry.commit ?? {}) as Json;
    const author = (commit.author ?? {}) as Json;
    return {
      id: String(entry.sha),
      parents: ((entry.parents ?? []) as Json[]).map((p) => String(p.sha)),
      subject: firstLine(commit.message),
      author: String(author.name ?? ""),
      date: String(author.date ?? ""),
    };
  });
  return { commits, more: nextLink(response, url) !== null };
}

/**
 * The forge's page for merging: a new pull or merge request from `branch`
 * into the default branch (or the one there is), or without a branch, the
 * list of them. Null from a git server, which has none.
 */
export function mergeRequestUrl(
  kind: ForgeKind,
  spec: RepoSpec,
  branch: string | null,
): string | null {
  const repo = `${originOf(spec.host)}/${encodePath(`${spec.owner}/${spec.repo}`)}`;
  switch (kind) {
    case "github":
      return branch
        ? `${repo}/compare/${encodePath(branch)}?expand=1`
        : `${repo}/pulls`;
    case "gitlab":
      return branch
        ? `${repo}/-/merge_requests/new?${new URLSearchParams({ "merge_request[source_branch]": branch })}`
        : `${repo}/-/merge_requests`;
    case "forgejo":
      return branch
        ? `${repo}/compare/${encodePath(branch)}`
        : `${repo}/pulls`;
    case "git":
      return null;
  }
}
