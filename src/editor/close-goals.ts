// "Close what's in reach": every open goal (`?`) in the proof at the caret
// that one rule closes from what the proof already has, closed at once, as
// mmj2's Unify or metamath's `improve all` would. The server finds them as
// it would an `exact?` there: it's shown the proof with each `?` read as
// `exact?` (ViennaWorkspace.probe), a text the editor never shows, and asked
// at each. What it finds goes in as one edit, one undo step.
//
// A line whose statement has a named unknown is left alone: closing it
// would choose what the unknown is (`?b = ?b` by `trans [#1, l1]` makes it
// 0), which is for the person, or the lines that use it, to say.

import { LSPPlugin } from "@codemirror/lsp-client";
import { ChangeSet, type EditorState, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n } from "../i18n";
import { offsetOf } from "../lsp/diagnostics";
import type { ViennaWorkspace } from "../lsp/workspace";
import { blockAt, UNKNOWN_IN_LINE } from "./unknowns";

/** A proof line: label, statement, then its justification after `by`. */
const PROOF_LINE = /^(\s*[^\s:]+:\s*)(\$[^$]*\$)(\s+by\s+)(.*)$/u;
/** An open goal: a `?` on its own, not `auto?` and not a named unknown. */
const OPEN_GOAL = /(?<![\p{L}\p{N}_'?])\?(?![\p{L}\p{N}_'?])/gu;
/** What a finished justification has none of. */
/** A named unknown (UNKNOWN_IN_LINE, which is global, as a plain test). */
const NAMED = new RegExp(UNKNOWN_IN_LINE.source, "u");
const UNFINISHED = /(?<![\p{L}\p{N}_'?])\?(?![\p{L}\p{N}_'?])|\w\?|\bsorry!/u;

/**
 * Where each open goal's `?` is, in the proof block around `pos`, and
 * whether it's one to look for (not on a line with a named unknown).
 */
export function openGoalsAt(
  state: EditorState,
  pos: number,
): Array<{ at: number; look: boolean }> {
  const block = blockAt(state, pos);
  const goals: Array<{ at: number; look: boolean }> = [];
  for (let pos = block.from; pos < block.to; ) {
    const line = state.doc.lineAt(pos);
    pos = line.to + 1;
    const match = PROOF_LINE.exec(line.text);
    if (!match) continue;
    const [, lead = "", statement = "", by = "", rest = ""] = match;
    const look = !NAMED.test(statement);
    const start = line.from + lead.length + statement.length + by.length;
    const justification = rest.replace(/\s*--.*$/, "");
    for (const goal of justification.matchAll(OPEN_GOAL))
      goals.push({ at: start + (goal.index ?? 0), look });
  }
  return goals;
}

function positionIn(doc: Text, pos: number): lsp.Position {
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

/**
 * Close what's in reach in the proof at the caret. Resolves to what to
 * tell the person: how many goals closed, of how many.
 */
export async function closeInReach(view: EditorView): Promise<string> {
  const plugin = LSPPlugin.get(view);
  const workspace = plugin?.client.workspace as ViennaWorkspace | undefined;
  const file = plugin && workspace?.getFile(plugin.uri);
  if (!plugin || !workspace || !file?.opened)
    return i18n.t("Not checked yet.");
  if (workspace.isProbing) return i18n.t("Already looking.");
  workspace.client.sync();
  const before = view.state.doc;
  const open = openGoalsAt(view.state, view.state.selection.main.head);
  if (!open.length) return i18n.t("No open goals in this proof.");
  const goals = open.filter((g) => g.look).map((g) => g.at);
  if (!goals.length)
    return i18n.t("No open goals to look for: each has a named unknown.");

  // Each `?` read as `exact?`.
  const probe = ChangeSet.of(
    goals.map((at) => ({ from: at, insert: "exact" })),
    before.length,
  );
  const back = probe.invert(before);
  const found = await workspace.probe(file, probe, async (doc) => {
    const edits: Array<{ from: number; to: number; insert: string }> = [];
    for (const at of goals) {
      const there = probe.mapPos(at, 1);
      let result: unknown = null;
      try {
        result = await plugin.client.request<lsp.CodeActionParams, unknown>(
          "textDocument/codeAction",
          {
            textDocument: { uri: plugin.uri },
            range: {
              start: positionIn(doc, there),
              end: positionIn(doc, there),
            },
            context: { diagnostics: [] },
          },
        );
      } catch {
        result = null;
      }
      // Aufbau's own: a plugin's (marked by the proxy) aren't searches.
      const actions = Array.isArray(result)
        ? (
            result as Array<lsp.CodeAction & { viennaSource?: string }>
          ).filter((a) => !a.viennaSource)
        : [];
      // The first that finishes the job here: not a retry, not `sorry!`.
      for (const action of actions) {
        const mine = action.edit?.changes?.[plugin.uri];
        if (
          !mine?.length ||
          Object.keys(action.edit?.changes ?? {}).length > 1
        )
          continue;
        if (mine.some((e) => UNFINISHED.test(e.newText))) continue;
        edits.push(
          ...mine.map((e) => ({
            from: back.mapPos(offsetOf(doc, e.range.start), -1),
            to: back.mapPos(offsetOf(doc, e.range.end), 1),
            insert: e.newText,
          })),
        );
        break;
      }
    }
    return edits;
  });

  if (view.state.doc !== before)
    return i18n.t("Edited while looking; try again.");
  // Goals in one application are searched together, so a later one can
  // repeat (or overlap) an earlier one's edit: keep the first.
  found.sort((a, b) => a.from - b.from);
  const changes: typeof found = [];
  for (const edit of found)
    if (edit.from >= (changes.at(-1)?.to ?? 0)) changes.push(edit);
  const closed = goals.filter((at) =>
    changes.some((c) => c.from <= at && at < c.to),
  ).length;
  if (changes.length)
    workspace.updateFile(plugin.uri, {
      changes,
      userEvent: "input.codeaction",
    });
  const all = open.length;
  if (all === 1)
    return closed
      ? i18n.t("Closed the open goal.")
      : i18n.t("The open goal isn't in reach.");
  // Two or more: the one-goal case is above.
  if (!closed)
    return i18n.t(
      "{all, plural, other {None of the # open goals is in reach.}}",
      { all },
      { comment: "Always two or more goals." },
    );
  if (closed === all)
    return i18n.t(
      "{all, plural, other {Closed all # open goals.}}",
      { all },
      { comment: "Always two or more goals." },
    );
  return i18n.t(
    "{all, plural, other {Closed {closed} of # open goals.}}",
    { all, closed },
    { comment: "Always two or more goals; {closed} is fewer than all." },
  );
}
