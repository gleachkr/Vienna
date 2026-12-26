// The Git panel, in two tabs: the tree of commits with the branches and tags
// on it (clicking one opens it), and the edits not committed with the
// stashes they can be set aside in. It runs in Vienna's panel frame, which provides `vienna` and Vienna's
// colours and fonts as CSS variables (src/plugins/panel.ts).

import type {
  FrameVienna,
  GitCommit,
  GitHead,
  GitRefs,
  GitStash,
} from "@aufbau/vienna-plugin";
import { type Line, layOut, missing, type Row, visible } from "./graph";
import { i18n, speak } from "./i18n";
import {
  branchesOf,
  type FromPanel,
  kindOf,
  type PanelState,
  trunkOf,
} from "./panel-state";

declare const vienna: FrameVienna<PanelState, FromPanel>;

speak(vienna.locale);

const style = document.createElement("style");
style.textContent = `
main { padding: 12px 14px; display: grid; gap: 14px; font-size: 14px; }
main > div { display: grid; gap: 18px; min-width: 0; }
[role=tablist] { display: flex; gap: 18px; }
[hidden], main > div:empty { display: none; }
[role=tab] { color: var(--muted); text-decoration: none; padding-bottom: 3px; }
[role=tab][aria-selected=true] { color: var(--ink);
  border-bottom: 2px solid var(--ink); }
section { display: grid; gap: 6px; min-width: 0; }
summary { font-size: 13px; font-weight: 400; color: var(--muted); margin: 0; }
summary { cursor: pointer; }
p { margin: 0; }
.quiet { color: var(--muted); font-size: 13px; }
.problem { color: var(--bad); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
details ul { margin-top: 6px; }
li { min-width: 0; overflow-wrap: anywhere; }
button {
  font: inherit; color: var(--ink); background: none; text-align: left;
  border: 0; padding: 0; cursor: pointer; overflow-wrap: anywhere;
  text-decoration: underline; text-decoration-color: var(--rule);
  text-underline-offset: 3px;
}
button:hover { color: var(--gold-text); text-decoration-color: currentColor; }
button:focus-visible, input:focus-visible, summary:focus-visible {
  outline: 2px solid var(--gold); outline-offset: 2px;
}
.open { font-weight: 700; }
.row { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
.stash { display: flex; gap: 12px; align-items: baseline; }
.tree { gap: 0; }
.tree li { display: flex; align-items: center; gap: 6px; height: 28px;
  cursor: pointer; }
.tree li[aria-current] { cursor: default; }
.tree svg { flex: none; stroke: var(--muted); fill: none; stroke-width: 1.5; }
.tree circle { fill: var(--paper); }
.tree .beyond { stroke-dasharray: 2 3; }
.tree [aria-current] circle { fill: var(--gold); stroke: var(--gold); }
.tree .subject { white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; min-width: 3em; text-decoration: none; }
.ref { flex: none; max-width: 100%; font: 12px var(--mono);
  padding: 1px 5px; border: 1px solid var(--ink); text-decoration: none;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tree .ref { max-width: 50%; }
.refs { gap: 6px; }
.tag { border-color: var(--rule); color: var(--muted); }
.ref.open { background: var(--ink); border-color: var(--ink);
  color: var(--paper); }
button.request { flex: none; display: flex; padding: 4px; margin: 0 -2px; }
button.request svg { stroke: currentColor; }
input {
  font: inherit; color: var(--ink); background: var(--paper);
  border: 0; border-bottom: 1px solid var(--ink); border-radius: 0;
  padding: 2px 0; min-width: 0; flex: 1;
}
`;
document.head.append(style);

const main = document.createElement("main");
document.body.append(main);

/** What's said over the tabs, the tabs, and what each shows. */
const above = document.createElement("div");
const tabs = document.createElement("div");
const panes = {
  history: document.createElement("div"),
  stashes: document.createElement("div"),
};
type Pane = keyof typeof panes;
const PANES: Pane[] = ["history", "stashes"];
const tabFor = {
  history: document.createElement("button"),
  stashes: document.createElement("button"),
};

function choose(pane: Pane): void {
  for (const each of PANES) {
    const chosen = each === pane;
    panes[each].hidden = !chosen;
    tabFor[each].setAttribute("aria-selected", String(chosen));
    tabFor[each].tabIndex = chosen ? 0 : -1;
  }
}

tabs.setAttribute("role", "tablist");
for (const each of PANES) {
  const tab = tabFor[each];
  tab.type = "button";
  tab.id = `tab-${each}`;
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-controls", each);
  tab.addEventListener("click", () => choose(each));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const other = each === "history" ? "stashes" : "history";
    choose(other);
    tabFor[other].focus();
  });
  panes[each].id = each;
  panes[each].setAttribute("role", "tabpanel");
  panes[each].setAttribute("aria-labelledby", tab.id);
  tabs.append(tab);
}
tabs.hidden = true;
choose("history");
main.append(above, tabs, panes.history, panes.stashes);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...children);
  return made;
}

function button(label: string, message: FromPanel, className = "") {
  const made = el("button", className, label);
  made.type = "button";
  made.addEventListener("click", () => vienna.post(message));
  return made;
}

const dates = new Intl.DateTimeFormat(vienna.locale, {
  dateStyle: "medium",
});
const dateOf = (when: string | number) => {
  const date = new Date(when);
  return Number.isNaN(date.getTime()) ? "" : dates.format(date);
};

/** Kept over redrawing: what's being typed. */
const input = document.createElement("input");
input.setAttribute(
  "aria-label",
  i18n.t(
    "A name for the stash",
    {},
    { comment: "A stash: edits set aside. Labels a text field." },
  ),
);
input.placeholder = i18n.t(
  "name (optional)",
  {},
  { comment: "In the empty field for a stash's name." },
);
const setAside = () => vienna.post({ ask: "stash", name: input.value });
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) setAside();
});

/** Said over the tree when a tag or a commit is open. */
function openSection(kind: "branch" | "tag" | "commit"): HTMLElement | null {
  if (kind === "branch") return null;
  return el(
    "p",
    "quiet",
    i18n.t(
      "Not a branch, so it can't take a commit. Edits made here can be stashed, and put back on a branch.",
      {},
      { comment: "Under the tag or commit that's open." },
    ),
  );
}

/** The edits not committed, and a way to set them aside. */
function editsSection(edits: string[]): HTMLElement | null {
  if (!edits.length) return null;
  const edited = el(
    "p",
    "",
    i18n.t(
      "{count, plural, one {# edited file, not committed.} other {# edited files, not committed.}}",
      { count: edits.length },
    ),
  );
  edited.title = edits.join("\n");
  // Not a form: the panel's sandbox submits none.
  const stash = el(
    "button",
    "",
    i18n.t(
      "Stash",
      {},
      { comment: "Button (a verb): sets the edits aside." },
    ),
  );
  stash.type = "button";
  stash.addEventListener("click", setAside);
  return el("section", "", edited, el("div", "stash", input, stash));
}

function stashSection(stashes: GitStash[]): HTMLElement {
  if (!stashes.length)
    return el(
      "p",
      "quiet",
      i18n.t(
        "No stashes. A stash is edits set aside, to put back later or on another branch.",
        {},
        { comment: "In place of the list of stashes." },
      ),
    );
  const list = el("ul");
  for (const stash of stashes) {
    const files = el(
      "span",
      "quiet",
      i18n.t(
        "{count, plural, one {# file} other {# files}}, from {ref}, {date}",
        {
          count: stash.files.length,
          ref: /^[0-9a-f]{40}$/.test(stash.ref)
            ? stash.ref.slice(0, 7)
            : stash.ref,
          date: dateOf(stash.created),
        },
        { comment: "A stash: the branch it's from, and when it was made." },
      ),
    );
    files.title = stash.files.join("\n");
    const row = el(
      "div",
      "row",
      files,
      button(
        i18n.t(
          "Put back",
          {},
          { comment: "Button: a stash's edits, back on the branch open." },
        ),
        { ask: "pop", id: stash.id },
      ),
      button(i18n.t("Delete…", {}, { comment: "Button: deletes a stash." }), {
        ask: "drop",
        id: stash.id,
      }),
    );
    const item = el("li");
    if (stash.name) item.append(el("div", "", stash.name));
    item.append(row);
    list.append(item);
  }
  return el(
    "section",
    "",
    list,
    el(
      "p",
      "quiet",
      i18n.t(
        "Kept in this browser only.",
        {},
        { comment: "Under the list of stashes." },
      ),
    ),
  );
}

interface Labelled {
  name: string;
  is: "branch" | "tag";
}

const asBranch = ({ name }: { name: string }): Labelled => ({
  name,
  is: "branch",
});
const asTag = ({ name }: { name: string }): Labelled => ({
  name,
  is: "tag",
});

/** To the forge's page for merging the branch that's open. */
function requestButton(forge: GitHead["forge"]): HTMLElement {
  const made = button("", { ask: "mergeRequest" }, "request");
  const label =
    forge.kind === "gitlab"
      ? i18n.t("Open a merge request on {forge}…", { forge: forge.name })
      : i18n.t("Open a pull request on {forge}…", { forge: forge.name });
  made.title = label;
  made.setAttribute("aria-label", label);
  const icon = svg("svg", {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    "stroke-width": 1.5,
    "aria-hidden": "true",
  });
  // Two branches, one turning in to the other.
  const dot = (x: number, y: number) =>
    `M${x - 2} ${y}a2 2 0 1 0 4 0a2 2 0 1 0 -4 0`;
  icon.append(
    svg("path", {
      d: `${dot(3.5, 3)}${dot(3.5, 13)}${dot(12.5, 13)}M3.5 5v6M12.5 11V6a3 3 0 0 0 -3 -3H7.5M10 .5L7.5 3L10 5.5`,
    }),
  );
  made.append(icon);
  return made;
}

/**
 * A branch's or a tag's name: clicked, it opens, unless it's `open`. The
 * open branch may have a button to ask for its merging after it.
 */
function labelOf(
  { name, is }: Labelled,
  open: boolean,
  request: GitHead["forge"] | null,
): HTMLElement[] {
  const label = open
    ? el("span", `ref open ${is}`, name)
    : button(name, { ask: "open", ref: name }, `ref ${is}`);
  label.title = name;
  return open && is === "branch" && request
    ? [label, requestButton(request)]
    : [label];
}

/** The forge to ask for the open branch's merging, if it can be asked. */
function requestTo(head: GitHead, refs: GitRefs): GitHead["forge"] | null {
  return head.forge.kind !== "git" &&
    kindOf(head.ref, refs) === "branch" &&
    head.ref !== refs.default
    ? head.forge
    : null;
}

function refList(
  refs: Labelled[],
  open: string | null,
  request: GitHead["forge"] | null,
): HTMLElement {
  const list = el("ul", "refs");
  for (const ref of refs) {
    const item = el("li", "", ...labelOf(ref, ref.name === open, request));
    if (ref.name === open) item.setAttribute("aria-current", "true");
    list.append(item);
  }
  return list;
}

/** The list of refs outside the tree is left open, over redrawing. */
let unfolded = false;

const joined = new Intl.ListFormat(vienna.locale, {
  type: "unit",
  style: "short",
});

/** The branches and tags the tree doesn't show, folded away. */
function restSection(
  refs: GitRefs,
  head: GitHead,
  shown: Set<string> | null,
): HTMLElement[] {
  const open = head.ref;
  const kind = kindOf(open, refs);
  const sections: HTMLElement[] = [];
  const outside = ({ commit }: { commit: string }) => !shown?.has(commit);
  let branches = branchesOf(refs).filter(outside);
  if (!shown) {
    // No tree: the branches are what there is to show.
    sections.push(
      refList(
        branches.map(asBranch),
        kind === "branch" ? open : null,
        requestTo(head, refs),
      ),
      el(
        "p",
        "quiet",
        i18n.t("Vienna can't read a plain git server's history."),
      ),
    );
    branches = [];
  }
  const tags = refs.tags.filter(outside);
  const counts: string[] = [];
  if (branches.length)
    counts.push(
      i18n.t(
        "{count, plural, one {# more branch} other {# more branches}}",
        { count: branches.length },
        {
          comment:
            "A heading that opens the list: git's branches that aren't in the tree above it. May be followed by the next one, about tags.",
        },
      ),
    );
  if (tags.length)
    counts.push(
      i18n.t(
        "{count, plural, one {# more tag} other {# more tags}}",
        { count: tags.length },
        { comment: "The same, of git's tags." },
      ),
    );
  if (counts.length) {
    const details = el(
      "details",
      "",
      el("summary", "", joined.format(counts)),
      refList(
        [...branches.map(asBranch), ...tags.map(asTag)],
        kind === "tag" ? open : null,
        null,
      ),
    );
    details.open = unfolded;
    details.addEventListener("toggle", () => {
      unfolded = details.open;
    });
    sections.push(details);
  }
  if (refs.truncated)
    sections.push(
      el(
        "p",
        "quiet",
        i18n.t("There are more branches or tags than are listed here."),
      ),
    );
  return sections;
}

const ROW = 28;
/** The lanes' part of a row, however many there are. */
const LANES = 140;

function svg(name: string, attributes: Record<string, string | number>) {
  const made = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes))
    made.setAttribute(key, String(value));
  return made;
}

/** A row's part of the tree: the lines through it, and its dot. */
function lines(row: Row, lanes: number): SVGElement {
  const step = Math.min(14, LANES / lanes);
  const x = (lane: number) => (lane + 0.5) * step;
  const drawing = svg("svg", {
    width: lanes * step,
    height: ROW,
    "aria-hidden": "true",
  });
  const draw = ({ from, to, beyond }: Line, top: number) => {
    const [a, b, middle] = [x(from), x(to), top + ROW / 4];
    drawing.append(
      svg("path", {
        d: `M${a} ${top}C${a} ${middle} ${b} ${middle} ${b} ${top + ROW / 2}`,
        class: beyond ? "beyond" : "",
      }),
    );
  };
  for (const line of row.above) draw(line, 0);
  for (const line of row.below) draw(line, ROW / 2);
  drawing.append(
    svg("circle", {
      cx: x(row.lane),
      cy: ROW / 2,
      r: Math.min(4, step / 2),
    }),
  );
  return drawing;
}

function treeSection(
  commits: GitCommit[],
  refs: GitRefs,
  head: GitHead,
): HTMLElement {
  const kind = kindOf(head.ref, refs);
  const { rows, lanes } = layOut(commits, trunkOf(refs));
  const request = requestTo(head, refs);
  const list = el("ul", "tree");
  list.setAttribute(
    "aria-label",
    i18n.t(
      "Commits",
      {},
      { comment: "What the tree is of, for a screen reader: git's." },
    ),
  );
  for (const row of rows) {
    const { commit } = row;
    const here = commit.id === head.commit;
    const branches = branchesOf(refs).filter((b) => b.commit === commit.id);
    const tags = refs.tags.filter((t) => t.commit === commit.id);
    // A branch's last commit is where to go on with it, so that's opened
    // as the branch: a commit by itself takes no edits.
    const ref = branches[0]?.name ?? commit.id;
    const subject = commit.subject || commit.id.slice(0, 7);
    const labels = [...branches.map(asBranch), ...tags.map(asTag)].flatMap(
      (label) =>
        labelOf(label, label.name === head.ref && label.is === kind, request),
    );
    const item = el(
      "li",
      "",
      lines(row, lanes),
      ...labels,
      here
        ? el("span", "subject open", subject)
        : button(subject, { ask: "open", ref }, "subject"),
    );
    item.title = [
      subject,
      [commit.id.slice(0, 7), commit.author, dateOf(commit.date)]
        .filter(Boolean)
        .join(" · "),
    ].join("\n");
    if (here) item.setAttribute("aria-current", "true");
    else
      item.addEventListener("click", (event) => {
        // The dot, or beside the words; a button does its own.
        if (!(event.target as Element).closest("button"))
          vienna.post({ ask: "open", ref });
      });
    list.append(item);
  }
  const section = el("section", "", list);
  if (missing(commits).length)
    section.append(
      el(
        "p",
        "",
        button(
          i18n.t("Older commits", {}, { comment: "Button: shows more." }),
          { ask: "older" },
        ),
      ),
    );
  return section;
}

function folderSection(): HTMLElement {
  return el(
    "p",
    "quiet",
    i18n.t(
      "This is a folder on this computer: use your own git for its branches.",
    ),
  );
}

function problemSection(problem: string): HTMLElement {
  const said = el("p", "problem", problem);
  said.setAttribute("role", "alert");
  return said;
}

/** The parts of each place as last drawn, by what they were drawn from. */
const drawn = new Map<HTMLElement, Map<string, Node[]>>();
type Part = [from: unknown[], draw: () => Array<Node | null>];

/**
 * Draw a place's parts, keeping each that hasn't changed: a button replaced
 * as something else comes would lose the click on it.
 */
function fill(place: HTMLElement, parts: Part[]): void {
  const before = drawn.get(place) ?? new Map<string, Node[]>();
  const now = new Map<string, Node[]>();
  for (const [from, draw] of parts) {
    const key = JSON.stringify(from);
    now.set(
      key,
      before.get(key) ?? draw().filter((part): part is Node => !!part),
    );
  }
  for (const [key, nodes] of before)
    if (!now.has(key))
      for (const node of nodes) node.parentNode?.removeChild(node);
  let next = place.firstChild;
  for (const node of [...now.values()].flat())
    if (node === next) next = next.nextSibling;
    else place.insertBefore(node, next);
  drawn.set(place, now);
}

function nameTabs(tree: boolean, stashes: number): void {
  const names = {
    history: tree
      ? i18n.t("History", {}, { comment: "A tab: git's commits." })
      : i18n.t("Branches", {}, { comment: "A tab: git's." }),
    stashes: stashes
      ? i18n.t(
          "Stashes ({count})",
          { count: stashes },
          { comment: "A tab: edits set aside, and how many times." },
        )
      : i18n.t("Stashes", {}, { comment: "A tab: edits set aside." }),
  };
  for (const each of PANES)
    if (tabFor[each].textContent !== names[each])
      tabFor[each].textContent = names[each];
}

/** The tree has been drawn with every branch it begins with. */
let settled = false;

function render(state: PanelState): void {
  const { head, refs, reading, stashes, problem } = state;
  const commits =
    state.commits && refs && head
      ? visible(state.commits, trunkOf(refs), head.commit)
      : state.commits;
  const kind = head && refs ? kindOf(head.ref, refs) : "branch";
  // Moved to a new part while a name is typed: the keyboard stays there.
  const typing = document.activeElement === input;
  fill(above, [
    [["problem", problem], () => [problem ? problemSection(problem) : null]],
    [
      ["folder", head === null],
      () => [head === null ? folderSection() : null],
    ],
  ]);
  tabs.hidden = !head;
  if (!head) return;
  nameTabs(commits !== null, stashes.length);
  fill(panes.history, [
    [["open", kind], () => [openSection(kind)]],
    [
      ["tree", commits, refs, head.ref, head.commit, head.forge],
      () => [commits && refs ? treeSection(commits, refs, head) : null],
    ],
    [
      // Once it's settled which branches the tree has. (Not known yet, or
      // never: JSON has one null for both.)
      [
        "refs",
        refs,
        head.ref,
        head.forge,
        reading,
        commits === null,
        commits,
      ],
      () =>
        refs && !reading && commits !== undefined
          ? restSection(
              refs,
              head,
              commits && new Set(commits.map((c) => c.id)),
            )
          : [],
    ],
  ]);
  fill(panes.stashes, [
    [["edits", head.edited], () => [editsSection(head.edited)]],
    [["stashes", stashes], () => [stashSection(stashes)]],
  ]);
  // Where you are, until the tree has settled; then it's the person's to
  // scroll.
  if (!settled && commits) {
    main.querySelector(".tree [aria-current]")?.scrollIntoView({
      block: "nearest",
    });
    settled = !reading;
  }
  if (typing && input.isConnected) input.focus();
}

vienna.onMessage(render);
