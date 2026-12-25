// What Vienna does for a plugin with the `git` permission
// (`vienna/git/…`, notes/PLUGINS.md): says what's open and what else there
// is, opens it, sets edits aside, and opens the forge's page for merging.
// Committing isn't here: it's Vienna's own, to the branch that's open.
//
// A stash is Vienna's, not git's: a forge keeps none. It's a branch's
// edits, moved out of the ones kept for it (store.ts) with the blob each
// started from, so put back on a branch where that file differs, one is a
// conflict like any edit whose file has moved on (edits.ts). Opening a
// branch, stashing and unstashing each open the page afresh, which reads
// the edits as they then are.

import type {
  GitCommit,
  GitHead,
  GitRefs,
  GitStash,
} from "@aufbau/vienna-plugin";
import type { Edits } from "./edits";
import type { RepoSnapshot } from "./forge/readers";
import type { Refs } from "./forge/refs";
import type { Source } from "./forge/source";
import { i18n } from "./i18n";
import { hashFor } from "./route";
import {
  deleteStash,
  listEdits,
  listStashes,
  moveEdits,
  type Stash,
} from "./store";
import { fileName } from "./text";
import { confirmed } from "./ui/confirm";

export interface GitContext {
  source: Source;
  snapshot(): RepoSnapshot;
  edits(): Edits | null;
  /** The file on screen, from the folder opened. */
  path(): string | null;
  /** Keep every edit typed so far. */
  flush(): Promise<void>;
  /** Open an address, or the same one afresh. */
  leave(hash: string): Promise<void>;
}

/**
 * What's read of a commit's history, kept for the tab: it never changes,
 * and each ref opened opens the page afresh.
 */
async function remembered<T>(
  what: string,
  ref: string,
  read: () => Promise<T>,
): Promise<T> {
  if (!/^[0-9a-f]{40}$/.test(ref)) return read();
  const key = `vienna:log:${what}`;
  try {
    const kept = sessionStorage.getItem(key);
    if (kept) return JSON.parse(kept) as T;
  } catch {}
  const log = await read();
  try {
    sessionStorage.setItem(key, JSON.stringify(log));
  } catch {
    // Full, or refused: asked again next time.
  }
  return log;
}

/** What a stash is called: its name, or the branch it's from. */
const titleOf = (stash: Stash) => stash.name || stash.ref;

export function gitRequests(
  context: GitContext,
): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  const { source } = context;
  /** The refs as last asked for. */
  let known: Refs | null = null;
  const git = () => {
    if (!source.git)
      throw new Error(
        i18n.t("A folder on this computer has no branches in Vienna."),
      );
    return source.git;
  };
  const refs = async () => {
    known = await git().refs();
    return known;
  };
  /** Where the edits to the ref open are kept. */
  const editsKey = () =>
    source.editsKey?.(context.snapshot().ref) ?? source.key;

  /** Every edit kept, or a reason to go no further. */
  const kept = async (): Promise<Edits> => {
    git();
    await context.flush();
    const edits = context.edits();
    if (!edits || edits.unsaved)
      throw new Error(
        i18n.t("Some edits couldn't be saved, so they can't be moved."),
      );
    return edits;
  };
  const afresh = () => context.leave(location.hash);
  const stashNamed = async (id: unknown): Promise<Stash> => {
    const stash = (await listStashes(source.key)).find((s) => s.id === id);
    if (!stash) throw new Error(i18n.t("That stash is gone."));
    return stash;
  };

  const requests: Record<
    string,
    (params: Record<string, unknown>) => Promise<unknown>
  > = {
    async head(): Promise<GitHead | null> {
      if (!source.git) return null;
      const { ref, commit } = context.snapshot();
      return {
        ref,
        commit,
        forge: { kind: source.git.kind, name: source.origin },
        edited: context.edits()?.paths() ?? [],
      };
    },

    refs: (): Promise<GitRefs> => refs(),

    async log({
      ref,
      page = 1,
    }): Promise<{ commits: GitCommit[]; more: boolean } | null> {
      if (typeof ref !== "string" || !ref || !Number.isInteger(page))
        throw new Error("vienna/git/log wants a ref, and maybe a page.");
      return remembered(`${context.source.key}:${ref}:${page}`, ref, () =>
        git().log(ref, page as number),
      );
    },

    async open({ ref }) {
      if (typeof ref !== "string" || !ref)
        throw new Error("vienna/git/open wants a ref.");
      const text = git().textAt(ref, known?.default);
      await context.leave(hashFor(text, context.path() ?? undefined));
    },

    async mergeRequest() {
      const { ref } = context.snapshot();
      // Which is the default, if that's been asked; else as if it isn't.
      const from = known ?? (await refs().catch(() => null));
      const branch =
        ref !== from?.default &&
        (!from ||
          from.truncated ||
          from.branches.some((b) => b.name === ref));
      const url = git().mergeRequestUrl(branch ? ref : null);
      if (!url)
        throw new Error(
          i18n.t("{host} is a git server, with no pull or merge requests.", {
            host: source.origin,
          }),
        );
      const opened = window.open(url, "_blank");
      if (opened) opened.opener = null;
      else
        throw new Error(
          i18n.t(
            "The browser didn't open {url}: allow Vienna pop-ups to go there.",
            { url },
          ),
        );
    },

    async "stash/list"(): Promise<GitStash[]> {
      return (await listStashes(source.key)).map(
        ({ id, name, ref, created, edits }) => ({
          id,
          name,
          ref,
          created,
          files: edits.map((edit) => edit.path),
        }),
      );
    },

    async "stash/push"({ name }) {
      const paths = new Set((await kept()).paths());
      const edits = (await listEdits(editsKey())).filter((edit) =>
        paths.has(edit.path),
      );
      if (!edits.length)
        throw new Error(i18n.t("There are no edits to set aside."));
      await moveEdits("out", editsKey(), {
        id: crypto.randomUUID(),
        repo: source.key,
        ref: context.snapshot().ref,
        name: typeof name === "string" ? name.trim().slice(0, 200) : "",
        created: Date.now(),
        edits: edits.map(({ path, text, baseSha }) => ({
          path,
          text,
          baseSha,
        })),
      });
      await afresh();
    },

    async "stash/pop"({ id }) {
      await kept();
      const stash = await stashNamed(id);
      const folder = source.folder;
      if (folder && stash.edits.some((e) => !e.path.startsWith(`${folder}/`)))
        throw new Error(
          i18n.t(
            "“{name}” has edits outside {folder}/: open the whole repository to put them back.",
            { name: titleOf(stash), folder },
            { comment: "name: a stash's, or the branch it's from." },
          ),
        );
      const edited = new Set(
        (await listEdits(editsKey())).map((edit) => edit.path),
      );
      const both = stash.edits.filter((edit) => edited.has(edit.path));
      if (both.length)
        throw new Error(
          i18n.t(
            "{files} {count, plural, one {has} other {have}} edits here too: commit, discard or stash those first.",
            {
              files: new Intl.ListFormat(i18n.locale).format(
                both.map((edit) => fileName(edit.path)),
              ),
              count: both.length,
            },
          ),
        );
      await moveEdits("in", editsKey(), stash);
      await afresh();
    },

    async "stash/drop"({ id }) {
      const stash = await stashNamed(id);
      const sure = await confirmed(
        i18n.t(
          "Delete the stash “{name}”, with its edits to {count, plural, one {# file} other {# files}}? They can't be got back.",
          { name: titleOf(stash), count: stash.edits.length },
        ),
        i18n.t("Delete it", {}, { comment: "Button: deletes the stash." }),
      );
      if (sure) await deleteStash(stash.id);
      return sure;
    },
  };

  return async (method, params) => {
    const run = Object.hasOwn(requests, method) ? requests[method] : null;
    if (!run) throw new Error(`Vienna has no vienna/git/${method}.`);
    return run(params);
  };
}
