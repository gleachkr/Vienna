// The lines of the project's proofs, for a document citing them
// (cited.ts): how each stands. A line is marked by what
// Aufbau says of it, and by what it rests on: the lines and theorems it
// cites, all the way down.

import type * as lsp from "vscode-languageserver-protocol";
import { type AufBlock, type AufLine, aufBlocks, rulesOf } from "./auf";
import type { BlueprintNode } from "./blueprint";
import type { BlockMarks } from "./marks";

/** How a line stands; null where Aufbau hasn't said. */
export type StepStatus = "proved" | "rests" | "open" | "failing" | null;

/**
 * Aufbau's syntax errors. It reads no more of a proof after one (it goes
 * on at the next proof), so says nothing of the lines there; after any
 * other error it goes on to the next line.
 */
const SYNTAX =
  /^(Expected|Unexpected|Unterminated|NumberOutOfRange|InlineProofTooDeep)/;

/** By proof, the label of the line Aufbau stopped reading at. */
export type Halts = Map<string, string>;

export function haltsOf(
  text: string,
  diagnostics: readonly lsp.Diagnostic[],
): Halts {
  const halts: Halts = new Map();
  const errors = diagnostics.filter((d) => SYNTAX.test(String(d.code)));
  if (!errors.length) return halts;
  const blocks = aufBlocks(text);
  for (const { range } of errors) {
    const at = range.start.line;
    const block = blocks.filter((b) => b.header <= at).at(-1);
    const line = block?.lines.find((l) => at <= l.last);
    if (block && line && !halts.has(block.name))
      halts.set(block.name, line.label);
  }
  return halts;
}

/**
 * The labels a line cites, however deep: the bare names in its references
 * (one before a bracket is a rule applied there, one before `:=` a
 * binding's), math aside.
 */
function labelsIn(line: AufLine): string[] {
  return line.refs.flatMap((ref) =>
    [
      ...ref
        .replace(/\$[^$]*\$/g, "$")
        .matchAll(/([^\s()[\],$]+)(\s*(?:[([]|:=))?/g),
    ].flatMap((m) => (m[2] ? [] : [m[1] as string])),
  );
}

/**
 * How each line of a proof stands, by label. `marks`: Aufbau's, null when
 * it hasn't checked the file; `sound`: whether what a name cites, a
 * theorem or axiom, is proved all the way down (null if it's neither).
 */
export function stepStatuses(
  block: AufBlock,
  marks: BlockMarks | null,
  halt: string | undefined,
  sound: (name: string) => boolean | null,
): Map<string, StepStatus> {
  const out = new Map<string, StepStatus>();
  // A fault with the whole proof: its lines may not have been checked.
  const doubted = !marks || marks.block?.status === "error";
  let halted = false;
  for (const line of block.lines) {
    // A label given twice: Aufbau's error is on the second.
    if (out.has(line.label)) continue;
    const mark = marks?.lines[line.label]?.status;
    const rests = () =>
      rulesOf(line).some((rule) => sound(rule) === false) ||
      labelsIn(line).some(
        (label) => out.has(label) && out.get(label) !== "proved",
      );
    out.set(
      line.label,
      mark === "error"
        ? "failing"
        : mark === "goal"
          ? "open"
          : doubted || halted
            ? null
            : !line.rule
              ? "open"
              : rests()
                ? "rests"
                : "proved",
    );
    if (line.label === halt) halted = true;
  }
  return out;
}

/** Whether a node of the project is proved, all the way down. */
export const soundNode = (node: BlueprintNode) =>
  node.status === "proved" && node.complete;
