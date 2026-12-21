// A Fitch proof as Carnap's users type it, one step to a line:
//
//   formula :rule refs
//
// the justification after the line's last colon, its rule first and the
// lines it cites after, as numbers (`3`) or a subproof's range (`2-5`),
// separated by spaces or commas; indentation opens and closes subproofs.
// This is how Aufbau-Server's Fitch editor reads it (`walkFitch`,
// src/worker/exercises/aufbau-proof-fitch/translate.ts), which is the
// model: a deeper line opens a subproof, a shallower one closes back to
// its level, and an assumption after a derived line in a subproof starts a
// sibling, as ∨E's cases do. Blank lines don't count.
//
// Pure: the worker translates with it, the panel draws its bars with it.

export interface FitchRef {
  /** The step cited: a line, or a range's last line. */
  step: number;
  /** A range's first step; null for a plain line. */
  from: number | null;
}

export interface FitchTextLine {
  /** Its step number, from 1. */
  step: number;
  /** The line of the text it is, from 0. */
  line: number;
  /** Where its text starts: its indentation, in characters. */
  indent: number;
  formula: string;
  /** The rule as written, "" if none. */
  rule: string;
  refs: FitchRef[];
  assumption: boolean;
  /** Its scopes, outermost (the main proof, 0) first. */
  path: number[];
  /** Indentation columns of the subproofs it is in, outermost first. */
  columns: number[];
  /** The first of `columns` this line opens (or columns.length: none). */
  openFrom: number;
}

export interface FitchTextProblem {
  line: number;
  message: string;
}

export interface FitchText {
  lines: FitchTextLine[];
  /** Each scope's assumptions, as written. */
  assumptions: Map<number, string[]>;
  problems: FitchTextProblem[];
}

import { i18n } from "./i18n";

const REFERENCE = /^(\d+)(?:-(\d+))?$/;

const leading = (text: string) => text.length - text.trimStart().length;

/**
 * Read Fitch text. `isAssumption` says whether a rule, as written, is the
 * theory's assumption rule (by any of its names).
 */
export function readFitchText(
  text: string,
  isAssumption: (rule: string) => boolean,
): FitchText {
  const raw = text.split("\n");
  const problems: FitchTextProblem[] = [];
  const lines: FitchTextLine[] = [];
  const assumptions = new Map<number, string[]>([[0, []]]);
  const nonBlank = raw
    .map((t, line) => ({ t, line }))
    .filter(({ t }) => t.trim());
  const base = Math.min(...nonBlank.map(({ t }) => leading(t)), Infinity);
  const indents: number[] = [0];
  const scopes: number[] = [0];
  const derived = new Set<number>();
  let next = 1;

  for (const [index, { t, line }] of nonBlank.entries()) {
    const step = index + 1;
    const width = leading(t) - base;
    const top = indents[indents.length - 1] ?? 0;
    const deeper = width > top;
    if (deeper) {
      indents.push(width);
      scopes.push(next);
      assumptions.set(next++, []);
    } else if (width < top) {
      while (
        indents.length > 1 &&
        (indents[indents.length - 1] ?? 0) > width
      ) {
        indents.pop();
        scopes.pop();
      }
      if ((indents[indents.length - 1] ?? 0) !== width) {
        problems.push({
          line,
          message: i18n.t(
            "This line's indentation matches no subproof it could close back to.",
          ),
        });
        // Read it as the subproof it closed back to; the main proof's
        // level stays, so the lines after aren't all out of line too.
        if (indents.length > 1) indents[indents.length - 1] = width;
      }
    }

    const content = t.trim();
    const colon = content.lastIndexOf(":");
    const formula = (colon < 0 ? content : content.slice(0, colon)).trim();
    const tokens =
      colon < 0 ? [] : (content.slice(colon + 1).match(/[^\s,]+/g) ?? []);
    if (colon < 0)
      problems.push({
        line,
        message: i18n.t(
          "No justification: write `:rule` after the formula.",
          {},
          {
            comment:
              "“:rule” is Fitch proof syntax: a colon, then the rule's name (keep it as is).",
          },
        ),
      });
    else if (!tokens.length)
      problems.push({
        line,
        message: i18n.t(
          "No rule after the colon.",
          {},
          {
            comment: "A Fitch proof line: formula :rule lines.",
          },
        ),
      });
    const rule = tokens[0] ?? "";
    const refs: FitchRef[] = [];
    for (const token of tokens.slice(1)) {
      const match = REFERENCE.exec(token);
      if (!match) {
        problems.push({
          line,
          message: i18n.t(
            '"{token}" isn\'t a line or a range of lines.',
            { token },
            {
              comment:
                "token: what a Fitch proof line cites, as written; lines are numbers (3), ranges two (2-5).",
            },
          ),
        });
        continue;
      }
      const from = Number(match[1]);
      const to = match[2] === undefined ? from : Number(match[2]);
      if (from < 1 || from > to || to >= step) {
        problems.push({
          line,
          message: i18n.t(
            "{token} isn't an earlier line.",
            { token },
            {
              comment:
                "token: a line number, or a range (2-5), a Fitch proof line cites.",
            },
          ),
        });
        continue;
      }
      refs.push({ step: to, from: match[2] === undefined ? null : from });
    }
    const assumption = !!rule && isAssumption(rule);

    // Assuming again after deriving, in a subproof, starts a sibling.
    let sibling = false;
    const own = scopes[scopes.length - 1] ?? 0;
    if (assumption && !deeper && scopes.length > 1 && derived.has(own)) {
      scopes[scopes.length - 1] = next;
      assumptions.set(next++, []);
      sibling = true;
    }
    const path = [...scopes];
    const columns = indents.slice(1).map((w) => w + base);
    lines.push({
      step,
      line,
      indent: leading(t),
      formula,
      rule,
      refs,
      assumption,
      path,
      columns,
      openFrom: deeper || sibling ? columns.length - 1 : columns.length,
    });
    const scope = path[path.length - 1] ?? 0;
    if (assumption) assumptions.get(scope)?.push(formula);
    else derived.add(scope);
  }
  return { lines, assumptions, problems };
}

/**
 * How a rule's citation names its premises, from its signature (fitch.ts,
 * `ruleShapes`): a slot for each ref, a line or a subproof's range; a range
 * may supply several premises, the subproof's last lines in order (Magnus's
 * ¬I, whose contradictory pair share one assumption).
 */
export interface RuleShape {
  premises: number;
  slots: Array<{ kind: "line" | "range"; premises: number[] }>;
}

/** Whether each of a line's refs should be a line or a range; null: unknown. */
function citedKinds(
  shape: RuleShape | undefined,
  count: number,
): Array<"line" | "range"> | null {
  if (!shape) return null;
  if (count === shape.slots.length) return shape.slots.map((s) => s.kind);
  if (count !== shape.premises) return null;
  return Array.from(
    { length: count },
    (_, premise) =>
      shape.slots.find((s) => s.premises.includes(premise))?.kind ?? "line",
  );
}

const token = (ref: FitchRef) =>
  ref.from === null ? `${ref.step}` : `${ref.from}-${ref.step}`;

/**
 * What's wrong with the citations, as pieces of a Fitch proof, whatever
 * the engine would make of them (as Aufbau-Server's `citationProblem`): a
 * plain line where the rule wants a subproof; a line, or a subproof, not
 * open to the citing line; a range that isn't a closed subproof, from its
 * assumption to a line of its own.
 */
export function citationProblems(
  fitch: FitchText,
  shapeOf: (rule: string) => RuleShape | undefined,
): FitchTextProblem[] {
  const problems: FitchTextProblem[] = [];
  // The step opening each scope: scope ids are never reused.
  const openers = new Map<number, number>();
  for (const line of fitch.lines) {
    const scope = line.path[line.path.length - 1] ?? 0;
    if (!openers.has(scope)) openers.set(scope, line.step);
  }
  const pathOf = (step: number) => fitch.lines[step - 1]?.path ?? [];
  for (const line of fitch.lines) {
    const isOpen = (path: readonly number[]) =>
      path.length <= line.path.length &&
      path.every((scope, i) => line.path[i] === scope);
    const kinds = citedKinds(shapeOf(line.rule), line.refs.length);
    line.refs.forEach((ref, i) => {
      const say = (message: string) =>
        problems.push({ line: line.line, message });
      if (ref.from === null) {
        if (kinds?.[i] === "range")
          say(
            i18n.t(
              "{rule} wants a subproof here: cite it as a range, from its assumption to its last line ({step} alone is one line).",
              { rule: line.rule, step: ref.step },
              {
                comment:
                  "rule: a rule's name (∨E); step: the line number cited.",
              },
            ),
          );
        else if (!isOpen(pathOf(ref.step)))
          say(
            i18n.t("Line {step} is inside a subproof that has closed.", {
              step: ref.step,
            }),
          );
        return;
      }
      const path = pathOf(ref.from);
      if (!isOpen(path.slice(0, -1))) {
        say(
          i18n.t(
            "{range} is inside a subproof that has closed.",
            { range: token(ref) },
            { comment: "range: lines of a Fitch proof cited, as 2-5." },
          ),
        );
        return;
      }
      const scope = path[path.length - 1] ?? 0;
      const target = pathOf(ref.step);
      const subproof =
        openers.get(scope) === ref.from &&
        target[target.length - 1] === scope &&
        !isOpen(path);
      if (!subproof)
        say(
          i18n.t(
            "{range} isn't a subproof: a range runs from a subproof's first line to its last, once it has closed.",
            { range: token(ref) },
            { comment: "range: lines of a Fitch proof cited, as 2-5." },
          ),
        );
    });
  }
  return problems;
}

/**
 * A line's refs as the steps its rule's premises come from, in order: one
 * per ref, or, where a range supplies several premises, the subproof's
 * last lines (as Aufbau-Server's `lowerReferences`).
 */
export function lowerRefs(
  line: FitchTextLine,
  shape: RuleShape | undefined,
): number[] {
  const grouped =
    shape !== undefined &&
    shape.slots.length < shape.premises &&
    line.refs.length === shape.slots.length;
  if (!grouped) return line.refs.map((ref) => ref.step);
  const byPremise: number[] = [];
  shape.slots.forEach((slot, i) => {
    const ref = line.refs[i];
    if (!ref) return;
    const count = slot.premises.length;
    slot.premises.forEach((premise, k) => {
      byPremise[premise] =
        count === 1 || ref.from === null
          ? ref.step
          : ref.step - count + 1 + k;
    });
  });
  return byPremise.filter((step) => step !== undefined);
}
