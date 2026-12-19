// The Typst plugin's reading of the project, apart from the compiler:
// where each file sits in Typst's file system, which files are documents
// of their own (the rest being included or imported by them), and the
// compiler's diagnostics in LSP's terms.

import type * as lsp from "vscode-languageserver-protocol";

/** A file's path for Typst, from the project root: `/notes/a.typ`. */
export function pathOf(uri: string, root: string): string | null {
  if (!uri.startsWith(root)) return null;
  const rest = uri.slice(root.length).split("/").map(decoded);
  return `/${rest.join("/")}`;
}

/** A URI's part decoded; one that isn't well formed (`100%`), as written. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The URI of a Typst path, as Vienna writes URIs. */
export function uriOf(path: string, root: string): string {
  return root + path.slice(1).split("/").map(encodeURIComponent).join("/");
}

/** `name` read against the folder of `from` (both Typst paths). */
function resolve(from: string, name: string): string {
  const parts = name.startsWith("/") ? [] : from.split("/").slice(1, -1);
  for (const part of name.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** Where Typst breaks lines (typst-syntax's `is_newline`). */
const BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;
const NEXT_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/g;
const NOT_BREAK = /[^\n\v\f\r\u0085\u2028\u2029]/g;
const SPACE = /[\s\u0085]/;
/** A name in code: `x`, `my-thm`, `ch_1`. */
const IDENT = /[\p{L}_][\p{L}\p{N}_-]*/uy;
/** Keywords starting a statement, which in markup runs to its line's end. */
const STATEMENTS = new Set([
  "let",
  "set",
  "show",
  "import",
  "include",
  "return",
]);
/** Keywords wanting an operand after them, as operators do. */
const OPERATORS = new Set(["in", "not", "and", "or"]);
/** A link in markup: what Typst's lexer reads as one after the scheme. */
const LINK_CHAR = /[0-9A-Za-z!#$%&*+,\-./:;=?@_~']/;

/** What a stretch of text is: code, markup (or math), neither, or a string in code. */
const CODE = 0;
const MARKUP = 1;
const HIDDEN = 2;
const STRING = 3;

/**
 * What Typst is reading at a point: markup, code or math, and what ends
 * it: `)`, `}`, `]` or `$`; for code embedded in markup by `#`, the line's
 * end (`#let \u2026`), the end of a name and what follows it (`#f(x)[y]`,
 * `#a.b`), one expression (`#context \u2026`), or a body (`#if x [y] else
 * [z]`, `#for \u2026`, `#while \u2026`); nothing at the top.
 */
interface Frame {
  mode: "code" | "markup" | "math";
  end: ")" | "}" | "]" | "$" | "line" | "name" | "expr" | "body" | "";
  /** Of a body's: reading its head, past its body, or at an `else`. */
  step?: "head" | "after" | "else";
  /** In a head: whether what's read so far is a whole expression. */
  whole?: boolean;
  /** Whether an `else` may follow the body: an `if`'s. */
  orElse?: boolean;
  /** Where its `else` is, till read; then -1. */
  elseAt?: number;
}

/** The frame code after `#` and a name is read in. */
function embedded(word: string): Frame {
  if (STATEMENTS.has(word)) return { mode: "code", end: "line" };
  if (word === "if" || word === "for" || word === "while")
    return {
      mode: "code",
      end: "body",
      step: "head",
      whole: false,
      orElse: word === "if",
    };
  if (word === "context") return { mode: "code", end: "expr" };
  return { mode: "code", end: "name" };
}

/** The frame a bracket opens in code. */
const group = (c: string): Frame =>
  c === "("
    ? { mode: "code", end: ")" }
    : c === "{"
      ? { mode: "code", end: "}" }
      : { mode: "markup", end: "]" };

/**
 * The text read roughly as Typst's lexer reads it, offsets kept: with its
 * comments (line and block, which nest) and raw text (`` `x` ``,
 * ```` ```x``` ````) blanked; as code only, markup and math blanked too;
 * and as code with its strings' contents blanked, their quotes kept.
 * Line breaks are kept in all. Code is what `#` starts in markup (to the
 * line's end after `let`, `set`, `show`, `import`, `include` and
 * `return`; for `if`, `for` and `while` a head and a body in braces or
 * brackets, and an `if`'s `else` and its own, even on a later line; for
 * `context`, one expression; else a name with its fields, arguments and
 * trailing content) and what's in its parentheses and braces; `[\u2026]` in
 * code is markup again. A `"` starts a string in code and math (to its
 * closing quote, over lines), not in markup (a quotation mark); a `\`
 * escapes the next character there; and a link (`https://\u2026`) in markup
 * is read as one, so a `//` or `/*` in it is no comment.
 */
function scanned(text: string): {
  blanked: string;
  code: string;
  bare: string;
} {
  const plain: string[] = [];
  const code: string[] = [];
  const bare: string[] = [];
  let from = 0;
  let kind = MARKUP;
  /** Text up to `at` was `kind`; from there on it's `next`. */
  const set = (at: number, next: number) => {
    if (next === kind && kind !== STRING) return;
    if (at > from) {
      const piece = text.slice(from, at);
      const blank =
        kind === CODE || kind === STRING
          ? piece
          : piece.replace(NOT_BREAK, " ");
      plain.push(kind === HIDDEN ? blank : piece);
      code.push(blank);
      if (kind !== STRING) bare.push(blank);
      else {
        // Its quotes kept, an unclosed one's last character not.
        const last =
          piece.length > 1 ? (piece[piece.length - 1] as string) : "";
        bare.push(
          `"${piece.slice(1, last ? -1 : 1).replace(NOT_BREAK, " ")}${last === '"' ? last : last.replace(NOT_BREAK, " ")}`,
        );
      }
    }
    from = at;
    kind = next;
  };
  const lineEnd = (at: number) => {
    NEXT_BREAK.lastIndex = at;
    return NEXT_BREAK.exec(text)?.index ?? text.length;
  };
  /** Past a block comment starting at `at` (they nest), or the text's end. */
  const comment = (at: number) => {
    let depth = 0;
    let i = at;
    while (i < text.length)
      if (text.startsWith("/*", i)) {
        depth++;
        i += 2;
      } else if (text.startsWith("*/", i)) {
        i += 2;
        if (--depth === 0) break;
      } else i++;
    return i;
  };
  /** Past the spaces, line breaks and comments at `at`. */
  const trivia = (at: number) => {
    let i = at;
    for (;;)
      if (SPACE.test(text[i] ?? "")) i++;
      else if (text.startsWith("//", i)) i = lineEnd(i);
      else if (text.startsWith("/*", i)) i = comment(i);
      else return i;
  };
  /** Past a string starting at `at`: at its closing quote, or the text's end. */
  const string = (at: number) => {
    let j = at + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    return Math.min(j + 1, text.length);
  };
  /** Past a name at `at`, if there's one. */
  const name = (at: number) => {
    IDENT.lastIndex = at;
    return IDENT.test(text) ? IDENT.lastIndex : -1;
  };
  const stack: Frame[] = [{ mode: "markup", end: "" }];
  let i = 0;
  while (i < text.length) {
    const top = stack[stack.length - 1] as Frame;
    const c = text[i] as string;
    const k = top.mode === "code" ? CODE : MARKUP;
    // A name's fields, arguments and trailing content; else its end.
    if (top.end === "name") {
      const field = c === "." ? name(i + 1) : -1;
      if (field >= 0) {
        set(i, CODE);
        i = field;
      } else if (c === "(" || c === "[") {
        set(i, CODE);
        stack.push(group(c));
        i++;
      } else stack.pop();
      continue;
    }
    // A statement in markup: to its line's end (or a `;`, or a closing
    // bracket not its own).
    if (top.end === "line" && (BREAK.test(c) || ";)]}".includes(c))) {
      stack.pop();
      continue;
    }
    // `#context`: one expression after it, on its line.
    if (top.end === "expr" && c !== " " && c !== "\t") {
      const word = name(i);
      if (word >= 0) {
        set(i, CODE);
        Object.assign(top, embedded(text.slice(i, word)));
        i = word;
      } else if (c === "(" || c === "[") top.end = "name";
      else if (c === "{" || c === '"') {
        top.end = "name";
        set(i, c === '"' ? STRING : CODE);
        if (c === '"') i = string(i);
        else {
          stack.push(group(c));
          i++;
        }
      } else stack.pop();
      continue;
    }
    if (top.end === "body") {
      if (top.step === "head") {
        // Unfinished on its line, or in a bracket not its own.
        if (BREAK.test(c) || ";)]}".includes(c)) {
          stack.pop();
          continue;
        }
        // After a whole expression, a block or (spaced) content: its body.
        if (
          top.whole &&
          (c === "{" || (c === "[" && SPACE.test(text[i - 1] ?? "")))
        ) {
          set(i, CODE);
          stack.push(group(c));
          top.step = "after";
          i++;
          continue;
        }
        const word = name(i);
        if (word >= 0) {
          set(i, CODE);
          top.whole = !OPERATORS.has(text.slice(i, word));
          i = word;
          continue;
        }
        // A number, string or raw ends an operand; an operator, a bracket
        // opened or a dot wants one; spaces and comments, neither.
        if (
          !SPACE.test(c) &&
          !(c === "/" && "/*".includes(text[i + 1] ?? ""))
        )
          top.whole = /[\p{N}"`]/u.test(c);
      } else if (top.step === "after") {
        // An `if`'s `else`, past spaces, lines and comments; else it's
        // done, a name's fields and arguments may follow.
        const at = top.orElse ? trivia(i) : -1;
        if (at >= 0 && text.startsWith("else", at) && name(at) === at + 4) {
          top.step = "else";
          top.elseAt = at;
        } else top.end = "name";
        continue;
      } else if (i === top.elseAt) {
        set(i, CODE);
        top.elseAt = -1;
        i += 4;
        continue;
      } else if (top.elseAt === -1 && c !== " " && c !== "\t") {
        // Past `else`: `if` and its head, or a last body.
        const word = name(i);
        if (word >= 0 && text.slice(i, word) === "if") {
          set(i, CODE);
          top.step = "head";
          top.whole = false;
          i = word;
        } else if (c === "{" || c === "[") {
          set(i, CODE);
          stack.push(group(c));
          top.step = "after";
          top.orElse = false;
          i++;
        } else stack.pop();
        continue;
      }
    }
    if (c === "\\" && top.mode !== "code") {
      set(i, k);
      i += 2;
    } else if (c === "/" && text[i + 1] === "/") {
      set(i, HIDDEN);
      i = lineEnd(i);
    } else if (c === "/" && text[i + 1] === "*") {
      set(i, HIDDEN);
      i = comment(i);
    } else if (c === "`") {
      set(i, HIDDEN);
      let n = 1;
      while (text[i + n] === "`") n++;
      // To as many backticks again; two are an empty raw.
      const close = n === 2 ? i : text.indexOf("`".repeat(n), i + n);
      i = close < 0 ? text.length : close + n;
    } else if (c === '"' && top.mode !== "markup") {
      set(i, top.mode === "code" ? STRING : k);
      i = string(i);
    } else if (c === "#" && top.mode !== "code") {
      // Code embedded: a keyword's, a name, a string or a group.
      const next = text[i + 1] as string;
      const named = name(i + 1);
      if (named >= 0) {
        set(i, CODE);
        stack.push(embedded(text.slice(i + 1, named)));
        i = named;
      } else if (next === '"') {
        set(i, CODE);
        stack.push({ mode: "code", end: "name" });
        set(i + 1, STRING);
        i = string(i + 1);
      } else if (next === "(" || next === "{" || next === "[") {
        set(i, CODE);
        stack.push({ mode: "code", end: "name" }, group(next));
        i += 2;
      } else {
        set(i, k);
        i++;
      }
    } else if (c === "$" && top.mode !== "math") {
      set(i, k);
      stack.push({ mode: "math", end: "$" });
      i++;
    } else if (top.mode === "markup" && c === "h" && link(text, i) > i) {
      set(i, MARKUP);
      i = link(text, i);
    } else if (top.mode !== "math" && (c === "(" || c === "{" || c === "[")) {
      // Markup's brackets nest too; its parentheses and braces are text.
      set(i, k);
      if (c === "[") stack.push({ mode: "markup", end: "]" });
      else if (top.mode === "code") stack.push(group(c));
      i++;
    } else {
      set(i, k);
      if (c === top.end) {
        stack.pop();
        // A bracket closed in a head: an operand, whole.
        const under = stack[stack.length - 1];
        if (under?.step === "head") under.whole = true;
      }
      i++;
    }
  }
  set(text.length, -1);
  return {
    blanked: plain.join(""),
    code: code.join(""),
    bare: bare.join(""),
  };
}

/**
 * Past a link at `at` (`http://` or `https://` starting a word), as
 * Typst's lexer reads one: its characters, brackets balanced, without
 * the punctuation ending it; else `at`.
 */
function link(text: string, at: number): number {
  if (/[\p{L}\p{N}]/u.test(text[at - 1] ?? "")) return at;
  const scheme = text.startsWith("http://", at)
    ? 7
    : text.startsWith("https://", at)
      ? 8
      : 0;
  if (!scheme) return at;
  const brackets: string[] = [];
  let i = at + scheme;
  for (; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "(" || c === "[") brackets.push(c);
    else if (c === ")" || c === "]") {
      if (brackets.pop() !== (c === ")" ? "(" : "[")) break;
    } else if (!LINK_CHAR.test(c)) break;
  }
  while (i > at + scheme && "!,.:;?'".includes(text[i - 1] as string)) i--;
  return i;
}

/**
 * The text with its comments and raw text blanked, offsets kept: what
 * Typst reads as markup and code (see `scanned`).
 */
export function blanked(text: string): string {
  return scanned(text).blanked;
}

/** The text as code only: comments, raw text, markup and math blanked. */
export function codeOf(text: string): string {
  return scanned(text).code;
}

/** A keyword or function's name: not the end of another (`my-include`). */
const NAME = String.raw`(?<![\p{L}\p{N}_-])`;
const REFERENCE = new RegExp(
  String.raw`${NAME}(?:include|import)\s+"([^"\n]+\.typ)"`,
  "gu",
);
/**
 * An include of a computed name: `include c`, `include ("a" + ".typ")`,
 * `include "ch" + str(i)`. Read in code with its strings' contents
 * blanked, so a title saying "include" or a folder `include/` isn't one.
 */
const COMPUTED = new RegExp(
  String.raw`${NAME}include(?![\p{L}\p{N}_-])\s*(?:[^\s"]|"[^"]*"[^\S\n]*[+.])`,
  "u",
);
const TYP = /"([^"\n]+\.typ)"/g;

/**
 * The .typ files a file includes or imports, by path: `include "a.typ"`
 * wherever it is in code (`#include`, `#{ include "a.typ" }`, `#show:
 * ...`), not in markup ("we include"). In a file that includes a computed
 * name (`#for c in ("a.typ", "b.typ") { include c }`), every .typ file
 * its strings name may be one.
 */
export function referencesOf(path: string, text: string): string[] {
  const { code, bare } = scanned(text);
  const names = [...code.matchAll(REFERENCE)]
    // Not in a string itself (`"see include \"a.typ\""`).
    .filter((m) => bare[m.index] !== " ")
    .map((m) => m[1] as string);
  if (COMPUTED.test(bare))
    for (const m of code.matchAll(TYP)) names.push(m[1] as string);
  return [...new Set(names.map((name) => resolve(path, name)))];
}

/**
 * Whether a file includes a computed name (`include "ch" + str(i) +
 * ".typ"`): then it may include any .typ file.
 */
export function includesComputed(text: string): boolean {
  return COMPUTED.test(scanned(text).bare);
}

const NAMED = /"([^"\n]+\.[A-Za-z0-9]+)"/g;

/**
 * The files a file's text seems to name: its string literals that look
 * like file names (`"fig.png"`, `"../refs.bib"`), read against its folder,
 * as `image`, `read`, `bibliography` and the rest would; .typ files too.
 * Packages and URLs aren't, nor what's in a comment or markup. Some may
 * name nothing, which costs one question.
 */
export function pathsNamedIn(path: string, text: string): string[] {
  const out = new Set<string>();
  for (const m of codeOf(text).matchAll(NAMED)) {
    const name = m[1] as string;
    if (name.startsWith("@") || name.includes("://")) continue;
    out.add(resolve(path, name));
  }
  return [...out];
}

/**
 * The documents: files no other file includes or imports. Each with the
 * files it reaches, itself first. A file in a cycle that nothing outside
 * reaches is a document too, so every file is in one.
 */
export function documentsOf(
  texts: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const refs = new Map<string, string[]>();
  const referenced = new Set<string>();
  for (const [path, text] of texts) {
    const out = referencesOf(path, text).filter(
      (p) => p !== path && texts.has(p),
    );
    refs.set(path, out);
    for (const p of out) referenced.add(p);
  }
  const reach = (start: string) => {
    const seen = new Set([start]);
    const todo = [start];
    for (let p = todo.pop(); p; p = todo.pop())
      for (const q of refs.get(p) ?? [])
        if (!seen.has(q)) {
          seen.add(q);
          todo.push(q);
        }
    return seen;
  };
  const documents = new Map<string, Set<string>>();
  const covered = new Set<string>();
  const paths = [...texts.keys()].sort();
  for (const path of paths)
    if (!referenced.has(path)) {
      const reached = reach(path);
      documents.set(path, reached);
      for (const p of reached) covered.add(p);
    }
  for (const path of paths)
    if (!covered.has(path)) {
      const reached = reach(path);
      documents.set(path, reached);
      for (const p of reached) covered.add(p);
    }
  return documents;
}

/** The document to show for a file: the first that reaches it. */
export function documentFor(
  documents: ReadonlyMap<string, ReadonlySet<string>>,
  path: string | null,
): string | null {
  if (path && documents.has(path)) return path;
  for (const [document, reached] of documents)
    if (path && reached.has(path)) return document;
  return documents.keys().next().value ?? null;
}

/** A diagnostic as typst.ts gives it ("full"). */
export interface TypstDiagnostic {
  package: string;
  path: string;
  severity: string;
  /** `line:column-line:column`, from 0, columns in characters. */
  range: string;
  message: string;
}

/**
 * Where Typst breaks lines (typst-syntax's `is_newline`: LF, VT, FF, CR,
 * NEL, the line and paragraph separators; CR LF one break), and where
 * Vienna's editor does, as LSP's lines count (CodeMirror's default).
 */
const TYPST_LINES = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;
const EDITOR_LINES = /\r\n?|\n/g;
const TYPST_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

/** Where each line of the text starts, lines broken as the editor breaks them. */
export function lineStarts(text: string, breaks = EDITOR_LINES): number[] {
  const starts = [0];
  for (const m of text.matchAll(breaks))
    starts.push((m.index ?? 0) + m[0].length);
  return starts;
}

/** An offset in a text as an LSP position, given where its lines start. */
export function positionAt(
  starts: readonly number[],
  offset: number,
): lsp.Position {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low, character: offset - (starts[low] ?? 0) };
}

/**
 * Typst's line and column (in characters, from 0) as an offset in the
 * text: past a line's end, at its end; past the last line, at the text's.
 */
function offsetOf(
  text: string,
  starts: readonly number[],
  line: number,
  column: number,
): number {
  let at = starts[line];
  if (at === undefined) return text.length;
  for (
    let c = 0;
    c < column && at < text.length && !TYPST_BREAK.test(text[at] ?? "");
    c++
  )
    at += (text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1;
  return at;
}

/**
 * The compiler's diagnostics, by file path, in LSP's terms. One in a
 * package goes on `document`'s first line, naming the package. Hints
 * (where an error came through: "import") are left out.
 */
export function diagnosticsOf(
  given: readonly TypstDiagnostic[],
  document: string,
  textOf: (path: string) => string | undefined,
  /**
   * Why a file couldn't be had, if known: by its path where the error is
   * at a string naming it, else (null) where it's at a computed name.
   */
  unreadable: (path: string | null) => string | undefined = () => undefined,
): Map<string, lsp.Diagnostic[]> {
  const out = new Map<string, lsp.Diagnostic[]>();
  /** Each file's lines' starts, as Typst counts them and as the editor does. */
  const lines = new Map<string, { typst: number[]; editor: number[] }>();
  for (const d of given) {
    const severity =
      d.severity === "error" ? 1 : d.severity === "warning" ? 2 : 0;
    if (!severity) continue;
    const inPackage = d.package !== "";
    const path = inPackage ? document : d.path;
    const text = textOf(path);
    if (text === undefined) continue;
    const m = inPackage ? null : /^(\d+):(\d+)-(\d+):(\d+)$/.exec(d.range);
    let from = 0;
    let to = 0;
    let range = {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    };
    if (m) {
      let known = lines.get(path);
      if (!known) {
        known = {
          typst: lineStarts(text, TYPST_LINES),
          editor: lineStarts(text),
        };
        lines.set(path, known);
      }
      from = offsetOf(text, known.typst, Number(m[1]), Number(m[2]));
      to = offsetOf(text, known.typst, Number(m[3]), Number(m[4]));
      range = {
        start: positionAt(known.editor, from),
        end: positionAt(known.editor, to),
      };
    }
    // What typst.ts says of a file it couldn't have: why, if this plugin
    // was told (too large, say), else that there's none.
    const said = d.message.startsWith("failed to load file (access denied)")
      ? (unreadable(m ? namedAt(d.path, text.slice(from, to)) : null) ??
        "There's no such file in the repository.")
      : d.message;
    const message = inPackage ? `In ${d.package}${d.path}: ${said}` : said;
    const list = out.get(path) ?? [];
    if (!list.some((x) => x.message === message && same(x.range, range)))
      list.push({
        range,
        severity: severity as 1 | 2,
        message,
        source: "Typst",
      });
    out.set(path, list);
  }
  return out;
}

/** The path a string literal names, if `literal` is one: `"fig.png"`, read against `path`. */
function namedAt(path: string, literal: string): string | null {
  const name = /^"([^"\n]+)"$/.exec(literal);
  return name ? resolve(path, name[1] as string) : null;
}

const same = (a: lsp.Range, b: lsp.Range) =>
  a.start.line === b.start.line &&
  a.start.character === b.start.character &&
  a.end.line === b.end.line &&
  a.end.character === b.end.character;
