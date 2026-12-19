// Fitch text to an .auf block's proof lines, as Aufbau-Server's
// `fitchToAuf` writes them: step k is `lk: $ Γ ⊢ φ $ by rule [refs]`,
// Γ every assumption of every scope still open at the line (its ambient
// context, the theory's slack contexts absorbing what the cited lines
// lack), `_` for none; a cited line `n` is `ln`, a range `a-b` its last
// line, `lb`. Formulas are read in the theory's student notation and
// written as the engine spells them; one that won't read is written as
// typed, for Aufbau to say what's wrong with it. Rules are written by the
// engine's name for them.

import { type FitchText, lowerRefs, type RuleShape } from "./fitch-text";

export interface Spelling {
  /** A formula as typed, as the engine spells it; null if it won't read. */
  formula(text: string): string | null;
  /** A rule as cited, by the engine's name. */
  rule(cited: string): string;
  /** How a rule, by the engine's name, is cited, if that's known. */
  shape(rule: string): RuleShape | undefined;
  /** The theory's turnstile and context join, as written in a sequent. */
  turnstile: string;
  join: string;
}

export interface Translated {
  lines: string[];
  /** Formulas that wouldn't read, by line of the Fitch text. */
  unread: Array<{ line: number; formula: string }>;
}

export function fitchToAuf(fitch: FitchText, spell: Spelling): Translated {
  const unread: Translated["unread"] = [];
  const engine = new Map<string, string>();
  const read = (text: string, line: number): string => {
    const known = engine.get(text);
    if (known !== undefined) return known;
    const spelled = spell.formula(text);
    if (spelled === null) unread.push({ line, formula: text });
    const out = spelled ?? text;
    engine.set(text, out);
    return out;
  };
  const lines = fitch.lines.map((line) => {
    const seen = new Set<string>();
    const context: string[] = [];
    for (const scope of line.path)
      for (const formula of fitch.assumptions.get(scope) ?? []) {
        const spelled = read(formula, line.line);
        if (!seen.has(spelled)) {
          seen.add(spelled);
          context.push(spelled);
        }
      }
    const formula = read(line.formula, line.line);
    const sequent = `${context.length ? context.join(` ${spell.join} `) : "_"} ${spell.turnstile} ${formula}`;
    // No rule yet: an open goal.
    if (!line.rule) return `l${line.step}: $ ${sequent} $ by ?`;
    const rule = spell.rule(line.rule);
    const refs = lowerRefs(line, spell.shape(rule))
      .map((step) => `l${step}`)
      .join(", ");
    return `l${line.step}: $ ${sequent} $ by ${rule} [${refs}]`;
  });
  return { lines, unread };
}
