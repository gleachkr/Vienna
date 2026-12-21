// The Fitch panel: the proof at Vienna's caret, as Carnap's users write a
// Fitch proof, one step a line (`formula :rule lines`, indented for each
// subproof), in a small editor like Aufbau-Server's Fitch exercise: step
// numbers, the scope bars, Backspace removing one character, Enter keeping
// the indentation. Edits go to the worker, a moment after typing stops,
// which writes them into the file; Undo there takes them back.
//
// The bars are drawn as the server's editor draws them: a bar a line
// opens starts halfway down it (╷), so a subproof beside one just closed
// shows a seam; enclosing bars run the full height; under an assumption
// that opens a subproof, a rule runs from its bar to an edge the whole
// proof shares. What Aufbau says colours a step's number (red for an
// error, gold for an open goal or a warning), its message on hover; the
// step at Vienna's caret is shaded; a step's number, clicked, goes there.
// A line's own problems (no justification, a citation of a closed
// subproof, a line where the rule wants a range) are underlined as it is
// typed. Shift-Alt-F tidies the formulas of the lines selected: the worker
// reads them and prints them as the theory displays them.
//
// It runs in Vienna's panel frame, which provides `vienna`, and Vienna's
// colours and fonts as CSS variables (src/plugins/panel.ts).

import type { FrameVienna } from "@aufbau/vienna-plugin";
import {
  defaultKeymap,
  deleteCharBackwardStrict,
  history,
  historyKeymap,
  insertNewlineKeepIndent,
} from "@codemirror/commands";
import {
  Annotation,
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import {
  citationProblems,
  type RuleShape,
  readFitchText,
} from "./fitch-text";
import { i18n, speak } from "./i18n";
import type { FitchView, PanelMessage, StepMark } from "./view";

declare const vienna: FrameVienna<unknown, unknown>;

speak(vienna.locale);

const post = (message: PanelMessage) => vienna.post(message);

/** Px before the first bar; chars a bar sits left of its subproof's text. */
const BASE = 8;
const GAP = 1;
/** Chars the assumption rule runs past the widest line. */
const OVERHANG = 3;
const EDIT_DELAY = 300;

const style = document.createElement("style");
style.textContent = `
html, body { height: 100%; }
body { display: flex; flex-direction: column; }
header { padding: 10px 14px 6px; }
h1 { font: 500 13px var(--mono); color: var(--muted); margin: 0;
  display: flex; flex-wrap: wrap; gap: 2px 14px; }
h1 .statement { color: var(--ink); font-weight: 400; }
h1.error { color: var(--bad); }
h1.goal, h1.warning { color: var(--gold-text); }
.note { color: var(--muted); margin: 0; padding: 0 14px 8px; font-size: 13px; }
.none { color: var(--muted); margin: 0; padding: 12px 14px; }
#editor { flex: 1; min-height: 0; }
`;
document.head.append(style);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px", background: "var(--paper)" },
  "&.cm-focused": { outline: "none" },
  // As Vienna's editor: ligatures, so -> reads as an arrow.
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    lineHeight: "1.65",
    fontVariantLigatures: "contextual",
  },
  ".cm-content": { caretColor: "var(--ink)", padding: "4px 0" },
  ".cm-cursor": { borderLeftColor: "var(--ink)" },
  ".cm-gutters": {
    background: "var(--paper)",
    border: "none",
    color: "var(--muted)",
  },
  ".cm-gutterElement": { padding: "0 4px 0 10px", cursor: "pointer" },
  ".cm-fitch-step.error": { color: "var(--bad)", fontWeight: "600" },
  ".cm-fitch-step.goal, .cm-fitch-step.warning": {
    color: "var(--gold-text)",
    fontWeight: "600",
  },
  ".cm-line.cm-fitch-current": { backgroundColor: "var(--gold-wash)" },
  ".cm-line.cm-fitch-problem": {
    textDecoration: "underline wavy var(--bad)",
    textDecorationSkipInk: "none",
    textUnderlineOffset: "4px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    background: "var(--selection)",
  },
});

/** What the worker said, beside the text: marks, the caret's step. */
interface Info {
  assumption: string[];
  shapes: Record<string, RuleShape>;
  marks: StepMark[];
  current: number | null;
}

const setInfo = StateEffect.define<Info>();
const infoField = StateField.define<Info>({
  create: () => ({ assumption: [], shapes: {}, marks: [], current: null }),
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(setInfo)) return effect.value;
    return value;
  },
});
const newInfo = (update: ViewUpdate) =>
  update.transactions.some((tr) => tr.effects.some((e) => e.is(setInfo)));

/** A change that came from the worker, not from typing. */
const fromWorker = Annotation.define<boolean>();

function readOf(state: EditorState) {
  const { assumption } = state.field(infoField);
  return readFitchText(state.doc.toString(), (rule) =>
    assumption.includes(rule),
  );
}

/** Each line's problems: its own, and its citations'. */
function problemsOf(state: EditorState): Map<number, string> {
  const read = readOf(state);
  const { shapes } = state.field(infoField);
  const problems = new Map<number, string>();
  const all = [
    ...read.problems,
    ...citationProblems(read, (rule) => shapes[rule]),
  ];
  for (const p of all)
    problems.set(
      p.line,
      [problems.get(p.line), p.message].filter(Boolean).join("\n"),
    );
  return problems;
}

class StepMarker extends GutterMarker {
  constructor(
    readonly step: number,
    readonly mark: StepMark | undefined,
  ) {
    super();
  }
  override eq(other: StepMarker): boolean {
    return (
      other.step === this.step &&
      other.mark?.status === this.mark?.status &&
      other.mark?.message === this.mark?.message
    );
  }
  override toDOM(): Node {
    const span = document.createElement("span");
    span.className = `cm-fitch-step ${this.mark?.status ?? ""}`;
    span.textContent = String(this.step);
    span.dataset.step = String(this.step);
    if (this.mark) span.title = this.mark.message;
    return span;
  }
}

/** The proof on screen, as the worker last described it. */
let shown: Extract<FitchView, { kind: "proof" }> | null = null;

/** Step numbers: nonblank lines only, as the steps are counted. */
const steps = gutter({
  class: "cm-fitch-steps",
  lineMarker(view, line) {
    const at = view.state.doc.lineAt(line.from).number - 1;
    const read = readOf(view.state).lines.find((l) => l.line === at);
    if (!read) return null;
    const mark = view.state
      .field(infoField)
      .marks.find((m) => m.step === read.step);
    return new StepMarker(read.step, mark);
  },
  lineMarkerChange: (update) => update.docChanged || newInfo(update),
  initialSpacer: () => new StepMarker(99, undefined),
  domEventHandlers: {
    click(view, line) {
      const at = view.state.doc.lineAt(line.from).number - 1;
      const read = readOf(view.state).lines.find((l) => l.line === at);
      if (read && shown) post({ show: read.step, name: shown.name });
      return true;
    },
  },
});

const INK =
  "linear-gradient(color-mix(in srgb, var(--ink) 80%, transparent) 0 0)";

/** The bars, the rules, the caret's step and the problems, per line. */
function lineDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const read = readOf(state);
  const info = state.field(infoField);
  const width = view.defaultCharacterWidth || 8;
  const x = (column: number) =>
    Math.round(BASE + Math.max(0, column - GAP) * width);
  let widest = 0;
  for (let n = 1; n <= state.doc.lines; n++)
    widest = Math.max(widest, Array.from(state.doc.line(n).text).length);
  const right = BASE + (widest + OVERHANG) * width;
  const problems = problemsOf(state);

  const builder = new RangeSetBuilder<Decoration>();
  const byLine = new Map(read.lines.map((l) => [l.line, l]));
  // A blank line carries the bars of the line before it.
  let carried: number[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const at = n - 1;
    const line = byLine.get(at);
    const columns = line ? line.columns : carried;
    const openFrom = line ? line.openFrom : columns.length;
    if (line) carried = line.columns;
    // Each bar and rule a background layer; longhands, so a line's own
    // background colour (the caret's step) shows beneath them.
    const layers: Array<[position: string, size: string]> = [];
    columns.forEach((column, i) => {
      // A bar this line opens starts halfway down it.
      layers.push(
        i >= openFrom
          ? [`${x(column)}px 100%`, "1px 50%"]
          : [`${x(column)}px 0`, "1px 100%"],
      );
    });
    for (let i = openFrom; i < columns.length; i++) {
      const left = x(columns[i] ?? 0);
      layers.push([
        `${left}px 100%`,
        `${Math.max(0, Math.round(right - left))}px 1px`,
      ]);
    }
    const classes: string[] = [];
    if (line && line.step === info.current) classes.push("cm-fitch-current");
    const problem = problems.get(at);
    if (problem) classes.push("cm-fitch-problem");
    const attributes: Record<string, string> = {
      style: `padding-left:${BASE}px;${
        layers.length
          ? `background-image:${layers.map(() => INK).join(",")};background-position:${layers.map((l) => l[0]).join(",")};background-size:${layers.map((l) => l[1]).join(",")};background-repeat:no-repeat;`
          : ""
      }`,
    };
    if (classes.length) attributes.class = classes.join(" ");
    if (problem) attributes.title = problem;
    const from = state.doc.line(n).from;
    builder.add(from, from, Decoration.line({ attributes }));
  }
  return builder.finish();
}

const decorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = lineDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.geometryChanged || newInfo(update))
        this.decorations = lineDecorations(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// --------------------------------------------------------------- the page

const header = document.createElement("header");
const title = document.createElement("h1");
const titleName = document.createElement("span");
const titleStatement = document.createElement("span");
titleStatement.className = "statement";
title.append(titleName, titleStatement);
header.append(title);
const note = document.createElement("p");
note.className = "note";
const none = document.createElement("p");
none.className = "none";
const host = document.createElement("div");
host.id = "editor";
document.body.append(header, note, none, host);

/** The last edit sent, and whether there's typing since it was. */
let sent = 0;
let dirty = false;
let timer = 0;

function sendEdit(view: EditorView): void {
  clearTimeout(timer);
  if (!shown || !dirty) return;
  dirty = false;
  post({
    edit: { name: shown.name, text: view.state.doc.toString(), seq: ++sent },
  });
}

const readOnly = new Compartment();

const editor = new EditorView({
  parent: host,
  state: EditorState.create({
    doc: "",
    extensions: [
      infoField,
      steps,
      decorations,
      history(),
      keymap.of([
        { key: "Backspace", run: deleteCharBackwardStrict },
        { key: "Shift-Alt-f", run: tidy },
        { key: "Enter", run: insertNewlineKeepIndent },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        "aria-label": i18n.t(
          "Fitch proof",
          {},
          {
            comment: "The panel's editor, for assistive technology.",
          },
        ),
      }),
      readOnly.of([]),
      theme,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        if (update.transactions.every((tr) => tr.annotation(fromWorker)))
          return;
        dirty = true;
        clearTimeout(timer);
        timer = window.setTimeout(() => sendEdit(update.view), EDIT_DELAY);
      }),
    ],
  }),
});

/** The formula on each nonblank line selected, and its line. */
function selectedFormulas(state: EditorState) {
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++)
      lines.add(n);
  }
  const out: Array<{ line: number; text: string }> = [];
  for (const n of lines) {
    const text = state.doc.line(n).text;
    const colon = text.lastIndexOf(":");
    const formula = (colon < 0 ? text : text.slice(0, colon)).trim();
    if (formula) out.push({ line: n - 1, text: formula });
  }
  return out;
}

/** Ask the worker to tidy the selected lines' formulas. */
function tidy(view: EditorView): boolean {
  if (!shown || shown.readOnly) return false;
  const formulas = selectedFormulas(view.state);
  if (formulas.length) post({ tidy: { name: shown.name, formulas } });
  return true;
}

/** Put tidied formulas in, where the lines still hold what was asked. */
function tidied(
  formulas: Array<{ line: number; before: string; after: string | null }>,
): void {
  const { doc } = editor.state;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (const { line, before, after } of formulas) {
    if (after === null || after === before || line >= doc.lines) continue;
    const text = doc.line(line + 1);
    const start = text.text.indexOf(before);
    const colon = text.text.lastIndexOf(":");
    if (start < 0 || (colon >= 0 && start + before.length > colon)) continue;
    changes.push({
      from: text.from + start,
      to: text.from + start + before.length,
      insert: after,
    });
  }
  if (changes.length) editor.dispatch({ changes, userEvent: "input.tidy" });
}

function render(view: FitchView): void {
  if (view.kind === "tidied") {
    tidied(view.formulas);
    return;
  }
  if (view.kind === "none") {
    sendEdit(editor);
    shown = null;
    header.hidden = note.hidden = host.hidden = true;
    none.hidden = false;
    none.textContent = view.message;
    return;
  }
  none.hidden = true;
  header.hidden = host.hidden = false;
  titleName.textContent = view.name;
  titleStatement.textContent = view.statement ?? "";
  title.className = view.mark?.status ?? "";
  title.title = view.mark?.message ?? "";
  note.hidden = !view.readOnly;
  note.textContent = view.readOnly
    ? i18n.t(
        "Shown, not for editing here. {reason}",
        { reason: view.readOnly },
        { comment: "A proof in the panel; reason: why it can't be edited." },
      )
    : "";

  const other = shown?.name !== view.name;
  // Another proof: whatever was typed for the last one goes first.
  if (other) sendEdit(editor);
  shown = view;
  const info: Info = {
    assumption: view.assumption,
    shapes: view.shapes,
    marks: view.marks,
    current: view.current,
  };
  const effects = [
    setInfo.of(info),
    readOnly.reconfigure(
      view.readOnly
        ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
        : [],
    ),
  ];
  const doc = editor.state.doc.toString();
  // The worker's text, unless what was typed here hasn't reached it yet.
  const take = other || (!dirty && view.seq >= sent);
  if (take && doc !== view.text) {
    const head = editor.state.selection.main.head;
    editor.dispatch({
      changes: { from: 0, to: doc.length, insert: view.text },
      selection: { anchor: other ? 0 : Math.min(head, view.text.length) },
      effects,
      annotations: [fromWorker.of(true)],
    });
  } else editor.dispatch({ effects });
}

render({ kind: "none", message: i18n.t("Put the caret in a proof.") });
vienna.onMessage((message) => render(message as FitchView));
