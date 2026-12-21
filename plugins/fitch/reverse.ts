// A proof block, read as a Fitch proof (fitch.ts), written as Carnap's
// Fitch text: each line indented four spaces a subproof, its formula as the
// theory displays it, then `:rule refs`, ranges as `a-b`. The text the
// panel's editor shows, and edits.
//
// Only a block a Fitch proof can say goes both ways: one whose lines all
// read, and cite only earlier lines (no `#1`, no inline application). Any
// other is shown, but not for editing here, since writing it back from the
// Fitch text would lose what the text can't say.

import type { FitchLine } from "./fitch";
import { i18n } from "./i18n";

export interface FitchSource {
  text: string;
  /** Why it can't be edited as a Fitch proof; absent if it can. */
  readOnly?: string;
}

const STEP = /^\d+(–\d+)?$/;

export function fitchSource(lines: readonly FitchLine[]): FitchSource {
  let readOnly: string | undefined;
  const text = lines
    .map((line) => {
      if (line.problem && !readOnly)
        readOnly = i18n.t(
          "Line {number} doesn't read: {problem}",
          { number: line.number, problem: line.problem },
          {
            comment:
              "A step of a Fitch proof; problem: what's wrong with it.",
          },
        );
      const odd = line.refs.find((ref) => !STEP.test(ref));
      if (odd && !readOnly)
        readOnly = i18n.t(
          "Line {number} cites {reference}, which a Fitch proof can't.",
          { number: line.number, reference: odd },
          {
            comment:
              "A step of a Fitch proof; reference: what it cites, as written in the proof (#1).",
          },
        );
      const refs = line.refs.map((ref) => ref.replace("–", "-")).join(", ");
      const justification = [line.rule, refs].filter(Boolean).join(" ");
      return `${"    ".repeat(line.depth)}${line.formula} :${justification}`;
    })
    .join("\n");
  return readOnly ? { text, readOnly } : { text };
}
