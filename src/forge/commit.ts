// Committing: every edit, as one commit, to the branch that's open.
//
// That's all, on purpose: no staging, no branches, no merging; each of
// those needs its own care before it's offered. Before committing, each edited file's
// blob at the branch's head is compared with the one it was opened at. If
// any differs, someone else has changed it, and the commit is refused,
// naming the files; if none does, the commit goes on top of the head,
// whether or not the branch has moved. The check doesn't trust the saved
// listing, so a stale one can't let an edit overwrite someone's work.
//
// The forges commit through their APIs, one request for every file. Plain
// git servers are pushed to with isomorphic-git (git.ts).

import { i18n } from "../i18n";
import { fileName, messageOf } from "../text";
import type { RequestContext } from "./http";
import { encodePath, ForgeError, forgeGet, forgeSend } from "./http";
import type { RepoSnapshot } from "./readers";
import {
  type ForgeKind,
  forgejoApi,
  GITHUB_API,
  githubApi,
  gitlabApi,
  originOf,
  type RepoSpec,
} from "./spec";

export interface Change {
  path: string;
  /** The text to commit. */
  text: string;
  /** The blob the file was opened at; null for a file made here. */
  base: string | null;
}

/**
 * What the person can do: sign in, give the GitHub App access, or try again
 * (when something may have changed). A refusal without one stands.
 */
export type Remedy = "sign-in" | "credentials" | "install" | "retry";

/** Committing here can't work, and why, in words for the person. */
export class CommitRefusal extends Error {
  constructor(
    message: string,
    /** Something the person can do about it. */
    readonly remedy?: Remedy,
    /** A page on the forge that helps (the repository, say). */
    readonly link?: { href: string; label: string },
    /** The message says only what the remedy's button does. */
    readonly onlyRemedy = false,
  ) {
    super(message);
  }
}

export interface Committer {
  /** Throws a CommitRefusal if this person can't commit to this branch. */
  prepare(snapshot: RepoSnapshot, context: RequestContext): Promise<void>;
  /** Commit the changes; returns the new commit's id. */
  commit(
    snapshot: RepoSnapshot,
    changes: Change[],
    message: string,
    context: RequestContext,
  ): Promise<string>;
}

// ----------------------------------------------------------------- shared

function list(names: string[]): string {
  return new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(
    names,
  );
}

/**
 * Refuse if any change's file differs at the head from the blob it was
 * opened at (or is gone). `blobAt` gives a path's blob at the head, or
 * null when there's no file there.
 */
export async function checkUpstream(
  changes: readonly Change[],
  blobAt: (path: string) => Promise<string | null>,
): Promise<void> {
  const changed: string[] = [];
  const made: string[] = [];
  for (const change of changes) {
    if ((await blobAt(change.path)) === change.base) continue;
    (change.base === null ? made : changed).push(fileName(change.path));
  }
  if (!changed.length && !made.length) return;
  const values = {
    changed: list(changed),
    changedCount: changed.length,
    made: list(made),
    madeCount: made.length,
  };
  throw new CommitRefusal(
    !made.length
      ? i18n.t(
          "{changedCount, plural, one {{changed} has changed since you opened it} other {{changed} have changed since you opened them}}, so committing would overwrite someone else's work. Nothing was committed, and your edits are still here.",
          values,
          {
            comment:
              "{changed} and {made} are lists of file names: files edited here, and files made here.",
          },
        )
      : !changed.length
        ? i18n.t(
            "Someone else has made {made} since you started {madeCount, plural, one {it} other {them}}, so committing would overwrite someone else's work. Nothing was committed, and your edits are still here.",
            values,
            {
              comment:
                "{changed} and {made} are lists of file names: files edited here, and files made here.",
            },
          )
        : i18n.t(
            "{changedCount, plural, one {{changed} has changed since you opened it} other {{changed} have changed since you opened them}}, and someone else has made {made} since you started {madeCount, plural, one {it} other {them}}, so committing would overwrite someone else's work. Nothing was committed, and your edits are still here.",
            values,
            {
              comment:
                "{changed} and {made} are lists of file names: files edited here, and files made here.",
            },
          ),
  );
}

/** Text as base64, by its UTF-8 bytes. */
export function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function needToken(context: RequestContext): void {
  if (!context.token) {
    throw new CommitRefusal(
      i18n.t("Sign in to {name} to commit.", { name: context.name }),
      "sign-in",
      undefined,
      true,
    );
  }
}

/** A forge's answer to "is this a branch?", as a refusal when it isn't. */
async function branchHead(
  url: string,
  ref: string,
  context: RequestContext,
  headOf: (branch: Record<string, unknown>) => unknown,
): Promise<{ head: string; branch: Record<string, unknown> }> {
  let branch: Record<string, unknown>;
  try {
    branch = await (await forgeGet(url, context)).json();
  } catch (error) {
    if (error instanceof ForgeError && error.kind === "not-found") {
      throw new CommitRefusal(
        i18n.t(
          "{ref} isn't a branch (it's a tag or a commit), and only a branch can take a commit.",
          { ref },
        ),
      );
    }
    throw error;
  }
  return { head: String(headOf(branch)), branch };
}

/** A forge's JSON answer, or null for nothing there. */
async function jsonOrNull(
  url: string,
  context: RequestContext,
  accept?: string,
): Promise<Record<string, unknown> | null> {
  try {
    return await (await forgeGet(url, context, accept)).json();
  } catch (error) {
    if (error instanceof ForgeError && error.kind === "not-found")
      return null;
    throw error;
  }
}

/** A blob id from a forge's file endpoint, or null for no file. */
async function blobFrom(
  url: string,
  context: RequestContext,
  field: string,
  accept?: string,
): Promise<string | null> {
  const file = await jsonOrNull(url, context, accept);
  const value = file?.[field];
  return typeof value === "string" ? value : null;
}

/** The branch moved (or a file changed) between the check and the commit. */
export const moved = (ref: string) =>
  new CommitRefusal(
    i18n.t(
      "{ref} moved while committing. Nothing was committed; try again.",
      {
        ref,
      },
    ),
    "retry",
  );

const repoPage = (spec: RepoSpec, name: string) => ({
  href: `${originOf(spec.host)}/${spec.owner}/${spec.repo}`,
  label: i18n.t(
    "Open it on {name}",
    { name },
    {
      comment: "A link to the repository on its forge (GitHub, say).",
    },
  ),
});

function noPush(spec: RepoSpec, context: RequestContext): CommitRefusal {
  return new CommitRefusal(
    i18n.t("Your {name} account can't push to {repo}.", {
      name: context.name,
      repo: `${spec.owner}/${spec.repo}`,
    }),
    undefined,
    repoPage(spec, context.name),
  );
}

function splitMessage(message: string): { headline: string; body: string } {
  const [headline = "", ...rest] = message.trim().split("\n");
  return { headline: headline.trim(), body: rest.join("\n").trim() };
}

// ------------------------------------------------------------------ GitHub
//
// Permission and the branch from the REST API; the commit from GraphQL's
// createCommitOnBranch, whose expectedHeadOid refuses it if the branch
// moved after the check.

const githubHead = (spec: RepoSpec, ref: string, context: RequestContext) =>
  branchHead(
    `${githubApi(spec)}/branches/${encodeURIComponent(ref)}`,
    ref,
    context,
    (b) => (b.commit as { sha?: string })?.sha,
  );

export const githubCommitter: Committer = {
  async prepare(snapshot, context) {
    needToken(context);
    const { spec, ref } = snapshot;
    const repo = await (
      await forgeGet(githubApi(spec), context, "application/vnd.github+json")
    ).json();
    if (!repo.permissions?.push) throw noPush(spec, context);
    await githubHead(spec, ref, context);
  },

  async commit(snapshot, changes, message, context) {
    needToken(context);
    const { spec, ref } = snapshot;
    const { head } = await githubHead(spec, ref, context);
    // The object form answers for files of any size (the default stops
    // at 1 MB).
    await checkUpstream(changes, (path) =>
      blobFrom(
        `${githubApi(spec)}/contents/${encodePath(path)}?ref=${head}`,
        context,
        "sha",
        "application/vnd.github.object",
      ),
    );
    const response = await forgeSend(`${GITHUB_API}/graphql`, context, {
      query:
        "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }",
      variables: {
        input: {
          branch: {
            repositoryNameWithOwner: `${spec.owner}/${spec.repo}`,
            branchName: ref,
          },
          message: splitMessage(message),
          expectedHeadOid: head,
          fileChanges: {
            additions: changes.map((c) => ({
              path: c.path,
              contents: base64(c.text),
            })),
          },
        },
      },
    });
    const result = await response.json();
    const oid = result?.data?.createCommitOnBranch?.commit?.oid;
    if (typeof oid === "string") return oid;
    const error = result?.errors?.[0] ?? {};
    const text = String(
      error.message ??
        i18n.t(
          "no commit came back",
          {},
          {
            comment: "Ends “GitHub didn't commit: ”.",
          },
        ),
    );
    if (/expected|head/i.test(text) && /oid|branch/i.test(text))
      throw moved(ref);
    if (error.type === "FORBIDDEN" || /not accessible/i.test(text)) {
      throw new CommitRefusal(
        i18n.t(
          "Vienna isn't allowed to write to {repo}: give its GitHub App access to the repository.",
          { repo: `${spec.owner}/${spec.repo}` },
        ),
        "install",
      );
    }
    throw new ForgeError(
      i18n.t("GitHub didn't commit: {reason}", { reason: text }),
    );
  },
};

// ------------------------------------------------------------------ GitLab
//
// The branch says whether this account can push to it (`can_push`, which
// counts protected branches); the commits API takes every file at once,
// each update with the last commit that touched the file, so GitLab
// refuses it if the file changed after the check.

const gitlabHead = (spec: RepoSpec, ref: string, context: RequestContext) =>
  branchHead(
    `${gitlabApi(spec)}/repository/branches/${encodeURIComponent(ref)}`,
    ref,
    context,
    (b) => (b.commit as { id?: string })?.id,
  );

export const gitlabCommitter: Committer = {
  async prepare(snapshot, context) {
    needToken(context);
    const { branch } = await gitlabHead(snapshot.spec, snapshot.ref, context);
    if (!branch.can_push) throw noPush(snapshot.spec, context);
  },

  async commit(snapshot, changes, message, context) {
    needToken(context);
    const { spec, ref } = snapshot;
    const base = gitlabApi(spec);
    const { head } = await gitlabHead(spec, ref, context);
    const lastCommits = new Map<string, string>();
    await checkUpstream(changes, async (path) => {
      const file = await jsonOrNull(
        `${base}/repository/files/${encodeURIComponent(path)}?ref=${head}`,
        context,
      );
      if (typeof file?.last_commit_id === "string")
        lastCommits.set(path, file.last_commit_id);
      return typeof file?.blob_id === "string" ? file.blob_id : null;
    });
    let response: Response;
    try {
      response = await forgeSend(`${base}/repository/commits`, context, {
        branch: ref,
        commit_message: message.trim(),
        actions: changes.map((c) => ({
          action: c.base === null ? "create" : "update",
          file_path: c.path,
          content: c.text,
          ...(lastCommits.has(c.path)
            ? { last_commit_id: lastCommits.get(c.path) }
            : {}),
        })),
      });
    } catch (error) {
      // 400: a file changed, or was made, after the check.
      if (error instanceof ForgeError && error.status === 400)
        throw moved(ref);
      throw error;
    }
    const commit = await response.json();
    if (typeof commit?.id !== "string")
      throw new ForgeError(
        i18n.t("{name} didn't say what it committed.", { name: "GitLab" }),
      );
    return commit.id;
  },
};

// ----------------------------------------------------------------- Forgejo
//
// Forgejo and Gitea change several files in one commit, each given with
// the blob it replaces, so a file changed meanwhile is refused there too.

const forgejoHead = (spec: RepoSpec, ref: string, context: RequestContext) =>
  branchHead(
    `${forgejoApi(spec)}/branches/${encodeURIComponent(ref)}`,
    ref,
    context,
    (b) => (b.commit as { id?: string })?.id,
  );

export const forgejoCommitter: Committer = {
  async prepare(snapshot, context) {
    needToken(context);
    const { spec, ref } = snapshot;
    const repo = await (await forgeGet(forgejoApi(spec), context)).json();
    if (!repo.permissions?.push) throw noPush(spec, context);
    await forgejoHead(spec, ref, context);
  },

  async commit(snapshot, changes, message, context) {
    needToken(context);
    const { spec, ref } = snapshot;
    const base = forgejoApi(spec);
    const { head } = await forgejoHead(spec, ref, context);
    await checkUpstream(changes, (path) =>
      blobFrom(
        `${base}/contents/${encodePath(path)}?ref=${head}`,
        context,
        "sha",
      ),
    );
    let response: Response;
    try {
      response = await forgeSend(`${base}/contents`, context, {
        branch: ref,
        message: message.trim(),
        files: changes.map((c) =>
          c.base === null
            ? { operation: "create", path: c.path, content: base64(c.text) }
            : {
                operation: "update",
                path: c.path,
                content: base64(c.text),
                sha: c.base,
              },
        ),
      });
    } catch (error) {
      // 409 or 422: a blob didn't match, or a file was made, meanwhile.
      if (
        error instanceof ForgeError &&
        (error.status === 409 || error.status === 422)
      )
        throw moved(ref);
      throw error;
    }
    const result = await response.json();
    const sha = result?.commit?.sha;
    if (typeof sha !== "string")
      throw new ForgeError(
        i18n.t("{name} didn't say what it committed.", {
          name: context.name,
        }),
      );
    return sha;
  },
};

/** The committer for a kind of host; git servers' loads isomorphic-git. */
export async function committerFor(kind: ForgeKind): Promise<Committer> {
  if (kind === "git") return (await import("./git")).gitCommitter;
  return {
    github: githubCommitter,
    gitlab: gitlabCommitter,
    forgejo: forgejoCommitter,
  }[kind];
}

/** What the commit form shows for an error: words, and what might help. */
export interface Refusal {
  message: string;
  remedy?: Remedy;
  /** A page that helps (the repository on its forge, say). */
  link?: { href: string; label: string };
  /** For the "sign-in" remedy: the forge's name. */
  forge?: string;
  /** The message says only what the remedy's button does. */
  onlyRemedy?: boolean;
}

/** Turn whatever committing threw into a refusal to show. */
export function refusalOf(error: unknown, forge: string): Refusal {
  if (error instanceof CommitRefusal) {
    return {
      message: error.message,
      remedy: error.remedy,
      link: error.link,
      forge,
      onlyRemedy: error.onlyRemedy,
    };
  }
  if (error instanceof ForgeError) {
    if (error.credentials)
      return { message: error.message, remedy: "credentials" };
    if (error.kind === "unauthorized")
      return { message: error.message, remedy: "sign-in", forge };
    if (error.status === 403) {
      return {
        message: i18n.t(
          "{forge} didn't allow the commit. If you signed in before Vienna could commit, sign in again to grant it; otherwise the branch may be protected.",
          { forge },
        ),
        remedy: "sign-in",
        forge,
      };
    }
    return { message: error.message, remedy: "retry" };
  }
  return {
    message: i18n.t("Couldn't commit: {reason}", {
      reason: messageOf(error),
    }),
    remedy: "retry",
  };
}
