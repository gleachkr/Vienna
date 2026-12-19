// Laying out what the view draws: the theorems that cite or are cited, by
// ELK's layered algorithm (Sugiyama's method: layers left to right, what
// is cited to the left of what cites it, crossings kept down), run in a
// worker so the view stays live while it works; and those standing alone,
// in rows under the rest, file by file. Edges are routed orthogonally, as
// disassemblers draw control flow (each in a lane of its own between the
// layers, corners rounded), or as splines, ELK's conservative ones, which
// keep clear of the theorems.

import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
// The layout engine's worker, as its source, to start from a blob: a
// frame with an opaque origin has no URL to start one from.
import elkWorker from "elkjs/lib/elk-worker.min.js" with { type: "text" };
import type { Drawn, DrawnNode, Stack } from "./scope";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Laid {
  boxes: Map<string, Box>;
  /**
   * Each edge's path, as SVG path data: from a theorem to a theorem, or,
   * a bundle's, from a stack to a stack.
   */
  edges: Array<{ from: string; to: string; d: string; bundle?: string }>;
  /** Captions over the rows of those standing alone. */
  captions: Array<{ text: string; x: number; y: number }>;
  /** The open folds' regions, by the theorem on top. */
  regions: Map<string, Box>;
  /** The stacks, merged nodes of a row each (scope.ts, `bundled`). */
  stacks: Map<string, Box>;
  width: number;
  height: number;
}

/** Above this many nodes, a quicker layout, less carefully untangled. */
const CAREFUL = 300;
const GAP = 10;
/** A theorem's height, and a stack's row's. */
export const ROW = 24;
/** Room over an open fold's theorems for its caption. */
export const REGION_TOP = 24;
/** How round an orthogonal edge's corners are. */
const CORNER = 6;
const ROW_GAP = 40;

/**
 * The engine, spoken to as elk-api.js would (`register`, then `layout`
 * requests, answered by id), without elk-api.js, whose module wrapper
 * Bun's bundler can't make a classic script of.
 */
interface Engine {
  layout(graph: ElkNode): Promise<ElkNode>;
}

let engine: Engine | null = null;

function elk(): Engine {
  if (engine) return engine;
  const source = elkWorker;
  let worker: Worker;
  try {
    worker = new Worker(
      URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
    );
  } catch {
    // No workers here: the engine in this thread (it blocks the view
    // while it works, but works).
    worker = inThread(source);
  }
  const waiting = new Map<
    number,
    { resolve: (graph: ElkNode) => void; reject: (error: unknown) => void }
  >();
  let next = 0;
  worker.onmessage = (event: MessageEvent) => {
    const { id, data, error } = event.data ?? {};
    const then = waiting.get(id);
    waiting.delete(id);
    if (error) then?.reject(error);
    else then?.resolve(data as ElkNode);
  };
  const ask = (message: object) =>
    new Promise<ElkNode>((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...message, id });
    });
  void ask({ cmd: "register", algorithms: ["layered"] });
  engine = {
    layout: (graph) =>
      ask({
        cmd: "layout",
        graph,
        layoutOptions: {},
        options: { logging: false, measureExecutionTime: false },
      }),
  };
  return engine;
}

/**
 * The engine's worker script, run here: loaded as a CommonJS module, it
 * exports a stand-in for a worker instead of listening as one.
 */
function inThread(source: string): Worker {
  const shim = `(() => { const module = { exports: {} }; const exports = module.exports;
${source}
;globalThis.__elkWorker = module.exports.Worker; })();`;
  let real: Worker | null = null;
  const queued: unknown[] = [];
  const proxy = {
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage(message: unknown) {
      if (real) real.postMessage(message);
      else queued.push(message);
    },
    terminate() {},
  };
  const script = document.createElement("script");
  script.src = URL.createObjectURL(
    new Blob([shim], { type: "text/javascript" }),
  );
  script.onload = () => {
    const FakeWorker = (globalThis as { __elkWorker?: new () => Worker })
      .__elkWorker;
    if (!FakeWorker) return;
    real = new FakeWorker();
    real.onmessage = (e) => proxy.onmessage?.(e);
    for (const message of queued.splice(0)) real.postMessage(message);
  };
  document.head.append(script);
  return proxy as unknown as Worker;
}

export async function layOut(
  drawn: Drawn,
  size: (node: DrawnNode) => { w: number; h: number },
  routing: "orthogonal" | "splines" = "orthogonal",
): Promise<Laid> {
  const linked = new Set(drawn.edges.flat());
  const sizes = new Map(drawn.nodes.map((n) => [n.id, size(n)] as const));
  const boxes = new Map<string, Box>();
  const edges: Laid["edges"] = [];
  const captions: Laid["captions"] = [];
  const regions = new Map<string, Box>();
  const stackBoxes = new Map<string, Box>();
  let width = 0;
  let height = 0;

  const shape = (n: DrawnNode): ElkNode => ({
    id: n.id,
    width: sizes.get(n.id)?.w ?? 0,
    height: sizes.get(n.id)?.h ?? 0,
  });
  // A stack: one node, a row to each theorem in it. Each citation of a
  // row's meets it at a port of its own, spread down the middle of the
  // row as ELK spreads a plain node's: two citations sharing a port would share a
  // line, and ELK joins all the lines that meet at a port, so those of
  // different theorems would run together. The bundle's edge meets the
  // stack at a port of its own, clear of the rows' (`bundleAt`).
  const stackOf = new Map<string, Stack>();
  for (const stack of drawn.stacks ?? [])
    for (const m of stack.members) stackOf.set(m, stack);
  const portOwner = new Map<string, string>();
  /** Each stacked theorem's ports on its left (citing it), and its right. */
  const rowPorts = new Map<string, { in: string[]; out: string[] }>();
  const portFor = (side: "in" | "out", member: string, edge: string) => {
    const id = `${side}:${edge}:${member}`;
    const row = rowPorts.get(member) ?? { in: [], out: [] };
    row[side].push(id);
    rowPorts.set(member, row);
    portOwner.set(id, member);
    return id;
  };
  const stackNode = (stack: Stack): ElkNode => {
    const w = Math.max(...stack.members.map((m) => sizes.get(m)?.w ?? 0));
    const ports: NonNullable<ElkNode["ports"]> = [];
    const taken = { in: [] as number[], out: [] as number[] };
    stack.members.forEach((m, i) => {
      for (const side of ["in", "out"] as const) {
        const ids = rowPorts.get(m)?.[side] ?? [];
        ids.forEach((id, j) => {
          // In the row's middle half, clear of the lines between rows.
          const y =
            i * ROW + ROW / 4 + (ROW / 2) * ((j + 1) / (ids.length + 1));
          ports.push({
            id,
            x: side === "in" ? 0 : w,
            y,
            width: 0,
            height: 0,
          });
          taken[side].push(y);
        });
      }
    });
    for (const side of ["in", "out"] as const) {
      const id = `${side}:${stack.id}`;
      ports.push({
        id,
        x: side === "in" ? 0 : w,
        y: bundleAt(stack.members.length, taken[side]),
        width: 0,
        height: 0,
      });
      portOwner.set(id, stack.id);
    }
    return {
      id: stack.id,
      width: w,
      height: stack.members.length * ROW,
      ports,
      layoutOptions: { "elk.portConstraints": "FIXED_POS" },
    };
  };
  // The citations a bundle stands for, drawn as its one edge.
  const covered = new Map<string, string>();
  for (const bundle of drawn.bundles ?? []) {
    const from = drawn.stacks?.find((s) => s.id === bundle.from);
    const to = drawn.stacks?.find((s) => s.id === bundle.to);
    for (const a of from?.members ?? [])
      for (const b of to?.members ?? []) covered.set(`${a}\n${b}`, bundle.id);
  }
  const elkEdges: ElkExtendedEdge[] = [];
  drawn.edges.forEach(([from, to], i) => {
    if (covered.has(`${from}\n${to}`)) return;
    const id = `e${i}`;
    elkEdges.push({
      id,
      sources: [stackOf.has(from) ? portFor("out", from, id) : from],
      targets: [stackOf.has(to) ? portFor("in", to, id) : to],
    });
  });
  for (const bundle of drawn.bundles ?? [])
    elkEdges.push({
      id: `bundle:${bundle.id}`,
      sources: [`out:${bundle.from}`],
      targets: [`in:${bundle.to}`],
      // Wider than drawn, so ELK keeps other lines well clear of it.
      layoutOptions: { "elk.edge.thickness": "12" },
    });

  // An open fold's theorems, in a region of their own (a compound node).
  const children: ElkNode[] = [];
  const inRegion = new Map<string, ElkNode>();
  const stacked = new Set<string>();
  for (const node of drawn.nodes) {
    if (!linked.has(node.id)) continue;
    const stack = stackOf.get(node.id);
    if (stack) {
      if (!stacked.has(stack.id)) children.push(stackNode(stack));
      stacked.add(stack.id);
      continue;
    }
    if (!node.fold) {
      children.push(shape(node));
      continue;
    }
    let region = inRegion.get(node.fold);
    if (!region) {
      region = {
        id: `fold:${node.fold}`,
        layoutOptions: {
          "elk.padding": `[top=${REGION_TOP},left=10,bottom=10,right=10]`,
        },
        children: [],
      };
      inRegion.set(node.fold, region);
      children.push(region);
    }
    region.children?.push(shape(node));
  }
  if (children.length) {
    const careful = children.length <= CAREFUL;
    // Splines take a while to route: a large drawing has straight lines.
    const edgeRouting =
      routing === "orthogonal"
        ? "ORTHOGONAL"
        : careful
          ? "SPLINES"
          : "POLYLINE";
    const graph: ElkNode = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.spacing.nodeNode": "10",
        "elk.layered.spacing.nodeNodeBetweenLayers": "48",
        "elk.spacing.componentComponent": "28",
        "elk.edgeRouting": edgeRouting,
        "elk.layered.edgeRouting.splines.mode": "CONSERVATIVE",
        ...(inRegion.size
          ? { "elk.hierarchyHandling": "INCLUDE_CHILDREN" }
          : {}),
        ...(careful
          ? {
              "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
              "elk.layered.crossingMinimization.thoroughness": "30",
            }
          : {
              "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
              "elk.layered.crossingMinimization.thoroughness": "3",
              "elk.layered.cycleBreaking.strategy": "GREEDY",
            }),
      },
      children,
      edges: elkEdges,
    };
    const result = await elk().layout(graph);
    const boxOf = (n: ElkNode, dx: number, dy: number): Box => ({
      x: dx + (n.x ?? 0),
      y: dy + (n.y ?? 0),
      w: n.width ?? 0,
      h: n.height ?? 0,
    });
    const offsets = new Map<string, { x: number; y: number }>([
      ["root", { x: 0, y: 0 }],
    ]);
    const laidEdges: ElkExtendedEdge[] = [
      ...((result.edges ?? []) as ElkExtendedEdge[]),
    ];
    for (const child of result.children ?? []) {
      const stack = drawn.stacks?.find((s) => s.id === child.id);
      if (stack) {
        const box = boxOf(child, 0, 0);
        stackBoxes.set(stack.id, box);
        stack.members.forEach((m, i) => {
          boxes.set(m, { x: box.x, y: box.y + i * ROW, w: box.w, h: ROW });
        });
        continue;
      }
      if (!child.id.startsWith("fold:")) {
        boxes.set(child.id, boxOf(child, 0, 0));
        continue;
      }
      const region = boxOf(child, 0, 0);
      regions.set(child.id.slice(5), region);
      offsets.set(child.id, { x: region.x, y: region.y });
      for (const inner of child.children ?? [])
        boxes.set(inner.id, boxOf(inner, region.x, region.y));
      laidEdges.push(...((child.edges ?? []) as ElkExtendedEdge[]));
    }
    for (const edge of laidEdges) {
      const source = edge.sources[0] ?? "";
      const target = edge.targets[0] ?? "";
      const from = portOwner.get(source) ?? source;
      const to = portOwner.get(target) ?? target;
      const bundle = edge.id.startsWith("bundle:")
        ? edge.id.slice(7)
        : undefined;
      // Its points are its container's, a region's or the drawing's.
      const at =
        offsets.get((edge as { container?: string }).container ?? "root") ??
        offsets.get("root");
      for (const section of edge.sections ?? []) {
        const points = [
          section.startPoint,
          ...(section.bendPoints ?? []),
          section.endPoint,
        ].map((p) => ({ x: p.x + (at?.x ?? 0), y: p.y + (at?.y ?? 0) }));
        edges.push({
          from,
          to,
          ...(bundle ? { bundle } : {}),
          d:
            edgeRouting === "ORTHOGONAL"
              ? roundedPath(points)
              : pathOf(points, edgeRouting === "SPLINES"),
        });
      }
    }
    width = result.width ?? 0;
    height = result.height ?? 0;
  }

  // Those standing alone: in rows, file by file, as wide as the rest.
  const alone = drawn.nodes.filter((n) => !linked.has(n.id));
  if (alone.length) {
    const rowWidth = Math.max(width, 900);
    let y = height ? height + ROW_GAP : 0;
    const groups = [...new Set(alone.map((n) => n.group))];
    for (const group of groups) {
      if (groups.length > 1 || height) {
        captions.push({ text: group, x: 0, y: y + 12 });
        y += 20;
      }
      let x = 0;
      let rowHeight = 0;
      for (const node of alone.filter((n) => n.group === group)) {
        const { w, h } = sizes.get(node.id) ?? { w: 0, h: 0 };
        if (x > 0 && x + w > rowWidth) {
          x = 0;
          y += rowHeight + GAP;
          rowHeight = 0;
        }
        boxes.set(node.id, { x, y, w, h });
        x += w + GAP;
        rowHeight = Math.max(rowHeight, h);
        width = Math.max(width, x - GAP);
      }
      y += rowHeight + GAP * 2;
    }
    height = y - GAP * 2;
  }
  return {
    boxes,
    edges,
    captions,
    regions,
    stacks: stackBoxes,
    width,
    height,
  };
}

/**
 * Where on a stack's side its bundle's edge meets it, the stack `rows`
 * rows high: on a line between two rows, so it reads as the whole stack's
 * and not one row's; the line furthest from the ports its rows' own
 * citations meet it at there (`taken`), so the heavy line isn't taken for
 * one of theirs; of those, the nearest the middle.
 */
export function bundleAt(rows: number, taken: readonly number[]): number {
  let best = { y: Math.floor(rows / 2) * ROW, clear: -1, off: Infinity };
  for (let k = 1; k < rows; k++) {
    const y = k * ROW;
    const clear = Math.min(Infinity, ...taken.map((t) => Math.abs(t - y)));
    const off = Math.abs(y - (rows * ROW) / 2);
    if (clear > best.clear || (clear === best.clear && off < best.off))
      best = { y, clear, off };
  }
  return best.y;
}

/** ELK's points as a path: a spline's come in threes, as cubic Béziers. */
function pathOf(
  points: ReadonlyArray<{ x: number; y: number }>,
  spline: boolean,
): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let d = `M${r(first.x)},${r(first.y)}`;
  if (spline && rest.length >= 3 && rest.length % 3 === 0) {
    for (let i = 0; i < rest.length; i += 3) {
      const [a, b, c] = [rest[i], rest[i + 1], rest[i + 2]];
      if (a && b && c)
        d += ` C${r(a.x)},${r(a.y)} ${r(b.x)},${r(b.y)} ${r(c.x)},${r(c.y)}`;
    }
  } else for (const p of rest) d += ` L${r(p.x)},${r(p.y)}`;
  return d;
}

const r = (n: number) => Math.round(n * 10) / 10;

/** Right-angled bends, rounded: each corner cut by a small curve. */
function roundedPath(
  points: ReadonlyArray<{ x: number; y: number }>,
): string {
  const [first] = points;
  if (!first) return "";
  let d = `M${r(first.x)},${r(first.y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    if (!a || !b || !c) continue;
    const into = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const out = Math.hypot(c.x - b.x, c.y - b.y) || 1;
    const k = Math.min(CORNER, into / 2, out / 2);
    const p = {
      x: b.x - ((b.x - a.x) / into) * k,
      y: b.y - ((b.y - a.y) / into) * k,
    };
    const q = {
      x: b.x + ((c.x - b.x) / out) * k,
      y: b.y + ((c.y - b.y) / out) * k,
    };
    d += ` L${r(p.x)},${r(p.y)} Q${r(b.x)},${r(b.y)} ${r(q.x)},${r(q.y)}`;
  }
  const last = points[points.length - 1];
  if (last && points.length > 1) d += ` L${r(last.x)},${r(last.y)}`;
  return d;
}
