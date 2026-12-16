// Named unknowns (`?b`): a hole with a name, shared by every line of one
// theorem's proof that mentions it. With the caret on one, Ctrl-D (or
// Ctrl-Shift-L) puts a cursor on each occurrence in the same proof, and only
// there, since another proof's `?b` is a different unknown; typing then
// fills them all at once. Elsewhere the keys keep CodeMirror's meaning.
//
// Where a named unknown occurs: at first by the text, a `?` followed by a
// name, not after a letter (which would make it `auto?` and the like),
// within the proof block; then as the language server says (its document
// highlights), when it answers in time and differs.

import { LSPPlugin } from "@codemirror/lsp-client";
import { EditorSelection, type EditorState, Prec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { offsetOf } from "../lsp/diagnostics";

/** How long to wait for the server before going by the text. */
const SERVER_WAIT_MS = 300;

const UNKNOWN = /(?<![\p{L}\p{N}_'])\?[\p{L}\p{N}_']+/gu;
/** The same pattern, for callers scanning a line. */
export const UNKNOWN_IN_LINE = UNKNOWN;
/** A proof block's header: its name, then a line of dashes. */
const DASHES = /^[ \t]*-{3,}[ \t]*$/;
const HEADER = /^[A-Za-z_][\w.'-]*[ \t]*(?:--.*)?$/;

export interface Unknown {
  name: string;
  from: number;
  to: number;
}

/** The named unknown at (or touching) a position, if there is one. */
export function unknownAt(state: EditorState, pos: number): Unknown | null {
  const line = state.doc.lineAt(pos);
  for (const match of line.text.matchAll(UNKNOWN)) {
    const from = line.from + (match.index ?? 0);
    const to = from + match[0].length;
    if (from <= pos && pos <= to) return { name: match[0], from, to };
  }
  return null;
}

/** The proof block holding a position: from its header to the next. */
export function blockAt(
  state: EditorState,
  pos: number,
): { from: number; to: number } {
  const doc = state.doc;
  const isHeader = (n: number) =>
    n < doc.lines &&
    HEADER.test(doc.line(n).text) &&
    DASHES.test(doc.line(n + 1).text);
  let start = doc.lineAt(pos).number;
  while (start > 1 && !isHeader(start)) start--;
  let end = doc.lineAt(pos).number + 1;
  while (end <= doc.lines && !isHeader(end)) end++;
  return {
    from: doc.line(start).from,
    to: end > doc.lines ? doc.length : doc.line(end).from,
  };
}

/** Every occurrence of an unknown in the proof block around `pos`. */
export function occurrencesIn(
  state: EditorState,
  name: string,
  pos: number,
): Array<{ from: number; to: number }> {
  const block = blockAt(state, pos);
  const text = state.sliceDoc(block.from, block.to);
  const found: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(UNKNOWN)) {
    if (match[0] !== name) continue;
    const from = block.from + (match.index ?? 0);
    found.push({ from, to: from + name.length });
  }
  return found;
}

/**
 * The occurrences the server reports for the unknown at `unknown`, or null
 * if it has none to give in time, or the text changed meanwhile.
 */
async function serverOccurrences(
  view: EditorView,
  unknown: Unknown,
): Promise<Array<{ from: number; to: number }> | null> {
  const plugin = LSPPlugin.get(view);
  if (!plugin?.client.connected) return null;
  const doc = view.state.doc;
  plugin.client.sync();
  const request = plugin.client
    .request<lsp.TextDocumentPositionParams, lsp.DocumentHighlight[] | null>(
      "textDocument/documentHighlight",
      {
        textDocument: { uri: plugin.uri },
        position: plugin.toPosition(unknown.from + 1),
      },
    )
    .catch(() => null);
  const timeout = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), SERVER_WAIT_MS),
  );
  const result = await Promise.race([request, timeout]);
  if (!result?.length || view.state.doc !== doc) return null;
  const ranges = result
    .map((h) => ({
      from: offsetOf(doc, h.range.start),
      to: offsetOf(doc, h.range.end),
    }))
    .sort((a, b) => a.from - b.from);
  // Only an answer about this unknown: one of its ranges is the one here.
  return ranges.some((r) => r.from === unknown.from && r.to === unknown.to)
    ? ranges
    : null;
}

/**
 * Select every occurrence of this unknown in its proof, the one at `pos`
 * as the main selection. Returns false if there's no unknown there.
 *
 * The cursors go on at once, by the text, so typing straight away fills
 * them all; when the server's answer comes and differs, it replaces them,
 * unless something has happened meanwhile.
 */
export function selectUnknown(view: EditorView, pos: number): boolean {
  const unknown = unknownAt(view.state, pos);
  if (!unknown) return false;
  select(view, occurrencesIn(view.state, unknown.name, pos), unknown);
  const state = view.state;
  void serverOccurrences(view, unknown).then((found) => {
    if (!found || view.state !== state) return;
    const same =
      found.length === state.selection.ranges.length &&
      found.every((r) =>
        state.selection.ranges.some(
          (s) => s.from === r.from && s.to === r.to,
        ),
      );
    if (!same) select(view, found, unknown);
  });
  return true;
}

function select(
  view: EditorView,
  ranges: Array<{ from: number; to: number }>,
  unknown: Unknown,
): void {
  const main = ranges.findIndex((r) => r.from === unknown.from);
  view.dispatch({
    selection: EditorSelection.create(
      ranges.map((r) => EditorSelection.range(r.from, r.to)),
      Math.max(0, main),
    ),
    scrollIntoView: true,
    userEvent: "select",
  });
}

/**
 * Ctrl-D and Ctrl-Shift-L on a named unknown select it throughout its
 * proof. Ahead of the search keymap's meanings, which apply otherwise.
 */
export const unknownKeymap = Prec.high(
  keymap.of(
    ["Mod-d", "Mod-Shift-l"].map((key) => ({
      key,
      preventDefault: true,
      run: (view: EditorView) => {
        const { main } = view.state.selection;
        const unknown = unknownAt(view.state, main.head);
        // Only from a caret, or a selection of just that unknown: once
        // several are selected, the keys go back to their usual meaning.
        if (
          !unknown ||
          view.state.selection.ranges.length > 1 ||
          (!main.empty &&
            (main.from !== unknown.from || main.to !== unknown.to))
        )
          return false;
        return selectUnknown(view, main.head);
      },
    })),
  ),
);
