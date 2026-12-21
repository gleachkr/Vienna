// What the view draws of the blueprint: every theorem, or the files, each
// joined to the files it cites (where a large project starts), or one
// file's theorems, or one theorem's neighborhood: what it rests on and
// what rests on it, so many citations away or all the way, and nothing
// else. An edge runs from
// what is cited to what cites it, and only where the citing isn't already
// implied by a longer way round (the transitive reduction): `a → b → c`
// draws no `a → c` even when c's proof cites a too. The direct citations
// are listed for the theorem selected.
//
// Definitions, when the view draws them, are joined the same way to what
// mentions them: a theorem whose statement uses one, a definition whose
// body does. Those edges are reduced among themselves, apart from the
// citations, so a theorem's statement still shows what it's about though
// a theorem it cites mentions the same. Any edge touching a definition is
// one of those (a proof cites no definition).
//
// Axioms, when drawn, are cited as theorems are (`toDraw`), so the edges
// from them are reduced with the citations, and an axiom's neighborhood is
// what rests on it.
//
// Pure: the view draws what this says, the tests check it.

import type { BlueprintNode, Status } from "@aufbau/vienna-project/blueprint";

/** The most theorems drawn at once. */
export const LIMIT = 400;

export type Scope =
  | { kind: "all" }
  | { kind: "files" }
  | { kind: "file"; group: string }
  /** Within `depth` citations either way; null: all the way. */
  | { kind: "neighborhood"; id: string; depth: number | null };

/** A file's theorems and lemmas, the .mm0's and the .auf's together. */
export const groupOf = (path: string) => path.replace(/\.(mm0|auf)$/, "");

export interface DrawnNode {
  id: string;
  label: string;
  /** A theorem or lemma, or a file of them, or a definition or axiom. */
  kind: "theorem" | "file" | "definition" | "axiom";
  /** What it's grouped under, when drawn standing alone. */
  group: string;
  /** A lemma: an .auf file's own, stated nowhere else. */
  lemma?: boolean;
  /** The theorems folded into it, out of sight (see `folded`). */
  folded?: string[];
  /** The fold it is drawn in, opened: the id of the theorem on top. */
  fold?: string;
}

export interface Drawn {
  nodes: DrawnNode[];
  edges: Array<[string, string]>;
  /**
   * A neighborhood too large to draw as asked: those this many citations
   * away, either way, are drawn.
   */
  within?: number;
  /**
   * In a neighborhood, the theorems at its edge whose further relations,
   * that way, aren't drawn: how many they cite, or are cited by.
   */
  clipped?: Clipped[];
  /** Theorems drawn as one merged node, a row each (see `bundled`). */
  stacks?: Stack[];
  /**
   * Edges standing for many: every theorem in `from` is cited by every
   * theorem in `to` (stacks, by id). `edges` keeps each one.
   */
  bundles?: Array<{ id: string; from: string; to: string }>;
}

export interface Stack {
  id: string;
  members: string[];
}

export interface Clipped {
  id: string;
  side: "uses" | "users";
  count: number;
}

/**
 * What's drawn of the blueprint: definitions and axioms only if asked for;
 * axioms drawn, each proof cites those it does as it cites theorems. An
 * axiom no proof cites isn't drawn: there's nothing to join it to (and
 * Aufbau may use it unseen, a congruence in its conversions, say).
 */
export function toDraw(
  all: readonly BlueprintNode[],
  show: { definitions: boolean; axioms: boolean },
): BlueprintNode[] {
  const cited = new Set(all.flatMap((n) => n.axioms));
  return all
    .filter(
      (n) =>
        (show.definitions || n.kind !== "definition") &&
        (n.kind !== "axiom" || (show.axioms && cited.has(n.id))),
    )
    .map((n) =>
      show.axioms && n.axioms.length
        ? { ...n, uses: [...n.uses, ...n.axioms] }
        : n,
    );
}

/** Where a project's blueprint starts. */
export function startScope(nodes: readonly BlueprintNode[]): Scope {
  return nodes.length <= LIMIT ? { kind: "all" } : { kind: "files" };
}

/** Whether every theorem can be drawn at once. */
export const allFit = (nodes: readonly BlueprintNode[]) =>
  nodes.length <= LIMIT * 4;

/** Whether a scope can be drawn as asked, or must be narrowed. */
export function fits(nodes: readonly BlueprintNode[], scope: Scope): boolean {
  if (scope.kind === "all") return allFit(nodes);
  if (scope.kind === "file")
    return (
      nodes.filter((n) => groupOf(n.path) === scope.group).length <= LIMIT * 4
    );
  return true;
}

export function drawn(nodes: readonly BlueprintNode[], scope: Scope): Drawn {
  if (scope.kind === "files") return fileGraph(nodes);
  let kept: BlueprintNode[];
  let within: number | undefined;
  let clipped: Clipped[] | undefined;
  if (scope.kind === "all") kept = [...nodes];
  else if (scope.kind === "file")
    kept = nodes.filter((n) => groupOf(n.path) === scope.group);
  else {
    const found = neighborhood(nodes, scope.id, scope.depth);
    kept = nodes.filter((n) => found.ids.has(n.id));
    within = found.within;
    clipped = found.clipped;
  }
  const ids = new Set(kept.map((n) => n.id));
  const edges: Array<[string, string]> = [];
  const mentions: Array<[string, string]> = [];
  for (const node of kept) {
    for (const use of node.uses) if (ids.has(use)) edges.push([use, node.id]);
    for (const def of node.mentions)
      if (ids.has(def)) mentions.push([def, node.id]);
  }
  return {
    nodes: kept.map((n) => ({
      id: n.id,
      label: n.name,
      kind:
        n.kind === "definition" || n.kind === "axiom" ? n.kind : "theorem",
      group: groupOf(n.path),
      ...(n.kind === "lemma" ? { lemma: true } : {}),
    })),
    edges: [...reduce(edges), ...reduce(mentions)],
    ...(within === undefined ? {} : { within }),
    ...(clipped ? { clipped } : {}),
  };
}

/**
 * Folds: in the drawing (the transitive reduction), a theorem cited by just
 * one other reaches the rest only through it, as a lemma proved on the way
 * to one theorem (a disassembler's dominated blocks, much as a dominator
 * tree groups them); so it can be drawn inside that theorem, and is, under
 * the theorem on top of a chain of them. Only lemmas fold, unless `any`:
 * a theorem stated in an .mm0 is the development's to show. By the theorem
 * on top: those folded into it, nearest first.
 */
export function folds(drawing: Drawn, any = false): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [a, b] of drawing.edges) out.set(a, [...(out.get(a) ?? []), b]);
  const byId = new Map(drawing.nodes.map((n) => [n.id, n]));
  const folds = (id: string) => {
    const node = byId.get(id);
    return (
      node?.kind === "theorem" &&
      (any || !!node.lemma) &&
      out.get(id)?.length === 1
    );
  };
  const top = (id: string): string => {
    let at = id;
    for (const seen = new Set<string>(); folds(at) && !seen.has(at); ) {
      seen.add(at);
      at = out.get(at)?.[0] as string;
    }
    return at;
  };
  const groups = new Map<string, string[]>();
  for (const node of drawing.nodes) {
    if (!folds(node.id)) continue;
    const root = top(node.id);
    groups.set(root, [...(groups.get(root) ?? []), node.id]);
  }
  // Nearest first: in the order the citations run, last to first.
  const depth = (id: string, root: string) => {
    let n = 0;
    for (let at = id; at !== root && n < 1000; n++)
      at = out.get(at)?.[0] ?? root;
    return n;
  };
  for (const [root, members] of groups)
    members.sort((a, b) => depth(a, root) - depth(b, root));
  return groups;
}

/**
 * The drawing with its folds closed, but for those in `open`: a closed
 * fold's theorems are drawn as the one on top (edges to them go to it);
 * an open one's, in a region of their own.
 */
export function folded(
  drawing: Drawn,
  open: ReadonlySet<string>,
  any = false,
): Drawn {
  const groups = folds(drawing, any);
  if (!groups.size) return drawing;
  const into = new Map<string, string>();
  const inOpen = new Map<string, string>();
  for (const [root, members] of groups)
    for (const id of [root, ...members])
      if (open.has(root)) inOpen.set(id, root);
      else if (id !== root) into.set(id, root);
  const as = (id: string) => into.get(id) ?? id;
  const seen = new Set<string>();
  const edges: Array<[string, string]> = [];
  for (const [a, b] of drawing.edges) {
    const [x, y] = [as(a), as(b)];
    const key = `${x}\n${y}`;
    if (x === y || seen.has(key)) continue;
    seen.add(key);
    edges.push([x, y]);
  }
  return {
    ...drawing,
    nodes: drawing.nodes
      .filter((n) => !into.has(n.id))
      .map((n) => {
        const members = groups.get(n.id);
        const fold = inOpen.get(n.id);
        return {
          ...n,
          ...(members && !open.has(n.id) ? { folded: members } : {}),
          ...(fold ? { fold } : {}),
        };
      }),
    edges: reduce(edges),
  };
}

/**
 * A theorem's neighborhood: what it cites, what those cite, and so on down,
 * and what cites it, and so on up, `depth` steps (null: all the way). Where
 * that is more than LIMIT, fewer steps, a whole step at a time.
 */
export function neighborhood(
  nodes: readonly BlueprintNode[],
  id: string,
  depth: number | null = null,
): { ids: Set<string>; within?: number; clipped: Clipped[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // What each rests on: what it cites, and the definitions it mentions.
  const below = (n: string) =>
    [...(byId.get(n)?.uses ?? []), ...(byId.get(n)?.mentions ?? [])].filter(
      (u) => byId.has(u),
    );
  const users = new Map<string, string[]>();
  for (const node of nodes)
    for (const use of below(node.id))
      users.set(use, [...(users.get(use) ?? []), node.id]);
  const kept = new Set<string>([id]);
  // Reached by what each cites, and by what cites each.
  const reachedDown = new Set<string>([id]);
  const above = new Set<string>([id]);
  let down = [id];
  let up = [id];
  let within: number | undefined;
  for (
    let step = 1;
    (down.length || up.length) && (depth === null || step <= depth);
    step++
  ) {
    const found = new Set<string>();
    const nextDown: string[] = [];
    const nextUp: string[] = [];
    for (const at of down)
      for (const n of below(at))
        if (!kept.has(n) && !found.has(n)) {
          found.add(n);
          nextDown.push(n);
        }
    for (const at of up)
      for (const n of users.get(at) ?? [])
        if (!kept.has(n) && !found.has(n)) {
          found.add(n);
          nextUp.push(n);
        }
    if (kept.size + found.size > LIMIT && kept.size > 1) {
      within = step - 1;
      break;
    }
    for (const n of found) kept.add(n);
    for (const n of nextDown) reachedDown.add(n);
    for (const n of nextUp) above.add(n);
    down = nextDown;
    up = nextUp;
  }
  // Those whose further relations, the way they were reached, stop here.
  const clipped: Clipped[] = [];
  for (const n of kept) {
    const uses = reachedDown.has(n)
      ? below(n).filter((u) => !kept.has(u)).length
      : 0;
    const cited = above.has(n)
      ? (users.get(n) ?? []).filter((u) => !kept.has(u)).length
      : 0;
    if (uses) clipped.push({ id: n, side: "uses", count: uses });
    if (cited) clipped.push({ id: n, side: "users", count: cited });
  }
  return { ids: kept, clipped, ...(within === undefined ? {} : { within }) };
}

/** The files, each joined to the files whose theorems its proofs cite. */
function fileGraph(all: readonly BlueprintNode[]): Drawn {
  const nodes = all.filter(
    (n) => n.kind !== "definition" && n.kind !== "axiom",
  );
  const groupOfId = new Map(nodes.map((n) => [n.id, groupOf(n.path)]));
  const groups = [...new Set(nodes.map((n) => groupOf(n.path)))];
  const edges = new Set<string>();
  for (const node of nodes) {
    const to = groupOf(node.path);
    for (const use of node.uses) {
      const from = groupOfId.get(use);
      if (from && from !== to) edges.add(`${from}\n${to}`);
    }
  }
  return {
    nodes: groups.map((g) => ({
      id: `file:${g}`,
      label: g.slice(g.lastIndexOf("/") + 1),
      kind: "file",
      group: g.slice(0, g.lastIndexOf("/") + 1),
    })),
    edges: reduce(
      [...edges].map((e) => {
        const [from = "", to = ""] = e.split("\n");
        return [`file:${from}`, `file:${to}`] as [string, string];
      }),
    ),
  };
}

/**
 * The edges not implied by others: `a → c` goes when c can be reached
 * from a another way.
 */
export function reduce(
  edges: ReadonlyArray<[string, string]>,
): Array<[string, string]> {
  const next = new Map<string, string[]>();
  for (const [a, b] of edges) next.set(a, [...(next.get(a) ?? []), b]);
  const out: Array<[string, string]> = [];
  for (const [a, successors] of next) {
    // What a reaches through each of its successors, not counting itself.
    const reached = new Set<string>();
    const stack = successors.flatMap((s) => next.get(s) ?? []);
    while (stack.length) {
      const at = stack.pop() as string;
      if (reached.has(at)) continue;
      reached.add(at);
      stack.push(...(next.get(at) ?? []));
    }
    for (const b of new Set(successors))
      if (!reached.has(b) && b !== a) out.push([a, b]);
  }
  return out;
}

/**
 * A selected theorem's citations, as the drawing shows them: the edges on
 * paths from what it cites to it, and from it to what cites it (the edges
 * drawn are the transitive reduction, so a direct citation may be a path),
 * and the theorems those paths pass through.
 */
export function pathsOf(
  edges: ReadonlyArray<[string, string]>,
  id: string,
  cited: readonly string[],
  citing: readonly string[],
): { edges: Array<[string, string]>; via: string[] } {
  const next = new Map<string, string[]>();
  const back = new Map<string, string[]>();
  for (const [a, b] of edges) {
    next.set(a, [...(next.get(a) ?? []), b]);
    back.set(b, [...(back.get(b) ?? []), a]);
  }
  const reach = (from: readonly string[], step: Map<string, string[]>) => {
    const seen = new Set<string>();
    const stack = [...from];
    while (stack.length) {
      const at = stack.pop() as string;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(step.get(at) ?? []));
    }
    return seen;
  };
  const below = reach([id], back);
  const fromCited = reach(cited, next);
  const above = reach([id], next);
  const toCiting = reach(citing, back);
  const on = (n: string, a: Set<string>, b: Set<string>) =>
    a.has(n) && b.has(n);
  const lit = edges.filter(
    ([a, b]) =>
      (on(a, below, fromCited) && on(b, below, fromCited)) ||
      (on(a, above, toCiting) && on(b, above, toCiting)),
  );
  const ends = new Set([id, ...cited, ...citing]);
  const via = new Set<string>();
  for (const [a, b] of lit)
    for (const n of [a, b]) if (!ends.has(n)) via.add(n);
  return { edges: lit, via: [...via] };
}

/**
 * Bundles: where every one of some theorems is cited by every one of some
 * others (a biclique in the drawing), the two sets are drawn as merged
 * nodes, stacks, and their citations as one edge between them: edge
 * compression, as in power graphs (Dwyer et al., "Edge Compression
 * Techniques for Visualization of Dense Directed Graphs", 2013). Found
 * greedily, the bundle saving most first, each theorem in one stack at
 * most, two theorems a side at least; one saving fewer than MIN_SAVED
 * edges isn't worth the reading. The drawing is a transitive reduction,
 * so no theorem in a stack cites another in it. Open folds' theorems,
 * drawn in their regions, aren't stacked.
 */
export function bundled(drawing: Drawn): Drawn {
  const MIN_SAVED = 3;
  const eligible = new Set(
    drawing.nodes
      .filter((n) => n.kind === "theorem" && !n.fold)
      .map((n) => n.id),
  );
  const left = new Set(
    drawing.edges
      .filter(([a, b]) => eligible.has(a) && eligible.has(b))
      .map(([a, b]) => `${a}\n${b}`),
  );
  const used = new Set<string>();
  const stacks: Stack[] = [];
  const bundles: NonNullable<Drawn["bundles"]> = [];
  for (let round = 0; round < 1000; round++) {
    // What cites what, among the edges and theorems not yet bundled.
    const citers = new Map<string, Set<string>>();
    const cites = new Map<string, Set<string>>();
    for (const key of left) {
      const [a, b] = key.split("\n") as [string, string];
      if (used.has(a) || used.has(b)) continue;
      if (!citers.has(a)) citers.set(a, new Set());
      citers.get(a)?.add(b);
      if (!cites.has(b)) cites.set(b, new Set());
      cites.get(b)?.add(a);
    }
    let best: { from: string[]; to: string[]; saved: number } | null = null;
    for (const [t, sources] of cites) {
      if (sources.size < 2) continue;
      // Grow the citing side from t, keeping the cited side shared.
      let from = [...sources];
      const to = [t];
      for (;;) {
        const candidates = new Set<string>();
        for (const s of from)
          for (const u of citers.get(s) ?? [])
            if (!to.includes(u)) candidates.add(u);
        let pick: { u: string; from: string[]; saved: number } | null = null;
        for (const u of candidates) {
          const shared = from.filter((s) => cites.get(u)?.has(s));
          const saved = shared.length * (to.length + 1) - 1;
          if (
            shared.length >= 2 &&
            saved > (pick?.saved ?? from.length * to.length - 1)
          )
            pick = { u, from: shared, saved };
        }
        if (!pick) break;
        to.push(pick.u);
        from = pick.from;
      }
      const saved = from.length * to.length - 1;
      if (to.length >= 2 && saved > (best?.saved ?? 0))
        best = { from: [...from].sort(), to: [...to].sort(), saved };
    }
    if (!best || best.saved < MIN_SAVED) break;
    const id = `stack:${stacks.length}`;
    stacks.push(
      { id: `${id}a`, members: best.from },
      { id: `${id}b`, members: best.to },
    );
    bundles.push({ id, from: `${id}a`, to: `${id}b` });
    for (const n of [...best.from, ...best.to]) used.add(n);
  }
  if (!stacks.length) return drawing;
  // A stack's rows in the drawing's order.
  const order = new Map(drawing.nodes.map((n, i) => [n.id, i]));
  for (const stack of stacks)
    stack.members.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return { ...drawing, stacks, bundles };
}

/** How many of a set of theorems stand at each status. */
export function tally(
  nodes: readonly BlueprintNode[],
): Record<Status, number> {
  const out: Record<Status, number> = {
    proved: 0,
    open: 0,
    failing: 0,
    missing: 0,
    unchecked: 0,
  };
  for (const node of nodes)
    if (node.kind !== "definition" && node.kind !== "axiom")
      out[node.status]++;
  return out;
}
