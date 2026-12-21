// A proof block as a Fitch proof: the reverse of Aufbau-Server's
// `fitchToAuf` (src/worker/exercises/aufbau-proof-fitch/translate.ts),
// which writes each line of a Fitch proof as a sequent `Γ ⊢ φ`, Γ being
// every assumption open at that line. Reading the sequents back, a line's
// context says which subproofs it is in: assumptions it has that the line
// before didn't open a subproof, and assumptions it lacks close one.
//
// The theory says how to read them, through its `@syntax role`s: the
// `turnstile` (the sequent), the `context-join` (and the empty context,
// its @acui unit), and the `assumption` rule. @aufbau/syntax parses each
// statement in the theory's own notation (engine mode, as Aufbau reads
// it) and prints formulas the way a textbook would.

import {
  type AssertStatement,
  printTerm,
  type Spec,
  type SurfaceLanguage,
  statementScope,
  type Term,
} from "@aufbau/syntax";
import type { AufBlock, AufLine } from "@aufbau/vienna-project/auf";
import type { RuleShape } from "./fitch-text";
import type { Spelling } from "./forward";
import { i18n } from "./i18n";

/** What a theory must declare for a Fitch view, by role. */
export interface FitchRoles {
  turnstile: string;
  join: string;
  /** The join's unit, the empty context; null if it has none. */
  empty: string | null;
  assumption: string;
  /** The sort a sequent is. */
  judgement: string;
}

/** The roles, or the ones missing. */
export function fitchRoles(spec: Spec): FitchRoles | { missing: string[] } {
  const byRole = (role: string) =>
    [...spec.terms.values()].find((t) => t.roles.includes(role));
  const turnstile = byRole("turnstile");
  const join = byRole("context-join");
  const assumption = [...spec.rules.values()].find((r) =>
    r.roles.includes("assumption"),
  );
  if (!turnstile || !join || !assumption) {
    const missing = [];
    if (!turnstile) missing.push("turnstile");
    if (!join) missing.push("context-join");
    if (!assumption) missing.push("assumption");
    return { missing };
  }
  return {
    turnstile: turnstile.name,
    join: join.name,
    empty: join.acui?.unit ?? null,
    assumption: assumption.name,
    judgement: turnstile.returnSort,
  };
}

export interface FitchLine {
  label: string;
  /** Its number in the Fitch proof, from 1. */
  number: number;
  /** Subproofs it is in: 0 for the main proof. */
  depth: number;
  /** It opens a subproof (the first of the subproof's assumptions). */
  opens: boolean;
  assumption: boolean;
  /** The last assumption of its subproof (or the premises): a bar below. */
  bar: boolean;
  /** The formula, as the theory displays it; the math as written if not read. */
  formula: string;
  /** The rule, by its textbook name where the theory gives one. */
  rule: string;
  /** References: line numbers, subproofs as ranges, the rest as written. */
  refs: string[];
  /** Why the line couldn't be read, if it couldn't. */
  problem?: string;
  /** Where its label starts, and the lines of the file it spans. */
  at: { line: number; character: number };
  first: number;
  last: number;
}

export interface FitchProof {
  name: string;
  lines: FitchLine[];
}

interface Read {
  context: string[];
  formula: string;
  formulaKey: string;
}

interface Scope {
  id: number;
  keys: Set<string>;
  opener: number;
  derived: boolean;
}

/** The name a rule is shown by: its textbook alias, where it has one. */
export function ruleName(spec: Spec, cited: string): string {
  const name = spec.ruleAliases.get(cited) ?? cited;
  // Cited by an alias already: as written.
  if (name !== cited) return cited;
  const rule = spec.rules.get(name);
  if (!rule) return cited;
  if (rule.roles.includes("assumption")) return cited;
  if (rule.aliases[0]) return rule.aliases[0];
  // One side of a pair whose other side carries the name (∧E's left).
  for (const other of spec.rules.values())
    if (other.fallback === name && other.aliases[0]) return other.aliases[0];
  return cited;
}

/** The theorem's binders, which the proof's math is read with. */
export function scopeOf(
  spec: Spec,
  name: string,
): ReadonlyMap<string, string> {
  const statement = spec.statements.find(
    (s): s is AssertStatement =>
      (s.kind === "theorem" || s.kind === "axiom") &&
      (s as AssertStatement).name === name,
  );
  return statement ? statementScope(statement) : new Map();
}

/** A context's members: the join flattened, the empty context dropped. */
function contextMembers(
  language: SurfaceLanguage,
  roles: FitchRoles,
  context: Term,
): Term[] {
  const members: Term[] = [];
  const flatten = (t: Term) => {
    if (t.kind === "app" && t.term === roles.join) t.args.forEach(flatten);
    else if (t.kind === "app" && t.term === roles.empty) return;
    else members.push(language.uncoerced(t));
  };
  flatten(context);
  return members;
}

const shapeCache = new WeakMap<SurfaceLanguage, Map<string, RuleShape>>();

/**
 * How each rule is cited, from its signature, as Aufbau-Server derives it
 * (exercise-kit/proof/citation-shapes.ts): a premise whose context assumes
 * a formula its conclusion's context lacks is drawn from a subproof, cited
 * as a range; premises assuming the same formula share one range; the
 * rest are lines. A rule that won't read, or whose premise assumes two
 * formulas at once, has no shape, and is cited one line a premise.
 */
export function ruleShapes(
  language: SurfaceLanguage,
  roles: FitchRoles,
): Map<string, RuleShape> {
  const cached = shapeCache.get(language);
  if (cached) return cached;
  const shapes = new Map<string, RuleShape>();
  const spec = language.spec;
  const context = spec.terms.get(roles.join)?.returnSort;
  const key = (t: Term) => printTerm(language, t, "engine");
  for (const statement of spec.statements) {
    if (statement.kind !== "axiom" && statement.kind !== "theorem") continue;
    const rule = statement as AssertStatement;
    const premises = rule.hypotheses.filter(
      (h): h is Extract<typeof h, { text: string }> => "text" in h,
    );
    if (!premises.length) continue;
    const scope = statementScope(rule);
    const sequent = (text: string) => {
      const result = language.parse(text, {
        mode: "engine",
        scope,
        sort: roles.judgement,
      });
      if (!result.ok) return null;
      const term = result.term;
      if (term.kind !== "app" || term.term !== roles.turnstile) return null;
      return term.args[0]
        ? contextMembers(language, roles, term.args[0])
        : null;
    };
    const conclusion = sequent(rule.conclusion.text);
    if (!conclusion) continue;
    const carried = new Set(conclusion.map(key));
    const fresh: Array<string | null> = [];
    let readable = true;
    for (const premise of premises) {
      const members = sequent(premise.text);
      const assumed = members?.filter(
        (m) => m.sort !== context && !carried.has(key(m)),
      );
      if (!assumed || assumed.length > 1) {
        readable = false;
        break;
      }
      fresh.push(assumed[0] ? key(assumed[0]) : null);
    }
    if (!readable) continue;
    const slots: RuleShape["slots"] = [];
    const placed = new Set<string>();
    fresh.forEach((assumed, i) => {
      if (assumed === null) slots.push({ kind: "line", premises: [i] });
      else if (!placed.has(assumed)) {
        placed.add(assumed);
        slots.push({
          kind: "range",
          premises: fresh.flatMap((a, j) => (a === assumed ? [j] : [])),
        });
      }
    });
    shapes.set(rule.name, { premises: fresh.length, slots });
  }
  shapeCache.set(language, shapes);
  return shapes;
}

/** Read one line's sequent: its context's members and its formula. */
function readSequent(
  language: SurfaceLanguage,
  roles: FitchRoles,
  line: AufLine,
  scope: ReadonlyMap<string, string>,
): Read | string {
  const result = language.parse(line.math, {
    mode: "engine",
    scope,
    holes: true,
    sort: roles.judgement,
  });
  if (!result.ok)
    return (
      result.diagnostics[0]?.message ??
      i18n.t(
        "The statement can't be read.",
        {},
        {
          comment: "A proof line's statement, its math.",
        },
      )
    );
  const term = result.term;
  const notSequent = () =>
    i18n.t(
      "The statement isn't a sequent.",
      {},
      {
        comment: "A proof line's statement, its math: not of the form Γ ⊢ φ.",
      },
    );
  if (term.kind !== "app" || term.term !== roles.turnstile)
    return notSequent();
  const [context, formula] = term.args;
  if (!context || !formula) return notSequent();
  const members = contextMembers(language, roles, context);
  const key = (t: Term) => printTerm(language, t, "engine");
  return {
    context: members.map(key),
    formula: printTerm(language, formula, "display"),
    formulaKey: key(formula),
  };
}

/** A block of the proof file, as a Fitch proof. */
export function fitchProof(
  language: SurfaceLanguage,
  roles: FitchRoles,
  block: AufBlock,
): FitchProof {
  const spec = language.spec;
  const scope = scopeOf(spec, block.name);
  const reads = block.lines.map((line) =>
    readSequent(language, roles, line, scope),
  );
  const isAssumption = (line: AufLine) =>
    (spec.ruleAliases.get(line.rule) ?? line.rule) === roles.assumption;

  // The main proof's context: the premises, as the last line states them.
  const lastRead = [...reads].reverse().find((r) => typeof r !== "string");
  const base: Scope = {
    id: 0,
    keys: new Set(typeof lastRead === "object" ? lastRead.context : []),
    opener: 0,
    derived: false,
  };
  let stack: Scope[] = [base];
  let nextId = 1;
  const paths: Scope[][] = [];
  const lines: FitchLine[] = block.lines.map((line, i) => {
    const read = reads[i] as Read | string;
    const assumption = isAssumption(line);
    let opens = false;
    if (typeof read !== "string") {
      const context = new Set(read.context);
      const contains = (s: Scope) => [...s.keys].every((k) => context.has(k));
      while (stack.length > 1 && !contains(stack[stack.length - 1] as Scope))
        stack = stack.slice(0, -1);
      // Assuming again after deriving starts a sibling, even of the same
      // assumption (∨E's two cases may assume alike).
      const top = stack[stack.length - 1] as Scope;
      if (
        assumption &&
        stack.length > 1 &&
        top.derived &&
        top.keys.has(read.formulaKey)
      )
        stack = stack.slice(0, -1);
      const open = new Set(stack.flatMap((s) => [...s.keys]));
      const extra = read.context.filter((k) => !open.has(k));
      if (extra.length) {
        stack = [
          ...stack,
          { id: nextId++, keys: new Set(extra), opener: i, derived: false },
        ];
        opens = true;
      }
    }
    if (!assumption) (stack[stack.length - 1] as Scope).derived = true;
    paths.push(stack);
    return {
      label: line.label,
      number: i + 1,
      depth: stack.length - 1,
      opens,
      assumption,
      bar: false,
      formula: typeof read === "string" ? line.math.trim() : read.formula,
      rule: line.rule ? ruleName(spec, line.rule) : "",
      refs: [],
      ...(typeof read === "string" ? { problem: read } : {}),
      at: { line: line.first, character: line.column },
      first: line.first,
      last: line.last,
    };
  });

  // A bar under each run of assumptions that starts a (sub)proof.
  lines.forEach((line, i) => {
    const next = lines[i + 1];
    line.bar =
      line.assumption &&
      (!next?.assumption || next.opens || next.depth !== line.depth);
  });

  // References: a line on the citing line's path by its number; one inside
  // a subproof closed by then, as the subproof's range.
  const byLabel = new Map(block.lines.map((line, i) => [line.label, i]));
  lines.forEach((line, i) => {
    const path = new Set((paths[i] ?? []).map((s) => s.id));
    line.refs = (block.lines[i]?.refs ?? []).map((ref) => {
      const j = byLabel.get(ref);
      if (j === undefined || j >= i) return ref;
      const closed = (paths[j] ?? []).find((s) => !path.has(s.id));
      if (!closed) return String(j + 1);
      return `${closed.opener + 1}–${j + 1}`;
    });
  });
  return { name: block.name, lines };
}

/** A term's canonical token: its last simple notation's. */
function tokenOf(spec: Spec, term: string, fallback: string): string {
  let token = fallback;
  for (const notation of spec.notations)
    if (notation.form === "simple" && notation.term === term)
      token = notation.token;
  return token;
}

/** Whether a rule, as cited, is the theory's assumption rule. */
export function isAssumptionRule(
  spec: Spec,
  roles: FitchRoles,
  cited: string,
): boolean {
  return (spec.ruleAliases.get(cited) ?? cited) === roles.assumption;
}

/**
 * A formula as typed, read in the theory's student notation, or failing
 * that as the engine reads it (a theorem's schematic `ph`, which student
 * notation may not spell), in the binders of the theorem `name`.
 */
function readFormula(
  language: SurfaceLanguage,
  name: string,
  text: string,
): Term | null {
  const spec = language.spec;
  const scope = scopeOf(spec, name);
  const sentence = [...spec.sorts.values()].find((s) =>
    s.roles.includes("sentence"),
  )?.name;
  for (const mode of ["surface", "engine"] as const) {
    const result = language.parse(text, {
      mode,
      scope,
      ...(sentence ? { sort: sentence } : {}),
    });
    if (result.ok) return result.term;
  }
  return null;
}

/** A formula as typed, as the theory displays it; null if it won't read. */
export function tidyFormula(
  language: SurfaceLanguage,
  name: string,
  text: string,
): string | null {
  const term = readFormula(language, name, text);
  return term ? printTerm(language, term, "display") : null;
}

/** The theorem `name`'s statement, as the theory displays it. */
export function statementOf(
  language: SurfaceLanguage,
  roles: FitchRoles,
  name: string,
): string | null {
  const statement = language.spec.statements.find(
    (s): s is AssertStatement =>
      s.kind === "theorem" && (s as AssertStatement).name === name,
  );
  if (!statement) return null;
  const result = language.parse(statement.conclusion.text, {
    mode: "engine",
    scope: statementScope(statement),
    sort: roles.judgement,
  });
  return result.ok ? printTerm(language, result.term, "display") : null;
}

/**
 * How Fitch text is written as the engine reads it, for the proof of
 * `name`: formulas read as `readFormula` reads them, printed as engine
 * text.
 */
export function spellingFor(
  language: SurfaceLanguage,
  roles: FitchRoles,
  name: string,
): Spelling {
  const spec = language.spec;
  return {
    formula(text) {
      const term = readFormula(language, name, text);
      return term ? printTerm(language, term, "engine") : null;
    },
    rule: (cited) => spec.ruleAliases.get(cited) ?? cited,
    shape: (rule) => ruleShapes(language, roles).get(rule),
    turnstile: tokenOf(spec, roles.turnstile, "⊢"),
    join: tokenOf(spec, roles.join, ","),
  };
}
