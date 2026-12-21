// Folding, by the server's foldingRange: a Typst section under its heading,
// a block, a long call. The ranges are asked for a moment after typing
// stops (and once the server offers them: a plugin registers them when
// it's ready), and mapped through edits meanwhile. The fold gutter comes
// only into a file that has something to fold, so a file without (a proof
// file: Aufbau has none) looks as it did. Ctrl-Shift-[ and ] fold and
// unfold at the caret (Cmd-Alt-[ and ] on a Mac), CodeMirror's keys.

import {
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
} from "@codemirror/language";
import { LSPPlugin } from "@codemirror/lsp-client";
import {
  Compartment,
  type EditorState,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";

const DELAY_MS = 500;

interface Fold {
  /** The end of the line it starts on: what stays shown. */
  from: number;
  to: number;
}

const setFolds = StateEffect.define<Fold[]>();

/** The ranges that fold, as of the last answer, mapped through edits. */
const foldField = StateField.define<Fold[]>({
  create: () => [],
  update(folds, tr) {
    for (const effect of tr.effects)
      if (effect.is(setFolds)) return effect.value;
    if (!tr.docChanged) return folds;
    return folds
      .map((f) => ({
        from: tr.changes.mapPos(f.from, 1),
        to: tr.changes.mapPos(f.to, -1),
      }))
      .filter((f) => f.to > f.from);
  },
});

/** The server's ranges as folds: each from its first line's end. */
export function foldsOf(ranges: readonly lsp.FoldingRange[], doc: Text) {
  const folds: Fold[] = [];
  for (const r of ranges) {
    if (r.startLine < 0 || r.endLine >= doc.lines || r.endLine <= r.startLine)
      continue;
    const from = doc.line(r.startLine + 1).to;
    const to = doc.line(r.endLine + 1).to;
    if (to > from) folds.push({ from, to });
  }
  return folds;
}

/** The widest fold that starts on the line ending at `lineEnd`. */
function foldAt(state: EditorState, lineEnd: number): Fold | null {
  let best: Fold | null = null;
  for (const f of state.field(foldField, false) ?? [])
    if (f.from === lineEnd && (!best || f.to > best.to)) best = f;
  return best;
}

/** The gutter and keys, once the file has something to fold. */
const gutter = new Compartment();

const asker = ViewPlugin.fromClass(
  class {
    timer = -1;
    /** The text last asked about. */
    asked: Text | null = null;
    shown = false;
    constructor(readonly view: EditorView) {
      this.schedule(0);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || this.asked !== update.state.doc)
        this.schedule(DELAY_MS);
    }
    schedule(delay: number) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.ask(), delay);
    }
    async ask() {
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      // Not offered yet: asked again at the next change.
      if (!plugin?.client.serverCapabilities?.foldingRangeProvider) return;
      const doc = view.state.doc;
      if (this.asked === doc) return;
      this.asked = doc;
      plugin.client.sync();
      let ranges: lsp.FoldingRange[] | null = null;
      try {
        ranges = await plugin.client.request<
          lsp.FoldingRangeParams,
          lsp.FoldingRange[] | null
        >("textDocument/foldingRange", { textDocument: { uri: plugin.uri } });
      } catch {
        ranges = null;
      }
      if (view.state.doc !== doc || LSPPlugin.get(view) !== plugin) return;
      const folds = foldsOf(ranges ?? [], doc);
      const effects: StateEffect<unknown>[] = [setFolds.of(folds)];
      if (folds.length && !this.shown) {
        this.shown = true;
        effects.push(
          gutter.reconfigure([
            codeFolding(),
            foldGutter({ markerDOM }),
            keymap.of(foldKeymap),
          ]),
        );
      }
      view.dispatch({ effects });
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

/** The gutter's marker: a small chevron, shown on hovering the gutter. */
function markerDOM(open: boolean): HTMLElement {
  const marker = document.createElement("span");
  marker.className = `cm-vienna-fold ${open ? "open" : "folded"}`;
  marker.textContent = open ? "⌄" : "›";
  return marker;
}

export function folding() {
  return [
    foldField,
    foldService.of((state, _lineStart, lineEnd) => foldAt(state, lineEnd)),
    gutter.of([]),
    asker,
    EditorView.theme({
      ".cm-foldGutter .cm-gutterElement": {
        cursor: "pointer",
        padding: "0 2px",
      },
      ".cm-vienna-fold": { color: "var(--line-number)" },
      // An open fold's marker only while the pointer is over the gutter; a
      // folded one always, to show there's more.
      ".cm-vienna-fold.open": { opacity: "0" },
      ".cm-gutters:hover .cm-vienna-fold.open": { opacity: "1" },
    }),
  ];
}
