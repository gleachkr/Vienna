// The Blueprint view: the graph the worker reads (graph.ts), drawn as
// scope.ts says and laid out by layout.ts, in an SVG that pans (drag, or
// scroll) and zooms (Ctrl and scroll, pinch, + and -). Selecting a theorem
// (click, or find it by name) shows what it says and how it stands, and
// draws in what it cites and what cites it; Enter or a double click shows
// its proof in the editor. Arrow keys follow the citations: left to what
// it cites, right to what cites it. The bar switches between every theorem
// and the files; a theorem's neighborhood can be drawn alone, so many
// citations either way, or all the way.

import type { FrameVienna } from "@aufbau/vienna-plugin";
import type { BlueprintNode, Status } from "@aufbau/vienna-project/blueprint";
import { type Laid, layOut } from "./layout";
import {
  type BlueprintSettings,
  DEFAULT_SETTINGS,
  type FromView,
  type ToView,
} from "./messages";
import {
  allFit,
  bundled,
  type Drawn,
  type DrawnNode,
  drawn as drawnFor,
  fits,
  folded,
  groupOf,
  pathsOf,
  type Scope,
  startScope,
  tally,
} from "./scope";

declare const vienna: FrameVienna<ToView, FromView>;

/** Beside the editor: the editor follows what's chosen here, and back. */
const beside = () => !!vienna.layout?.split;

const SVG = "http://www.w3.org/2000/svg";

/** How each status looks: fill, stroke, and how it's named. */
const LOOKS: Record<
  Status | "rests",
  { fill: string; stroke: string; dash?: boolean; label: string }
> = {
  proved: {
    fill: "color-mix(in srgb, var(--ok) 24%, var(--paper))",
    stroke: "var(--ok)",
    label: "proved",
  },
  rests: {
    fill: "var(--paper)",
    stroke: "var(--ok)",
    label: "proved, resting on the unproved",
  },
  open: {
    fill: "color-mix(in srgb, var(--gold) 26%, var(--paper))",
    stroke: "var(--gold)",
    label: "open",
  },
  failing: {
    fill: "color-mix(in srgb, var(--bad) 22%, var(--paper))",
    stroke: "var(--bad)",
    label: "failing",
  },
  missing: {
    fill: "var(--paper)",
    stroke: "var(--structure)",
    dash: true,
    label: "to prove",
  },
  unchecked: {
    fill: "var(--panel)",
    stroke: "var(--rule)",
    label: "not checked yet",
  },
};

function statusStyles(): string {
  return Object.entries(LOOKS)
    .map(
      ([status, look]) =>
        `.s-${status} rect.body { fill: ${look.fill}; stroke: ${look.stroke};${look.dash ? " stroke-dasharray: 3 2;" : ""} }
.seg.s-${status} { fill: ${look.dash ? "var(--rule)" : look.stroke}; }
.badge.s-${status} rect { fill: ${status === "proved" ? "var(--panel)" : look.fill}; stroke: ${status === "proved" ? "var(--rule)" : look.stroke}; }
.far .node.s-${status} rect.body { fill: ${status === "proved" ? look.fill : look.dash ? "var(--paper)" : look.stroke}; }`,
    )
    .join("\n");
}

const style = document.createElement("style");
style.textContent = `
html, body { height: 100%; overflow: hidden; }
body { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.bar {
  display: flex; align-items: center; gap: 6px 14px; flex-wrap: wrap;
  padding: 6px 14px; border-bottom: 1px solid var(--rule);
  font-size: 12.5px; color: var(--muted);
}
.crumbs { display: flex; gap: 6px; align-items: baseline; min-width: 0; }
.crumbs button {
  border: 0; background: none; padding: 0; font: inherit; color: var(--muted);
  cursor: pointer;
}
.crumbs button:hover {
  color: var(--ink); text-decoration: underline; text-underline-offset: 3px;
}
.crumbs .here { color: var(--ink); }
.switch { display: inline-flex; gap: 10px; }
.switch button {
  border: 0; background: none; font: inherit; color: var(--muted);
  padding: 0; cursor: pointer;
}
.switch button:hover { color: var(--ink); }
.switch button + button::before { content: "·"; margin-right: 10px; color: var(--rule); }
/* Definitions and Bundle: words, as the switch's are; ink when on. */
.toggle {
  border: 0; background: none; font: inherit; color: var(--muted);
  padding: 0; cursor: pointer;
}
.toggle:hover { color: var(--ink); }
.toggle[aria-pressed="true"] { color: var(--ink); font-weight: 500; }
.switch button[aria-pressed="true"] { color: var(--ink); font-weight: 500; }
.switch button:disabled { cursor: default; opacity: 0.5; }
.crumbs select.depth {
  font: inherit; color: var(--ink); background: var(--paper);
  border: 1px solid var(--rule); border-radius: 5px; padding: 1px 4px;
}
.crumbs .cut { color: var(--muted); }
.spacer { flex: 1; }
.stage { position: relative; min-height: 0; }
svg.canvas { display: block; width: 100%; height: 100%; cursor: grab; touch-action: none; }
svg.canvas.panning { cursor: grabbing; }
svg.canvas:focus { outline: none; }
.edge { fill: none; stroke: var(--structure); stroke-width: 1; opacity: 0.55; }
.selecting .edge { opacity: 0.12; }
.stub { fill: none; stroke: var(--structure); stroke-width: 1.2; stroke-dasharray: 3 3; pointer-events: stroke; }
.selecting .stub { opacity: 0.3; }
.lit { fill: none; stroke: var(--ink); stroke-width: 1.4; opacity: 0.8; }
.edge.mention, .lit.mention { stroke-dasharray: 5 3; }
.node { cursor: pointer; }
.node rect.body { stroke-width: 1.2; }
.node text { font-family: var(--mono); font-size: 12px; fill: var(--ink); dominant-baseline: central; pointer-events: none; }
.node.file rect.body { fill: var(--paper); stroke: var(--rule); }
.node.file:hover rect.body { stroke: var(--structure); }
.node.file text { font-family: var(--ui); font-size: 13px; font-weight: 500; }
.node.file text.count { font-size: 11px; font-weight: 400; fill: var(--muted); }
.selecting .node { opacity: 0.3; }
.selecting .node.near, .selecting .node.chosen { opacity: 1; }
.selecting .node.via { opacity: 0.6; }
.node.near rect.body { stroke: var(--ink); stroke-width: 1.6; }
.node .halo { fill: none; stroke: var(--ink); stroke-width: 1.5; display: none; }
.node.chosen .halo, .node.focus .halo { display: block; }
.node.focus .halo { stroke: var(--gold); stroke-width: 2; }
.selecting .node.focus { opacity: 1; }
.far .node:not(.file) text { display: none; }
.far .edge { opacity: 0.3; }
.badge rect { fill: var(--panel); stroke: var(--rule); }
.badge text { font-family: var(--ui); font-size: 11px; font-weight: 500; fill: var(--muted); text-anchor: middle; }
.badge:hover rect { stroke: var(--structure); }
.region rect { fill: color-mix(in srgb, var(--panel) 70%, var(--paper)); stroke: var(--rule); stroke-dasharray: 4 3; }
.region .close { font-family: var(--ui); font-size: 11.5px; fill: var(--muted); cursor: pointer; }
.region .close:hover { fill: var(--ink); text-decoration: underline; }
.selecting .region { opacity: 0.5; }
.node.row rect.body { stroke: none; }
.stack rect { fill: none; stroke: var(--structure); stroke-width: 1.4; pointer-events: none; }
.stack line { stroke: var(--rule); pointer-events: none; }
.edge.bundle { stroke-width: 3; opacity: 0.6; }
.lit.bundle { stroke-width: 3.4; }
.selecting .stack { opacity: 0.5; }
.caption { font-family: var(--ui); font-size: 12px; fill: var(--muted); }
${statusStyles()}
.note {
  position: absolute; inset: 0; display: grid; place-items: center; margin: 0;
  color: var(--muted); pointer-events: none; text-align: center; padding: 20px;
}
`;
document.head.append(style);

const lookOf = (node: BlueprintNode): Status | "rests" =>
  node.status === "proved" && !node.complete ? "rests" : node.status;

// ------------------------------------------------------------------ page

const bar = el("div", "bar");
const crumbs = el("nav", "crumbs");
crumbs.setAttribute("aria-label", "Where");
const switcher = el("div", "switch");
switcher.setAttribute("role", "group");
switcher.setAttribute("aria-label", "Draw");
const theoremsButton = el("button", "");
theoremsButton.type = "button";
theoremsButton.textContent = "Theorems";
const filesButton = el("button", "");
filesButton.type = "button";
filesButton.textContent = "Files";
switcher.append(theoremsButton, filesButton);
theoremsButton.addEventListener("click", () => goTop("all"));
filesButton.addEventListener("click", () => goTop("files"));
// Bundling: for this sitting, not a setting (the user: it belongs in the
// bar), and off to start.
const bundleButton = el("button", "toggle bundle");
bundleButton.type = "button";
bundleButton.textContent = "Bundle";
bundleButton.title =
  "Draw theorems all cited by the same theorems as one, joined by one edge";
bundleButton.setAttribute("aria-pressed", "false");
bundleButton.addEventListener("click", () => {
  bundling = !bundling;
  bundleButton.setAttribute("aria-pressed", String(bundling));
  render();
});
const definitionsButton = el("button", "toggle definitions");
definitionsButton.type = "button";
definitionsButton.textContent = "Definitions";
definitionsButton.title =
  "Draw the definitions too, each joined to what mentions it, dashed";
definitionsButton.setAttribute("aria-pressed", "false");
definitionsButton.addEventListener("click", () => {
  definitions = !definitions;
  definitionsButton.setAttribute("aria-pressed", String(definitions));
  takeNodes();
  render();
});
bar.append(
  switcher,
  crumbs,
  el("span", "spacer"),
  definitionsButton,
  bundleButton,
);

const stage = el("div", "stage");
const svg = document.createElementNS(SVG, "svg");
svg.classList.add("canvas");
svg.setAttribute("tabindex", "0");
svg.setAttribute("role", "img");
svg.setAttribute("aria-label", "The theorems and what each cites");
const world = document.createElementNS(SVG, "g");
const edgeLayer = document.createElementNS(SVG, "g");
const linkLayer = document.createElementNS(SVG, "g");
const nodeLayer = document.createElementNS(SVG, "g");
world.append(edgeLayer, linkLayer, nodeLayer);
svg.append(world);
const note = el("p", "note");
note.hidden = true;
stage.append(svg, note);
document.body.append(bar, stage);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attributes))
    element.setAttribute(k, String(v));
  return element;
}

// ----------------------------------------------------------------- state

/** Everything the worker sent; `nodes`, what's drawn of it. */
let allNodes: BlueprintNode[] = [];
let nodes: BlueprintNode[] = [];
let byId = new Map<string, BlueprintNode>();
/** By definition: the theorems and definitions that mention it. */
let mentionedIn = new Map<string, string[]>();
/** Definitions drawn: for this sitting, from the bar, as bundling is. */
let definitions = false;
/** Who cites each theorem. */
let users = new Map<string, string[]>();
let scope: Scope | null = null;
let settings: BlueprintSettings = DEFAULT_SETTINGS;
/** The folds opened, by the theorem on top. */
const opened = new Set<string>();
/** Bicliques drawn as stacks joined by one edge (scope.ts, `bundled`). */
let bundling = false;
/** The theorems drawn as a stack's rows. */
let inStack = new Set<string>();
/** Every theorem, or the files: what the bar's switch last chose. */
let top: "all" | "files" = "all";
/** How far neighborhoods reach, as last chosen; null: all the way. */
let depth: number | null = 2;
let selected: string | null = null;
let shown: Drawn = { nodes: [], edges: [] };
let laid: Laid | null = null;
let layoutKey = "";
/** The scope last laid out, as JSON. */
let laidScope = "";
/** On drawing a new scope, center the selected theorem rather than fit. */
let centerOnArrival = false;
let generation = 0;
const view = { x: 0, y: 0, k: 1 };
/** Fit the drawing to the window once the window has a size. */
let fitPending = false;
const elements = new Map<string, SVGGElement>();

vienna.onMessage((message) => {
  if (message.kind === "graph") {
    allNodes = message.nodes;
    takeNodes();
    if (!scope || !scopeStands(scope)) {
      scope = startScope(nodes);
      top = scope.kind === "all" ? "all" : "files";
    }
    if (top === "all" && !allFit(nodes)) top = "files";
    render();
  } else if (message.kind === "settings") {
    settings = message.settings;
    render();
  } else if (
    message.id &&
    message.id !== selected &&
    elements.has(message.id)
  ) {
    // What's chosen is the caret's: a theorem the caret goes to, in the
    // editor or by Vienna's palette, is chosen here too, if it's drawn,
    // and brought into sight. (Drawn elsewhere, it's a click away.)
    select(message.id, "caret");
  }
});

/** What's drawn of what the worker sent: definitions only if asked for. */
function takeNodes(): void {
  nodes = definitions
    ? allNodes
    : allNodes.filter((n) => n.kind !== "definition");
  byId = new Map(nodes.map((n) => [n.id, n]));
  users = new Map();
  mentionedIn = new Map();
  for (const node of nodes) {
    for (const use of node.uses)
      users.set(use, [...(users.get(use) ?? []), node.id]);
    for (const def of node.mentions)
      if (byId.has(def))
        mentionedIn.set(def, [...(mentionedIn.get(def) ?? []), node.id]);
  }
  if (selected && !byId.has(selected)) selected = null;
  if (scope && !scopeStands(scope)) {
    scope = startScope(nodes);
    top = scope.kind === "all" ? "all" : "files";
  }
}

/** Whether an edge drawn joins a definition: a mention, not a citation. */
function isMention(from: string, to: string): boolean {
  return (
    byId.get(from)?.kind === "definition" ||
    byId.get(to)?.kind === "definition"
  );
}

function scopeStands(s: Scope): boolean {
  if (s.kind === "neighborhood") return byId.has(s.id);
  if (s.kind === "file")
    return nodes.some((n) => groupOf(n.path) === s.group);
  return true;
}

// ---------------------------------------------------------------- render

/** Draw the scope: laid out again only if what's drawn has changed. */
function render(): void {
  if (!scope) return;
  shown = { nodes: [], edges: [] };
  renderCrumbs();
  if (!nodes.length) {
    say("No theorems here yet.");
    clear();
    return;
  }
  if (!fits(nodes, scope)) {
    const where = scope.kind === "file" ? scope.group : "the project";
    say(
      `${where} has too many theorems to draw at once. Find one to see its neighborhood.`,
    );
    clear();
    return;
  }
  let next = drawnFor(nodes, scope);
  // Folds where there's a whole file or more: a neighborhood is drawn as
  // asked.
  if (
    settings.fold !== "none" &&
    scope.kind !== "neighborhood" &&
    scope.kind !== "files"
  )
    next = folded(next, opened, settings.fold === "any");
  if (bundling && scope.kind !== "files") next = bundled(next);
  const key = JSON.stringify([
    scope,
    next.stacks,
    next.nodes.map((n) => [n.id, n.folded?.length ?? 0, n.fold ?? ""]),
    next.edges,
    next.clipped,
    settings.routing,
  ]);
  shown = next;
  inStack = new Set(next.stacks?.flatMap((s) => s.members) ?? []);
  renderCrumbs();
  if (key === layoutKey) {
    paint();
    return;
  }
  layoutKey = key;
  const mine = ++generation;
  if (next.nodes.length > 150)
    say(`Laying out ${next.nodes.length} theorems…`);
  const sameScope = laidScope === JSON.stringify(scope);
  laidScope = JSON.stringify(scope);
  const arrival = centerOnArrival;
  centerOnArrival = false;
  const anchor = sameScope && selected ? laid?.boxes.get(selected) : null;
  void layOut(next, measure, settings.routing).then(
    (result) => {
      if (mine !== generation) return;
      say(null);
      const before = anchor ? { ...anchor } : null;
      laid = result;
      draw();
      const after = selected ? laid.boxes.get(selected) : null;
      if (sameScope) {
        // The same drawing, changed: keep the selected theorem where it
        // was on screen, or else the view as it was.
        if (before && after) {
          view.x += (before.x - after.x) * view.k;
          view.y += (before.y - after.y) * view.k;
          transform();
        }
      } else if (arrival && selected && after) center(selected);
      else fit();
    },
    (error: unknown) => {
      if (mine !== generation) return;
      say(`Couldn't lay the blueprint out: ${String(error)}`);
    },
  );
}

function clear(): void {
  laid = null;
  layoutKey = "";
  laidScope = "";
  generation++;
  edgeLayer.replaceChildren();
  linkLayer.replaceChildren();
  nodeLayer.replaceChildren();
  elements.clear();
}

function say(text: string | null): void {
  note.hidden = text === null;
  note.textContent = text ?? "";
}

/** How far a clipped neighborhood's stubs reach. */
const STUB = 22;

const measurer = document.createElement("canvas").getContext("2d");

function measure(node: DrawnNode) {
  const root = getComputedStyle(document.documentElement);
  if (measurer)
    measurer.font =
      node.kind === "file"
        ? `500 13px ${root.getPropertyValue("--ui")}`
        : `12px ${root.getPropertyValue("--mono")}`;
  const width =
    measurer?.measureText(node.label).width ?? node.label.length * 7.5;
  return node.kind === "file"
    ? { w: Math.max(width, 110) + 24, h: 50 }
    : { w: Math.ceil(width) + 18 + badgeWidth(node), h: 24 };
}

/** A closed fold's badge, `+3`, at the right of its theorem. */
function badgeWidth(node: DrawnNode): number {
  if (!node.folded?.length) return 0;
  if (measurer)
    measurer.font = `500 11px ${getComputedStyle(document.documentElement).getPropertyValue("--ui")}`;
  const text = `+${node.folded.length}`;
  return Math.ceil(measurer?.measureText(text).width ?? text.length * 7) + 14;
}

/** Make the drawing's elements, from the layout. */
function draw(): void {
  if (!laid) return;
  edgeLayer.replaceChildren();
  nodeLayer.replaceChildren();
  linkLayer.replaceChildren();
  elements.clear();
  // An open fold: a region, under its theorems, with a way to close it.
  for (const [root, box] of laid.regions) {
    const region = svgEl("g", { class: "region" });
    region.append(
      svgEl("rect", {
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        rx: 8,
      }),
    );
    const close = svgEl("text", {
      x: box.x + 10,
      y: box.y + 15,
      class: "close",
    });
    close.dataset.fold = root;
    close.textContent = `Fold into ${byId.get(root)?.name ?? ""}`;
    region.append(close);
    edgeLayer.append(region);
  }
  for (const edge of laid.edges) {
    const path = svgEl("path", {
      d: edge.d,
      class: edge.bundle
        ? "edge bundle"
        : isMention(edge.from, edge.to)
          ? "edge mention"
          : "edge",
    });
    if (edge.bundle) {
      const title = svgEl("title", {});
      const [from, to] = [edge.from, edge.to].map(
        (id) => shown.stacks?.find((s) => s.id === id)?.members.length ?? 0,
      );
      title.textContent = `${(from ?? 0) * (to ?? 0)} citations: each of ${from} cited by each of ${to}`;
      path.append(title);
    }
    edgeLayer.append(path);
  }
  // Where a neighborhood stops: a dashed stub on the side it goes on.
  for (const { id, side, count } of shown.clipped ?? []) {
    const box = laid.boxes.get(id);
    if (!box) continue;
    const y = box.y + box.h / 2;
    const x = side === "uses" ? box.x : box.x + box.w;
    const out = side === "uses" ? -STUB : STUB;
    const stub = svgEl("path", {
      d: `M${x + out},${y} L${x},${y}`,
      class: "stub",
    });
    const title = svgEl("title", {});
    title.textContent =
      side === "uses"
        ? `cites ${count} more, not drawn`
        : `cited by ${count} more, not drawn`;
    stub.append(title);
    edgeLayer.append(stub);
  }
  for (const caption of laid.captions) {
    const text = svgEl("text", {
      x: caption.x,
      y: caption.y,
      class: "caption",
    });
    text.textContent = caption.text;
    edgeLayer.append(text);
  }
  for (const node of shown.nodes) {
    const box = laid.boxes.get(node.id);
    if (!box) continue;
    const g = svgEl("g", {
      class: `node ${node.kind === "theorem" ? "" : node.kind}`,
      transform: `translate(${box.x},${box.y})`,
    });
    g.dataset.id = node.id;
    g.append(
      svgEl("rect", {
        class: "halo",
        x: -3.5,
        y: -3.5,
        width: box.w + 7,
        height: box.h + 7,
        rx: 7,
      }),
      svgEl("rect", {
        class: "body",
        width: box.w,
        height: box.h,
        // A definition square, as leanblueprint draws one: a theorem round.
        rx: inStack.has(node.id) || node.kind === "definition" ? 0 : 5,
      }),
    );
    const label = svgEl("text", {
      x: node.kind === "file" ? 12 : 9,
      y: node.kind === "file" ? 15 : box.h / 2,
    });
    label.textContent = node.label;
    g.append(label);
    if (node.kind === "file") {
      const count = svgEl("text", { x: 12, y: 31, class: "count" });
      g.append(count);
      g.append(svgEl("g", { class: "bars" }));
    } else {
      const badge = badgeWidth(node);
      if (badge) {
        // A closed fold: how many are in it, shown on a click.
        const fold = svgEl("g", { class: "badge" });
        fold.dataset.fold = node.id;
        fold.append(
          svgEl("rect", {
            x: box.w - badge + 1,
            y: 4,
            width: badge - 6,
            height: box.h - 8,
            rx: 4,
          }),
        );
        const text = svgEl("text", {
          x: box.w - badge / 2 - 2,
          y: box.h / 2,
        });
        text.textContent = `+${node.folded?.length ?? 0}`;
        fold.append(text);
        const title = svgEl("title", {});
        title.textContent = `Folded in: ${(node.folded ?? [])
          .map((id) => byId.get(id)?.name ?? id)
          .join(", ")}`;
        fold.append(title);
        g.append(fold);
      }
    }
    const title = svgEl("title", {});
    g.append(title);
    nodeLayer.append(g);
    elements.set(node.id, g);
  }
  // A stack: its rows, one outline, a rule between each.
  for (const stack of shown.stacks ?? []) {
    const box = laid.stacks.get(stack.id);
    if (!box) continue;
    const outline = svgEl("g", { class: "stack" });
    for (let i = 1; i < stack.members.length; i++)
      outline.append(
        svgEl("line", {
          x1: box.x,
          x2: box.x + box.w,
          y1: box.y + (box.h / stack.members.length) * i,
          y2: box.y + (box.h / stack.members.length) * i,
        }),
      );
    outline.append(
      svgEl("rect", {
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        rx: 5,
      }),
    );
    nodeLayer.append(outline);
  }
  paint();
}

/** Status, selection and the caret: no layout needed. */
function paint(): void {
  for (const node of shown.nodes) {
    const g = elements.get(node.id);
    if (!g) continue;
    if (node.kind === "file") paintFile(g, node.id.slice(5));
    else {
      const theorem = byId.get(node.id);
      if (!theorem) continue;
      g.querySelector(".badge")?.setAttribute(
        "class",
        `badge s-${worstOf(node.folded ?? [])}`,
      );
      g.setAttribute(
        "class",
        `node s-${lookOf(theorem)}${theorem.kind === "definition" ? " definition" : ""}${inStack.has(node.id) ? " row" : ""}${scope?.kind === "neighborhood" && scope.id === node.id ? " focus" : ""}`,
      );
      // Where it stands, and the one thing a click doesn't do.
      const title = g.querySelector("title");
      if (title)
        title.textContent = `${theorem.name}\n${statusText(theorem)}\nDouble-click: its neighborhood.`;
    }
  }
  paintSelection();
}

/** A file: how many of its theorems are proved, and a bar of how each stands. */
function paintFile(g: SVGGElement, group: string): void {
  const inFile = nodes.filter(
    (n) => groupOf(n.path) === group && n.kind !== "definition",
  );
  const counts = tally(inFile);
  const count = g.querySelector("text.count");
  if (count)
    count.textContent = `${counts.proved} of ${inFile.length} proved`;
  const title = g.querySelector("title");
  if (title) title.textContent = `${group}: ${summary(counts)}`;
  const bars = g.querySelector("g.bars");
  const box = laid?.boxes.get(`file:${group}`);
  if (!bars || !box) return;
  const looks: Record<string, number> = {};
  for (const node of inFile)
    looks[lookOf(node)] = (looks[lookOf(node)] ?? 0) + 1;
  const width = box.w - 24;
  let x = 12;
  bars.replaceChildren(
    ...(Object.keys(LOOKS) as Array<keyof typeof LOOKS>)
      .filter((s) => looks[s])
      .map((s) => {
        const w = ((looks[s] ?? 0) / inFile.length) * width;
        const bar = svgEl("rect", {
          class: `seg s-${s}`,
          x,
          y: box.h - 10,
          width: Math.max(w, 1.5),
          height: 4,
        });
        x += w;
        return bar;
      }),
  );
}

/** The gravest look among theorems: what a closed fold's badge shows. */
function worstOf(ids: readonly string[]): Status | "rests" {
  const order: Array<Status | "rests"> = [
    "failing",
    "open",
    "missing",
    "unchecked",
    "rests",
  ];
  const looks = new Set(
    ids.flatMap((id) => {
      const node = byId.get(id);
      return node ? [lookOf(node)] : [];
    }),
  );
  return order.find((s) => looks.has(s)) ?? "proved";
}

function summary(counts: Record<Status, number>): string {
  return (Object.keys(counts) as Status[])
    .filter((s) => counts[s] > 0)
    .map((s) => `${counts[s]} ${LOOKS[s].label}`)
    .join(", ");
}

function renderCrumbs(): void {
  const fitsAll = allFit(nodes);
  theoremsButton.disabled = !fitsAll;
  theoremsButton.title = fitsAll ? "" : "Too many theorems to draw at once";
  theoremsButton.setAttribute("aria-pressed", String(top === "all"));
  filesButton.setAttribute("aria-pressed", String(top === "files"));
  const parts: HTMLElement[] = [];
  const crumb = (text: string, to: Scope | null) => {
    const sep = el("span", "sep");
    sep.textContent = "›";
    parts.push(sep);
    if (to) {
      const button = el("button", "");
      button.type = "button";
      button.textContent = text;
      button.addEventListener("click", () => go(to));
      parts.push(button);
    } else {
      const span = el("span", "here");
      span.textContent = text;
      parts.push(span);
    }
  };
  if (scope?.kind === "file") crumb(scope.group, null);
  else if (scope?.kind === "neighborhood") {
    const node = byId.get(scope.id);
    if (node && top === "files") {
      const file: Scope = { kind: "file", group: groupOf(node.path) };
      crumb(file.group, fits(nodes, file) ? file : null);
    }
    crumb(`${node?.name ?? ""}'s neighborhood`, null);
    parts.push(depthPicker(scope));
    const within = shown.within;
    if (within !== undefined) {
      const cut = el("span", "cut");
      cut.textContent = `too many: cut to ${steps(within)}`;
      parts.push(cut);
    }
  }
  crumbs.replaceChildren(...parts);
}

const steps = (n: number) => `${n} step${n === 1 ? "" : "s"}`;

/** How far a neighborhood reaches: so many citations, or all the way. */
function depthPicker(at: Scope & { kind: "neighborhood" }): HTMLElement {
  const select = el("select", "depth");
  select.setAttribute("aria-label", "How many citations away");
  for (const value of [1, 2, 3, 4, 5, null]) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = value === null ? "all the way" : steps(value);
    option.selected = value === at.depth;
    select.append(option);
  }
  select.addEventListener("change", () => {
    depth = select.value === "null" ? null : Number(select.value);
    go({ ...at, depth });
  });
  return select;
}

/** Every theorem, or the files. */
function goTop(to: "all" | "files"): void {
  if (to === "all" && !allFit(nodes)) return;
  top = to;
  go({ kind: to });
}

/** Open a closed fold, or close an open one. */
function toggleFold(root: string): void {
  if (opened.has(root)) opened.delete(root);
  else opened.add(root);
  render();
}

function go(to: Scope): void {
  scope = to;
  render();
}

/** Draw a theorem's neighborhood alone, it selected. */
function focus(id: string): void {
  selected = id;
  go({ kind: "neighborhood", id, depth });
}

// ------------------------------------------------------------- selection

/**
 * Choose a theorem: `reveal`, centered; "caret", the editor's caret went
 * there, so brought into sight, and the editor left where it is.
 */
function select(id: string | null, reveal: boolean | "caret" = false): void {
  selected = id;
  // Beside the editor, it shows the statement chosen; the keyboard stays.
  if (id && reveal !== "caret" && beside() && byId.has(id))
    vienna.post({ show: id, part: "statement", focus: false });
  // In a closed fold: open it.
  const holder = id
    ? shown.nodes.find((n) => n.folded?.includes(id))
    : undefined;
  if (id && holder) {
    opened.add(holder.id);
    centerOnArrival = true;
    render();
    return;
  }
  if (id && !elements.has(id) && scope) {
    // Not drawn here: draw where it is.
    const node = byId.get(id);
    if (node) {
      // Its file, if that can be drawn; else its neighborhood.
      const file: Scope = { kind: "file", group: groupOf(node.path) };
      if (scope.kind === "neighborhood" || !fits(nodes, file))
        scope = { kind: "neighborhood", id, depth };
      else if (scope.kind !== "all") scope = file;
      centerOnArrival = true;
      render();
      return;
    }
  }
  paintSelection();
  if (id && reveal === "caret") keepInSight(id);
  else if (id && reveal) center(id);
}

function paintSelection(): void {
  linkLayer.replaceChildren();
  for (const g of elements.values())
    g.classList.remove("chosen", "near", "via");
  const node = selected ? byId.get(selected) : null;
  const g = selected ? elements.get(selected) : null;
  // Drawing a theorem's neighborhood, with it selected, dims nothing:
  // every theorem drawn is related to it.
  const focused = scope?.kind === "neighborhood" && scope.id === selected;
  svg.classList.toggle("selecting", !!(node && g) && !focused);
  if (!node || !g || !laid) return;
  g.classList.add("chosen");
  // Its citations, along the edges drawn: only what the layout routed, so
  // nothing runs under a theorem. What it cites and what cites it are
  // outlined; the theorems between, half lit.
  const cited = [...node.uses, ...node.mentions].filter((u) =>
    elements.has(u),
  );
  const citing = [
    ...(users.get(node.id) ?? []),
    ...(mentionedIn.get(node.id) ?? []),
  ].filter((u) => elements.has(u));
  for (const id of [...cited, ...citing])
    elements.get(id)?.classList.add("near");
  const paths = pathsOf(shown.edges, node.id, cited, citing);
  for (const id of paths.via) elements.get(id)?.classList.add("via");
  const lit = new Set(paths.edges.map(([a, b]) => `${a}\n${b}`));
  // A bundle lights if any citation it stands for does.
  const litBundles = new Set<string>();
  for (const bundle of shown.bundles ?? []) {
    const from = shown.stacks?.find((s) => s.id === bundle.from)?.members;
    const to = shown.stacks?.find((s) => s.id === bundle.to)?.members;
    if (from?.some((a) => to?.some((b) => lit.has(`${a}\n${b}`))))
      litBundles.add(bundle.id);
  }
  for (const edge of laid.edges)
    if (
      edge.bundle
        ? litBundles.has(edge.bundle)
        : lit.has(`${edge.from}\n${edge.to}`)
    )
      linkLayer.append(
        svgEl("path", {
          d: edge.d,
          class: edge.bundle
            ? "lit bundle"
            : isMention(edge.from, edge.to)
              ? "lit mention"
              : "lit",
        }),
      );
}

function statusText(node: BlueprintNode): string {
  if (node.kind === "definition")
    switch (node.status) {
      case "missing":
        return "Not defined yet: its .mm0 leaves out its body, and no proof file fills it in.";
      case "failing":
        return `Failing: ${node.message ?? "Aufbau finds fault with it."}`;
      default:
        return "Defined.";
    }
  switch (node.status) {
    case "proved": {
      if (node.complete) return "Proved.";
      const pending = node.uses
        .filter((u) => !byId.get(u)?.complete)
        .map((u) => byId.get(u)?.name ?? u);
      return `Proved, but it cites ${pending.join(", ")}, not proved all the way down yet.`;
    }
    case "open":
      return `Open: ${node.message ?? "it has goals left."}`;
    case "failing":
      return `Failing: ${node.message ?? "Aufbau finds fault with it."}`;
    case "missing":
      return "Not proved yet: there's no proof under its name.";
    case "unchecked":
      return "Not checked yet.";
  }
}

// ------------------------------------------------------------ the camera

/** Below this scale names can't be read: statuses are drawn solid instead. */
const FAR = 0.45;

function transform(): void {
  world.setAttribute(
    "transform",
    `translate(${view.x},${view.y}) scale(${view.k})`,
  );
  svg.classList.toggle("far", view.k < FAR);
}

function fit(): void {
  if (!laid) return;
  const { width, height } = svg.getBoundingClientRect();
  if (!width || !height) {
    fitPending = true;
    return;
  }
  fitPending = false;
  const pad = 24;
  const k = Math.min(
    1,
    (width - pad * 2) / Math.max(laid.width, 1),
    (height - pad * 2) / Math.max(laid.height, 1),
  );
  view.k = Math.max(0.05, k);
  view.x = (width - laid.width * view.k) / 2;
  view.y = Math.max(pad, (height - laid.height * view.k) / 2);
  transform();
}

function center(id: string): void {
  const box = laid?.boxes.get(id);
  const { width, height } = svg.getBoundingClientRect();
  if (!box) return;
  if (!width || !height) {
    fitPending = true;
    return;
  }
  view.k = Math.max(view.k, 0.8);
  view.x = width / 2 - (box.x + box.w / 2) * view.k;
  view.y = height / 2 - (box.y + box.h / 2) * view.k;
  transform();
}

function zoomAt(factor: number, cx: number, cy: number): void {
  const k = Math.min(3, Math.max(0.05, view.k * factor));
  view.x = cx - ((cx - view.x) * k) / view.k;
  view.y = cy - ((cy - view.y) * k) / view.k;
  view.k = k;
  transform();
}

// Put beside the editor, or back in its place: the drawing fits again,
// once the window has its new size.
vienna.onLayout?.(() => {
  fitPending = true;
});

/** The window's size last time: on a change, its middle stays put. */
let lastSize = { width: 0, height: 0 };
new ResizeObserver(() => {
  const { width, height } = svg.getBoundingClientRect();
  if (fitPending) fit();
  else if (lastSize.width && width && height) {
    view.x += (width - lastSize.width) / 2;
    view.y += (height - lastSize.height) / 2;
    transform();
  }
  lastSize = { width, height };
}).observe(svg);

/** Bring a drawn theorem into sight, if it's out of it: no further. */
function keepInSight(id: string): void {
  const box = laid?.boxes.get(id);
  const { width, height } = svg.getBoundingClientRect();
  if (!box || !width || !height) return;
  const margin = 40;
  const left = view.x + box.x * view.k;
  const top = view.y + box.y * view.k;
  const right = left + box.w * view.k;
  const bottom = top + box.h * view.k;
  if (
    left >= margin &&
    top >= margin &&
    right <= width - margin &&
    bottom <= height - margin
  )
    return;
  view.x = width / 2 - (box.x + box.w / 2) * view.k;
  view.y = height / 2 - (box.y + box.h / 2) * view.k;
  transform();
}

svg.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey)
      zoomAt(
        Math.exp(-event.deltaY * 0.01),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    else {
      const unit = event.deltaMode === 1 ? 16 : 1;
      view.x -= event.deltaX * unit;
      view.y -= event.deltaY * unit;
      transform();
    }
  },
  { passive: false },
);

/** Pointers down on the canvas: one pans, two pinch. */
const pointers = new Map<number, { x: number; y: number }>();
let moved = 0;
let pinch: number | null = null;
/**
 * The node a press began on: the click that ends a drag is the canvas's,
 * which captures the pointer to pan.
 */
let pressed: string | null = null;
/** The fold a press began on: its badge, or an open fold's caption. */
let pressedFold: string | null = null;

svg.addEventListener("pointerdown", (event) => {
  svg.focus({ preventScroll: true });
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  pressed =
    (event.target as Element).closest<SVGGElement>(".node")?.dataset.id ??
    null;
  pressedFold =
    (event.target as Element).closest<SVGElement>("[data-fold]")?.dataset
      .fold ?? null;
  moved = 0;
  pinch = null;
  svg.classList.add("panning");
});

svg.addEventListener("pointermove", (event) => {
  const last = pointers.get(event.pointerId);
  if (!last) return;
  const dx = event.clientX - last.x;
  const dy = event.clientY - last.y;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  moved += Math.abs(dx) + Math.abs(dy);
  // A drag: the canvas keeps the pointer, so it pans past its edge. Not
  // on a mere press, whose capture could outlast the click.
  if (moved > 4 && !svg.hasPointerCapture(event.pointerId))
    svg.setPointerCapture(event.pointerId);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const rect = svg.getBoundingClientRect();
    if (pinch)
      zoomAt(
        distance / pinch,
        (a.x + b.x) / 2 - rect.left,
        (a.y + b.y) / 2 - rect.top,
      );
    pinch = distance;
    return;
  }
  view.x += dx;
  view.y += dy;
  transform();
});

const release = (event: PointerEvent) => {
  pointers.delete(event.pointerId);
  if (svg.hasPointerCapture(event.pointerId))
    svg.releasePointerCapture(event.pointerId);
  if (!pointers.size) svg.classList.remove("panning");
  pinch = null;
};
svg.addEventListener("pointerup", release);
svg.addEventListener("pointercancel", release);

svg.addEventListener("click", () => {
  if (moved > 4) return;
  if (pressedFold) {
    toggleFold(pressedFold);
    return;
  }
  const id = pressed;
  if (id?.startsWith("file:")) go({ kind: "file", group: id.slice(5) });
  else select(id);
});

svg.addEventListener("dblclick", () => {
  const id = pressed;
  if (id && byId.has(id)) focus(id);
});

svg.addEventListener("keydown", (event) => {
  const node = selected ? byId.get(selected) : null;
  const rect = svg.getBoundingClientRect();
  const drawnHere = (ids: readonly string[]) =>
    ids.filter((id) => elements.has(id));
  if (event.key === "+" || event.key === "=")
    zoomAt(1.25, rect.width / 2, rect.height / 2);
  else if (event.key === "-") zoomAt(0.8, rect.width / 2, rect.height / 2);
  else if (event.key === "0") fit();
  else if (event.key === "Escape" && selected) select(null);
  else if (event.key === "Enter" && node)
    vienna.post({ show: node.id, part: "proof" });
  else if (event.key === "ArrowLeft" && node) {
    const next = drawnHere([...node.uses, ...node.mentions])[0];
    if (next) select(next, true);
  } else if (event.key === "ArrowRight" && node) {
    const next = drawnHere([
      ...(users.get(node.id) ?? []),
      ...(mentionedIn.get(node.id) ?? []),
    ])[0];
    if (next) select(next, true);
  } else if (
    (event.key === "ArrowUp" || event.key === "ArrowDown") &&
    node &&
    laid
  ) {
    // The nearest drawn above or below, in the same column if there is one.
    const at = laid.boxes.get(node.id);
    if (!at) return;
    const down = event.key === "ArrowDown";
    let best: string | null = null;
    let bestScore = Infinity;
    for (const [id, box] of laid.boxes) {
      const dy = box.y - at.y;
      if (id === node.id || (down ? dy <= 0 : dy >= 0)) continue;
      const score = Math.abs(dy) + Math.abs(box.x - at.x) * 3;
      if (score < bestScore && !id.startsWith("file:")) {
        best = id;
        bestScore = score;
      }
    }
    if (best) select(best, true);
  } else return;
  event.preventDefault();
});
