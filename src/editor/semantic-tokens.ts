// A file's semantic tokens, from the plugin that sees it (plugins/host.ts),
// drawn as marks. Asked for when the file is shown, a moment after each
// change, and when a plugin says they've changed (`refreshTokens`). Until
// new ones come, the old marks move with the text, so colours stay put as
// you type; tokens about a text that has changed since are dropped (the
// next ask follows).

import {
  type Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { TokenSpan, Tokens } from "../lsp/semantic-tokens";

/** Tokens for this file now, or null if no plugin gives them. */
export type TokenSource = () => Promise<Tokens | null>;

/** Ask for the file's tokens again: a plugin started, or said to. */
export const refreshTokens = StateEffect.define<null>();

const setTokens = StateEffect.define<Tokens>();

/** After a change, before asking: typing runs on unasked. */
const DELAY = 60;

const marks = new Map<string, Decoration>();
const markFor = (classes: string) => {
  let mark = marks.get(classes);
  if (!mark) {
    mark = Decoration.mark({ class: classes });
    marks.set(classes, mark);
  }
  return mark;
};

function decorations(spans: readonly TokenSpan[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const span of spans)
    builder.add(span.from, span.to, markFor(span.classes));
  return builder.finish();
}

const tokenField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let out = marks.map(tr.changes);
    for (const effect of tr.effects)
      if (effect.is(setTokens) && effect.value.doc === tr.state.doc)
        out = decorations(effect.value.spans);
    return out;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function semanticTokens(source: TokenSource): Extension {
  const asker = ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | undefined;
      private asking = false;
      private again = false;
      private gone = false;

      constructor(readonly view: EditorView) {
        this.schedule(0);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(refreshTokens)),
          )
        )
          this.schedule(DELAY);
      }

      schedule(delay: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.ask(), delay);
      }

      async ask() {
        if (this.asking) {
          this.again = true;
          return;
        }
        this.asking = true;
        try {
          const tokens = await source();
          if (tokens && !this.gone && tokens.doc === this.view.state.doc)
            this.view.dispatch({ effects: setTokens.of(tokens) });
        } catch {
          // A plugin that failed to answer: the marks stay as they were.
        } finally {
          this.asking = false;
          if (this.again && !this.gone) {
            this.again = false;
            this.schedule(0);
          }
        }
      }

      destroy() {
        this.gone = true;
        clearTimeout(this.timer);
      }
    },
  );
  return [tokenField, asker];
}
