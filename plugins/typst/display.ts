// A cited theorem's statement as its theory displays it: read with
// @aufbau/syntax in the theory's language (its .mm0, imports joined, as the
// Fitch plugin reads it), its binders given their sorts' letters
// (`@syntax metavariables`, 𝒜 ℬ for formulas, Γ Δ for contexts), printed
// in the book's display conventions, and set as Typst math, piece by piece:
// a variable italic, a term's name upright, notation as written. A theory
// declaring no surface syntax (no `@syntax` annotation), and anything the
// library can't read, is left to cite.ts' token by token translation.

import {
  type AssertStatement,
  type DefStatement,
  parseSpec,
  parseStatement,
  parseStatements,
  printPieces,
  type Statement,
  SurfaceLanguage,
  statementScope,
  type Term,
} from "@aufbau/syntax";
import { joinedTheory } from "../fitch/theory";

/** A statement as Typst math. */
export interface Shown {
  premises: string[];
  conclusion: string;
}

const IMPORT = /^\s*import\s+"([^"]+)"\s*;/gm;

/** Each theory's language, kept while its joined text is the same. */
const languages = new Map<
  string,
  { text: string; language: SurfaceLanguage | null }
>();
/** Each file's statements, by name, kept while its text is the same. */
const statementCache = new Map<
  string,
  { text: string; byName: Map<string, Statement> }
>();

/**
 * Each reading's languages, by theory: one `read` gives the same texts
 * while it's used (the worker makes one each time it reads the theorems),
 * and joining a theory's text again for each of its statements took time
 * growing as the square of the theory's length.
 */
const readings = new WeakMap<
  (uri: string) => string | undefined,
  Map<string, SurfaceLanguage | null>
>();

function languageOf(
  uri: string,
  read: (uri: string) => string | undefined,
  root: string,
): SurfaceLanguage | null {
  let known = readings.get(read);
  if (!known) {
    known = new Map();
    readings.set(read, known);
  }
  if (known.has(uri)) return known.get(uri) ?? null;
  const language = joinedLanguage(uri, read, root);
  known.set(uri, language);
  return language;
}

function joinedLanguage(
  uri: string,
  read: (uri: string) => string | undefined,
  root: string,
): SurfaceLanguage | null {
  const text = joinedTheory(uri, read, root);
  // A theory that declares no surface syntax is shown as its author wrote
  // it (cite.ts translates it), as Aufbau-Server shows such a theory's
  // engine text: its display would drop the author's parentheses.
  if (text === null || !/@syntax\b/.test(text)) return null;
  const kept = languages.get(uri);
  if (kept?.text === text) return kept.language;
  let language: SurfaceLanguage | null = null;
  try {
    language = new SurfaceLanguage(parseSpec(text).spec);
  } catch {
    // A theory the library can't take: its statements are translated.
  }
  languages.set(uri, { text, language });
  return language;
}

function statementOf(text: string, uri: string, name: string) {
  let kept = statementCache.get(uri);
  if (kept?.text !== text) {
    // Imports blanked, not cut, so spans stay the file's own.
    const { statements } = parseStatements(
      text.replace(IMPORT, (m) => m.replace(/[^\n]/g, " ")),
    );
    const byName = new Map<string, Statement>();
    for (const s of statements)
      if ((s.kind === "theorem" || s.kind === "def") && "name" in s)
        byName.set(s.name, s);
    kept = { text, byName };
    statementCache.set(uri, kept);
  }
  return kept.byName.get(name);
}

/**
 * The statement of a theorem or definition of the .mm0 at `uri`, as its
 * theory displays it; null where the library doesn't read it. `read`
 * must give the same texts for as long as it's used: a new one for texts
 * changed.
 */
export function shownStatement(
  uri: string,
  name: string,
  read: (uri: string) => string | undefined,
  root: string,
): Shown | null {
  const text = read(uri);
  if (text === undefined) return null;
  const statement = statementOf(text, uri, name);
  const language = statement && languageOf(uri, read, root);
  if (!statement || !language) return null;
  try {
    return statement.kind === "def"
      ? showDefinition(language, statement)
      : showAssertion(language, statement as AssertStatement);
  } catch {
    // Unprintable in display text, say: translated instead.
    return null;
  }
}

function showAssertion(
  language: SurfaceLanguage,
  statement: AssertStatement,
): Shown | null {
  const reading = parseStatement(language, statement);
  const terms: Term[] = [];
  for (const { result } of [...reading.hypotheses, reading.conclusion]) {
    if (!result.ok) return null;
    terms.push(result.term);
  }
  const bound = new Set(
    statement.binders.filter((b) => b.binds).map((b) => b.name),
  );
  const named = lettered(language, terms, bound);
  const shown = terms.map((term) => typstOf(language, named(term)));
  return { premises: shown.slice(0, -1), conclusion: shown.at(-1) ?? "" };
}

function showDefinition(
  language: SurfaceLanguage,
  statement: DefStatement,
): Shown | null {
  if (!statement.definiens) return null;
  const sort = statement.returnChain.at(-1)?.sort;
  const result = language.parse(statement.definiens.text, {
    mode: "engine",
    scope: statementScope(statement),
    ...(sort ? { sort } : {}),
  });
  if (!result.ok) return null;
  const params = statement.binders.filter((b) => !b.dummy);
  const bound = new Set(params.filter((b) => b.binds).map((b) => b.name));
  // The parameters first, so they take the first letters, in order.
  const named = lettered(
    language,
    [
      ...params.map((b) =>
        variable(b.name, "sort" in b.type ? b.type.sort : ""),
      ),
      result.term,
    ],
    bound,
  );
  const head = [
    wordMath(statement.name, "term"),
    ...params.map((b) =>
      nameMath(
        (
          named(variable(b.name, "sort" in b.type ? b.type.sort : "")) as {
            name: string;
          }
        ).name,
        "variable",
      ),
    ),
  ];
  return {
    premises: [],
    conclusion: `${spacedNames(head)} := ${typstOf(language, named(result.term))}`,
  };
}

const variable = (name: string, sort: string): Term =>
  ({ kind: "variable", name, sort }) as unknown as Term;

/**
 * The binders renamed to their sorts' `@syntax metavariables`, as
 * Aufbau-Server shows a rule: the letters go out in the order the terms
 * meet the binders, left to right, each from its sort's list for its kind
 * of binder (`{x: s}` bound, `(t: s)` regular), skipping one already given.
 * A binder past the list, or of a sort without one, keeps its name.
 */
function lettered(
  language: SurfaceLanguage,
  terms: readonly Term[],
  bound: ReadonlySet<string>,
): (term: Term) => Term {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const meet = (term: Term): void => {
    if (term.kind === "app") {
      term.args.forEach(meet);
      return;
    }
    if (term.kind !== "variable" || names.has(term.name)) return;
    const letters = language.spec.sorts.get(term.sort)?.metavariables;
    const letter = (
      bound.has(term.name) ? letters?.bound : letters?.regular
    )?.find((one) => !used.has(one));
    names.set(term.name, letter ?? term.name);
    used.add(letter ?? term.name);
  };
  for (const term of terms) meet(term);
  const rename = (term: Term): Term =>
    term.kind === "app"
      ? { ...term, args: term.args.map(rename) }
      : term.kind === "variable"
        ? { ...term, name: names.get(term.name) ?? term.name }
        : term;
  return rename;
}

/** The node a printed piece came from. */
function nodeAt(term: Term, path: readonly number[]): Term | undefined {
  let at: Term | undefined = term;
  for (const i of path) at = at?.kind === "app" ? at.args[i] : undefined;
  return at;
}

/** Typst math's own shorthands, kept: `->` is an arrow there too. */
const SHORTHANDS = new Set([
  "->",
  "<-",
  "<->",
  "=>",
  "<=>",
  "==>",
  "<==",
  "<==>",
  "-->",
  "<--",
  "<-->",
  "|->",
  "!=",
  "<=",
  ">=",
  ":=",
  "::=",
  "...",
  "<<",
  ">>",
]);
/** Characters Typst math reads as its own syntax, escaped alone. */
const SPECIAL = new Set([..."\\_^/&#$\"'@~`"]);

export const quoted = (text: string) =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const isWord = (text: string) => /^\p{L}[\p{L}\p{N}_']*$/u.test(text);

/** Notation, a bracket, or punctuation, as Typst math. */
export function symbolMath(text: string): string {
  if (/^\p{N}+$/u.test(text)) return text;
  if (SHORTHANDS.has(text)) return text;
  if ([...text].length === 1) return SPECIAL.has(text) ? `\\${text}` : text;
  return quoted(text);
}

/** A word: a term's name upright (an operator's spacing when long). */
export function wordMath(text: string, as: "term" | "variable"): string {
  if (as === "term")
    return [...text].length === 1
      ? `upright(${quoted(text)})`
      : `op(${quoted(text)})`;
  return nameMath(text, "variable");
}

/**
 * A name: a variable's (or a one-letter constant's, as a book sets its
 * predicate letters) italic, `a1` as a₁; a longer constant's upright.
 */
export function nameMath(text: string, as: "term" | "variable"): string {
  if ([...text].length === 1) return isWord(text) ? text : symbolMath(text);
  if (as === "term") return wordMath(text, "term");
  const indexed = /^(\p{L})(\p{N}+)$/u.exec(text);
  if (indexed) return `${indexed[1]}_${indexed[2]}`;
  return isWord(text) ? `italic(${quoted(text)})` : quoted(text);
}

/** Names in a row, with the space Typst leaves out between letters. */
const spacedNames = (names: readonly string[]) => names.join(" thin ");

/** A term as Typst math, by its display pieces. */
function typstOf(language: SurfaceLanguage, term: Term): string {
  const pieces = [...printPieces(language, term)];
  // An empty context before the turnstile (`_ ⊢ …`, as the Carnap
  // theories write it) is left out.
  if (pieces[0]?.text === "_" && pieces[0].kind === "token")
    pieces.splice(0, pieces[1]?.kind === "space" ? 2 : 1);
  const out: string[] = [];
  const isName = (i: number) => {
    const p = pieces[i];
    return p !== undefined && (p.kind === "name" || isWord(p.text));
  };
  pieces.forEach((piece, i) => {
    switch (piece.kind) {
      case "space":
        // Typst spaces notation itself; between two names it sets none.
        if (isName(i - 1) && isName(i + 1)) out.push("thin");
        return;
      case "name": {
        const node = nodeAt(term, piece.path);
        out.push(
          nameMath(
            piece.text,
            node?.kind === "variable" ? "variable" : "term",
          ),
        );
        return;
      }
      default:
        out.push(
          isWord(piece.text) && [...piece.text].length > 1
            ? wordMath(piece.text, "term")
            : symbolMath(piece.text),
        );
    }
  });
  return out.join(" ");
}
