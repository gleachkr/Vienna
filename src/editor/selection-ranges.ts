// Growing the selection by the language's own structure, from the server's
// selectionRange: a name, then the call it's in, the line's markup, the
// block, the section, the file. Shift-Alt-→ (Ctrl-Shift-⌘-→ on a Mac) or
// Mod-I grows it, Shift-Alt-← (Ctrl-Shift-⌘-←) shrinks it back, as VS Code
// has them. The chain comes once, for where the caret was; it's walked up
// and down until the selection changes otherwise. Where no server answers
// (a proof file: Aufbau doesn't), the keys do what CodeMirror's do, by the
// editor's own syntax tree.

import {
  selectParentSyntax,
  selectSyntaxLeft,
  selectSyntaxRight,
} from "@codemirror/commands";
import { LSPPlugin } from "@codemirror/lsp-client";
import {
  EditorSelection,
  type EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { type Command, type EditorView, keymap } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";

/** The ranges around where the caret was, inmost first, and the one on. */
interface Chain {
  ranges: Array<{ from: number; to: number }>;
  /** Its index in `ranges`; -1 for the caret it started from. */
  at: number;
  caret: number;
}

const setChain = StateEffect.define<Chain | null>();

const chainField = StateField.define<Chain | null>({
  create: () => null,
  update(chain, tr) {
    for (const effect of tr.effects)
      if (effect.is(setChain)) return effect.value;
    // Edited, or the selection moved otherwise: walked no more.
    if (tr.docChanged || tr.selection) return null;
    return chain;
  },
});

function offered(view: EditorView): LSPPlugin | null {
  const plugin = LSPPlugin.get(view);
  return plugin?.client.serverCapabilities?.selectionRangeProvider
    ? plugin
    : null;
}

function select(view: EditorView, chain: Chain): void {
  const range = chain.ranges[chain.at];
  view.dispatch({
    selection: range
      ? EditorSelection.single(range.from, range.to)
      : EditorSelection.cursor(chain.caret),
    effects: setChain.of(chain),
    scrollIntoView: true,
    userEvent: "select",
  });
}

/**
 * The selection grown to the next range that holds it; `otherwise`, the
 * command to run where the server has none.
 */
function grow(otherwise: Command): Command {
  return (view) => {
    const plugin = offered(view);
    if (!plugin) return otherwise(view);
    const chain = view.state.field(chainField, false);
    if (chain && chain.at + 1 < chain.ranges.length) {
      select(view, { ...chain, at: chain.at + 1 });
      return true;
    }
    if (chain) return true;
    void ask(view, plugin, otherwise);
    return true;
  };
}

export const growSelection = grow(selectSyntaxRight);

/** The selection shrunk back to the range it was grown from. */
export const shrinkSelection: Command = (view) => {
  const chain = view.state.field(chainField, false);
  if (!chain) return selectSyntaxLeft(view);
  if (chain.at < 0) return true;
  select(view, { ...chain, at: chain.at - 1 });
  return true;
};

async function ask(
  view: EditorView,
  plugin: LSPPlugin,
  otherwise: Command,
): Promise<void> {
  const state = view.state;
  const { from, to, head } = state.selection.main;
  plugin.client.sync();
  let answer: lsp.SelectionRange[] | null = null;
  try {
    answer = await plugin.client.request<
      lsp.SelectionRangeParams,
      lsp.SelectionRange[] | null
    >("textDocument/selectionRange", {
      textDocument: { uri: plugin.uri },
      positions: [plugin.toPosition(head, state.doc)],
    });
  } catch {
    answer = null;
  }
  if (view.state !== state || LSPPlugin.get(view) !== plugin) return;
  const ranges = chainOf(answer?.[0], state, plugin).filter(
    // Those that hold the selection and more.
    (r) => r.from <= from && r.to >= to && r.to - r.from > to - from,
  );
  if (!ranges.length) {
    if (!answer?.length) otherwise(view);
    return;
  }
  select(view, { ranges, at: 0, caret: head });
}

/** A selection range and its parents, as offsets, inmost first. */
export function chainOf(
  range: lsp.SelectionRange | undefined,
  state: EditorState,
  plugin: Pick<LSPPlugin, "fromPosition">,
): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (let r = range; r; r = r.parent) {
    const from = plugin.fromPosition(r.range.start, state.doc);
    const to = plugin.fromPosition(r.range.end, state.doc);
    const last = out[out.length - 1];
    // The same range twice (a node and its only child): once.
    if (last && last.from === from && last.to === to) continue;
    out.push({ from, to });
  }
  return out;
}

export function selectionRanges() {
  return [
    chainField,
    keymap.of([
      {
        key: "Shift-Alt-ArrowRight",
        mac: "Ctrl-Shift-Mod-ArrowRight",
        run: growSelection,
        preventDefault: true,
      },
      {
        key: "Shift-Alt-ArrowLeft",
        mac: "Ctrl-Shift-Mod-ArrowLeft",
        run: shrinkSelection,
        preventDefault: true,
      },
      { key: "Mod-i", run: grow(selectParentSyntax), preventDefault: true },
    ]),
  ];
}
