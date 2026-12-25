// What the worker tells the panel, and what the panel asks of it.

import type {
  GitCommit,
  GitHead,
  GitRefs,
  GitStash,
} from "@aufbau/vienna-plugin";

export interface PanelState {
  /** Null for a folder, without git; undefined until it's known. */
  head?: GitHead | null;
  refs?: GitRefs;
  /**
   * The commits read so far, of the branches in the tree; null where the
   * server can't say.
   */
  commits?: GitCommit[] | null;
  /** More of the branches' commits are being read. */
  reading: boolean;
  stashes: GitStash[];
  /** What went wrong with the last thing asked, in words for the person. */
  problem: string | null;
}

export type FromPanel =
  | { ask: "open"; ref: string }
  | { ask: "older" }
  | { ask: "mergeRequest" }
  | { ask: "stash"; name: string }
  | { ask: "pop"; id: string }
  | { ask: "drop"; id: string };

/** What the ref open is, by the repository's branches and tags. */
export function kindOf(
  ref: string,
  refs: GitRefs,
): "branch" | "tag" | "commit" {
  if (refs.branches.some((b) => b.name === ref)) return "branch";
  if (refs.tags.some((t) => t.name === ref)) return "tag";
  // Unless it's past the end of a list cut short.
  return refs.truncated && !/^[0-9a-f]{7,40}$/.test(ref)
    ? "branch"
    : "commit";
}

/** How many branches the tree shows, besides the open and default ones. */
const OTHERS = 8;

/** The default branch's commit. */
export const trunkOf = (refs: GitRefs): string | undefined =>
  refs.branches.find((b) => b.name === refs.default)?.commit;

/** The commits the tree begins from: those of the branches it shows. */
export function tipsOf(head: GitHead, refs: GitRefs): string[] {
  const others = branchesOf(refs).map((b) => b.commit);
  const first = trunkOf(refs);
  const main = new Set([...(first ? [first] : []), head.commit]);
  return [
    ...main,
    ...[...new Set(others)].filter((c) => !main.has(c)).slice(0, OTHERS),
  ];
}

/** Branches as shown: the default one first, the rest by name. */
export function branchesOf(refs: GitRefs): GitRefs["branches"] {
  return [...refs.branches].sort(
    (a, b) =>
      Number(b.name === refs.default) - Number(a.name === refs.default) ||
      a.name.localeCompare(b.name),
  );
}
