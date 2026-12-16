// Other uses of the name under the caret, from the server's
// documentHighlight: a faint wash on each, a little stronger where the name
// is declared. Asked for when the caret rests; cleared as soon as the text
// changes.

import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { offsetOf } from "../lsp/diagnostics";

const DELAY_MS = 250;

const setOccurrences = StateEffect.define<DecorationSet>();

const occurrenceField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged ? Decoration.none : value;
    for (const effect of tr.effects)
      if (effect.is(setOccurrences)) next = effect.value;
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// Every occurrence looks the same, the declaration included: marking it
// apart (an underline, once) read as a diagnostic.
const occurrence = Decoration.mark({ class: "cm-vienna-occurrence" });

const requester = ViewPlugin.fromClass(
  class {
    timer = -1;
    generation = 0;
    constructor(readonly view: EditorView) {}
    update(update: ViewUpdate) {
      if (!update.selectionSet && !update.docChanged) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.query(), DELAY_MS);
    }
    async query() {
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      if (!plugin?.client.connected) return;
      const generation = ++this.generation;
      const head = view.state.selection.main.head;
      const doc = view.state.doc;
      plugin.client.sync();
      let result: lsp.DocumentHighlight[] | null = null;
      try {
        result = await plugin.client.request<
          lsp.TextDocumentPositionParams,
          lsp.DocumentHighlight[] | null
        >("textDocument/documentHighlight", {
          textDocument: { uri: plugin.uri },
          position: plugin.toPosition(head),
        });
      } catch {
        result = null;
      }
      if (generation !== this.generation || view.state.doc !== doc) return;
      // A single highlight is just the name itself: nothing to point out.
      const ranges = (result ?? []).length > 1 ? (result ?? []) : [];
      const marks = ranges
        .map((h) => {
          const from = offsetOf(doc, h.range.start);
          const to = offsetOf(doc, h.range.end);
          return occurrence.range(from, Math.max(to, from + 1));
        })
        .sort((a, b) => a.from - b.from);
      view.dispatch({ effects: setOccurrences.of(Decoration.set(marks)) });
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

export function occurrences() {
  return [occurrenceField, requester];
}
