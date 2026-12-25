// The tree of commits: which order they're drawn in, and which lane each
// line runs down. Drawing it is the panel's (panel.ts).

import type { GitCommit } from "@aufbau/vienna-plugin";

/** A line across half a row, from one lane to another. */
export interface Line {
  from: number;
  to: number;
  /** It goes to a commit that isn't read yet. */
  beyond: boolean;
}

export interface Row {
  commit: GitCommit;
  /** The lane its dot is in. */
  lane: number;
  /** From the row's top to its middle, and from there to its bottom. */
  above: Line[];
  below: Line[];
}

/** Every commit before its parents, and otherwise the newest first. */
export function ordered(commits: GitCommit[]): GitCommit[] {
  const byId = new Map(commits.map((c) => [c.id, c]));
  const children = new Map<string, number>();
  for (const { parents } of byId.values())
    for (const p of new Set(parents))
      children.set(p, (children.get(p) ?? 0) + 1);
  const time = (c: GitCommit) => Date.parse(c.date) || 0;
  const ready = [...byId.values()].filter((c) => !children.get(c.id));
  const order: GitCommit[] = [];
  while (ready.length) {
    let newest = 0;
    for (let i = 1; i < ready.length; i++)
      if (time(ready[i] as GitCommit) > time(ready[newest] as GitCommit))
        newest = i;
    const [next] = ready.splice(newest, 1) as [GitCommit];
    order.push(next);
    for (const p of new Set(next.parents)) {
      const left = (children.get(p) ?? 0) - 1;
      children.set(p, left);
      const parent = byId.get(p);
      if (!left && parent) ready.push(parent);
    }
  }
  return order;
}

/** The commits reached from `from`, of those read. */
function reached(
  byId: Map<string, GitCommit>,
  from: string | undefined,
): Set<GitCommit> {
  const found = new Set<GitCommit>();
  const next = from ? [from] : [];
  for (let id = next.pop(); id; id = next.pop()) {
    const commit = byId.get(id);
    if (!commit || found.has(commit)) continue;
    found.add(commit);
    next.push(...commit.parents);
  }
  return found;
}

/**
 * The commits to show: the history of `open`, and whatever is no older
 * than what's been read of the default branch's. A branch left behind long
 * ago would otherwise bring its own old times with it.
 */
export function visible(
  commits: GitCommit[],
  trunk: string | undefined,
  open: string,
): GitCommit[] {
  const byId = new Map(commits.map((c) => [c.id, c]));
  const main = reached(byId, trunk);
  // Read to its beginning, or not there to go by.
  if (![...main].some((c) => c.parents.some((p) => !byId.has(p))))
    return commits;
  const time = (c: GitCommit) => Date.parse(c.date) || 0;
  const since = Math.min(...[...main].map(time));
  const mine = reached(byId, open);
  return commits.filter((c) => time(c) >= since || mine.has(c));
}

/** Parents not read yet, those of the newest commits first. */
export function missing(commits: GitCommit[]): string[] {
  const known = new Set(commits.map((c) => c.id));
  return [...new Set(ordered(commits).flatMap((c) => c.parents))].filter(
    (p) => !known.has(p),
  );
}

/**
 * The rows, with the line of first parents from `trunk` (the default
 * branch's commit) down the first lane.
 */
export function layOut(
  commits: GitCommit[],
  trunk: string | undefined,
): { rows: Row[]; lanes: number } {
  const known = new Set(commits.map((c) => c.id));
  /** The commit each lane leads to; null for a free one. */
  const lanes: Array<string | null> = [];
  // Kept for the trunk, though nothing's drawn until it begins.
  let begun = !trunk || !known.has(trunk);
  if (!begun) lanes.push(trunk as string);
  let widest = 1;
  const free = () => {
    const at = lanes.indexOf(null);
    return at < 0 ? lanes.length : at;
  };
  const rows = ordered(commits).map((commit): Row => {
    const drawn = (l: number) => l > 0 || begun;
    const found = lanes.indexOf(commit.id);
    const lane = found < 0 ? free() : found;
    const above: Line[] = [];
    lanes.forEach((to, l) => {
      if (to !== null && drawn(l))
        above.push({
          from: l,
          to: to === commit.id ? lane : l,
          beyond: !known.has(to),
        });
    });
    lanes.forEach((to, l) => {
      if (to === commit.id) lanes[l] = null;
    });
    if (commit.id === trunk) begun = true;
    lanes[lane] = null;
    const passing = lanes.map((to, l) => to !== null && drawn(l));
    const below: Line[] = [];
    commit.parents.forEach((parent, i) => {
      // The first goes straight on, to meet any other line there; a
      // merged one joins a line that's going there already.
      let to = i ? lanes.findIndex((p, l) => p === parent && drawn(l)) : lane;
      if (to < 0) to = free();
      lanes[to] = parent;
      below.push({ from: lane, to, beyond: !known.has(parent) });
    });
    passing.forEach((passes, l) => {
      if (passes)
        below.push({
          from: l,
          to: l,
          beyond: !known.has(lanes[l] as string),
        });
    });
    widest = Math.max(widest, lanes.length);
    while (lanes.length && lanes.at(-1) === null) lanes.pop();
    return { commit, lane, above, below };
  });
  return { rows, lanes: widest };
}
