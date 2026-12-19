// What Aufbau says about a proof file, as marks on its proof lines: the
// diagnostics Vienna passes on (`vienna/diagnostics`), each tied to the
// proof line it falls on, by block and label, or to the block itself
// (its header, a line between). Tied by label, the marks outlast edits to
// the text until the next report replaces them.

import type * as lsp from "vscode-languageserver-protocol";
import { aufBlocks } from "./auf";

export interface Mark {
  status: "error" | "goal" | "warning";
  message: string;
}

export interface BlockMarks {
  /** On the block, not on one of its lines. */
  block?: Mark;
  /** By label. */
  lines: Record<string, Mark>;
}

const RANK = { warning: 1, goal: 2, error: 3 } as const;

export function markOf(diagnostic: lsp.Diagnostic): Mark | null {
  if (diagnostic.code === "search-status") return null;
  const message =
    typeof diagnostic.message === "string"
      ? diagnostic.message
      : String(diagnostic.message);
  if (diagnostic.code === "OpenGoal") return { status: "goal", message };
  const severity = diagnostic.severity ?? 1;
  if (severity === 1) return { status: "error", message };
  if (severity === 2) return { status: "warning", message };
  return null;
}

/** Two marks in one place: the graver status, both messages. */
function merge(a: Mark | undefined, b: Mark): Mark {
  if (!a) return b;
  return {
    status: RANK[b.status] > RANK[a.status] ? b.status : a.status,
    message: `${a.message}\n${b.message}`,
  };
}

/** The marks for each block of `text`, by the block's name. */
export function marksOf(
  text: string,
  diagnostics: readonly lsp.Diagnostic[],
): Record<string, BlockMarks> {
  const blocks = aufBlocks(text);
  const out: Record<string, BlockMarks> = {};
  for (const diagnostic of diagnostics) {
    const mark = markOf(diagnostic);
    if (!mark) continue;
    const at = diagnostic.range.start.line;
    const index = blocks.findIndex((b, i) => {
      const next = blocks[i + 1];
      return b.header <= at && (!next || at < next.header);
    });
    const block = blocks[index];
    if (!block) continue;
    const marks = out[block.name] ?? { lines: {} };
    out[block.name] = marks;
    const line = block.lines.find((l) => l.first <= at && at <= l.last);
    if (line) marks.lines[line.label] = merge(marks.lines[line.label], mark);
    else marks.block = merge(marks.block, mark);
  }
  return out;
}
