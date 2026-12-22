// A theorem's statement, or a line of its proof, as its theory displays it,
// for a document citing it (cited.ts): read with @aufbau/syntax in the
// theory's language (its .mm0, imports joined), its binders given their
// sorts' letters (`@syntax metavariables`, 𝒜 ℬ for formulas, Γ Δ for
// contexts), printed in the book's display conventions, and set as math in
// the document's markup (Typst's, LaTeX's: a MathStyle), piece by piece: a
// variable italic, a term's name upright, notation as written. A theory
// declaring no surface syntax (no `@syntax` annotation), and anything the
// library can't read, is translated token by token instead (`translated`).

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
import type { Notation } from "./blueprint";
import { joinedTheory } from "./theory";

/** How a markup writes math: each gives a piece, joined by spaces. */
export interface MathStyle {
  /** A term's name: upright, with an operator's spacing when long. */
  word(text: string): string;
  /**
   * A variable's name: italic, `a1` as a₁. A term's: one letter italic, as
   * a book sets its predicate letters, a longer one upright.
   */
  name(text: string, as: "term" | "variable"): string;
  /** Notation, a bracket, a number or punctuation. */
  symbol(text: string): string;
  /** The space between two names, which math sets none between. */
  thin: string;
}

/** A statement as math. */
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
  // it (`translated`), as Aufbau-Server shows such a theory's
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
  style: MathStyle,
): Shown | null {
  const text = read(uri);
  if (text === undefined) return null;
  const statement = statementOf(text, uri, name);
  const language = statement && languageOf(uri, read, root);
  if (!statement || !language) return null;
  try {
    return statement.kind === "def"
      ? showDefinition(language, statement, style)
      : showAssertion(language, statement as AssertStatement, style);
  } catch {
    // Unprintable in display text, say: translated instead.
    return null;
  }
}

/**
 * Lines of a theorem's proof, as its theory displays them: in the letters
 * its statement is shown with, so a variable is the same letter in both.
 * Null for a line the library doesn't read, or all of them.
 */
export function shownLines(
  uri: string,
  name: string,
  lines: readonly string[],
  read: (uri: string) => string | undefined,
  root: string,
  style: MathStyle,
): Array<string | null> {
  const none = lines.map(() => null);
  const text = read(uri);
  const statement =
    text === undefined ? undefined : statementOf(text, uri, name);
  const language = statement && languageOf(uri, read, root);
  if (!language || statement?.kind !== "theorem") return none;
  const { scope, terms, bound } = assertionTerms(
    language,
    statement as AssertStatement,
  );
  if (!terms) return none;
  // The binders the statement doesn't mention, a line may: letters for
  // them after the statement's.
  const named = lettered(
    language,
    [...terms, ...[...scope].map(([n, sort]) => variable(n, sort))],
    bound,
  );
  const sorts = [...language.spec.sorts.values()];
  const provable = sorts.filter((s) => s.modifiers.includes("provable"));
  return lines.map((math) => {
    for (const { name: sort } of provable.length ? provable : sorts) {
      const result = language.parse(math, {
        mode: "engine",
        scope,
        holes: true,
        sort,
      });
      if (!result.ok) continue;
      try {
        return mathOf(language, named(result.term), style);
      } catch {
        return null;
      }
    }
    return null;
  });
}

/** An assertion's premises and conclusion, read; null if one doesn't. */
function assertionTerms(
  language: SurfaceLanguage,
  statement: AssertStatement,
) {
  const reading = parseStatement(language, statement);
  const terms: Term[] = [];
  let all = true;
  for (const { result } of [...reading.hypotheses, reading.conclusion]) {
    if (result.ok) terms.push(result.term);
    else all = false;
  }
  const bound = new Set(
    statement.binders.filter((b) => b.binds).map((b) => b.name),
  );
  return { scope: reading.scope, terms: all ? terms : null, bound };
}

function showAssertion(
  language: SurfaceLanguage,
  statement: AssertStatement,
  style: MathStyle,
): Shown | null {
  const { terms, bound } = assertionTerms(language, statement);
  if (!terms) return null;
  const named = lettered(language, terms, bound);
  const shown = terms.map((term) => mathOf(language, named(term), style));
  return { premises: shown.slice(0, -1), conclusion: shown.at(-1) ?? "" };
}

function showDefinition(
  language: SurfaceLanguage,
  statement: DefStatement,
  style: MathStyle,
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
    style.word(statement.name),
    ...params.map((b) =>
      style.name(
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
    conclusion: `${head.join(` ${style.thin} `)} ${style.symbol(":=")} ${mathOf(language, named(result.term), style)}`,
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

/** Whether a token is a name, not a symbol. */
export const isWord = (text: string) => /^\p{L}[\p{L}\p{N}_']*$/u.test(text);

/** A term as math, by its display pieces. */
function mathOf(
  language: SurfaceLanguage,
  term: Term,
  style: MathStyle,
): string {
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
        // Math spaces notation itself; between two names it sets none.
        if (isName(i - 1) && isName(i + 1)) out.push(style.thin);
        return;
      case "name": {
        const node = nodeAt(term, piece.path);
        out.push(
          style.name(
            piece.text,
            node?.kind === "variable" ? "variable" : "term",
          ),
        );
        return;
      }
      default:
        out.push(
          isWord(piece.text) && [...piece.text].length > 1
            ? style.word(piece.text)
            : style.symbol(piece.text),
        );
    }
  });
  return out.join(" ");
}

/** A statement's tokens: split at spaces, and at delimiters. */
function tokensOf(math: string, delimiters: string): string[] {
  const out: string[] = [];
  let word = "";
  for (const c of math) {
    if (/\s/.test(c) || delimiters.includes(c)) {
      if (word) out.push(word);
      word = "";
      if (!/\s/.test(c)) out.push(c);
    } else word += c;
  }
  if (word) out.push(word);
  return out;
}

/**
 * A statement as math, token by token: symbols as written, term names
 * upright, variables italic. An empty context before the turnstile
 * (`_ ⊢ …`, as the Carnap theories write it) is left out.
 */
export function translated(
  math: string,
  notation: Notation,
  style: MathStyle,
): string {
  const tokens = tokensOf(math, notation.delimiters);
  if (tokens[0] === "_" && tokens[1] === "⊢") tokens.shift();
  return spaced(tokens, notation, style);
}

const wordlike = (token: string) => /^[\p{L}\p{N}]/u.test(token);

/**
 * Tokens as math, joined. Math sets letters side by side with no space
 * between (`k a b` is "kab"), so a variable or number next to another gets
 * a thin space; a term's name spaces itself, as an operator does.
 */
export function spaced(
  tokens: readonly string[],
  notation: Notation,
  style: MathStyle,
): string {
  let out = "";
  tokens.forEach((token, i) => {
    const before = tokens[i - 1];
    if (i > 0)
      out +=
        before !== undefined &&
        wordlike(before) &&
        wordlike(token) &&
        !notation.tokens.has(before)
          ? ` ${style.thin} `
          : " ";
    out += !isWord(token)
      ? style.symbol(token)
      : notation.tokens.has(token)
        ? style.word(token)
        : style.name(token, "variable");
  });
  return out;
}
