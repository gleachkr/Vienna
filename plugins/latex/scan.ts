// A LaTeX file read for the editor's sake, not TeX's: one pass over the
// text giving what the language features need, each with where it is
// (offsets into the text, which are UTF-16, as LSP counts): sections,
// labels and the references to them, citations, environments, inputs,
// commands defined, and the highlighting. Not a parser of TeX (nothing is
// expanded, catcodes are as LaTeX leaves them), which is fast enough to
// run on every keystroke: a long paper in a few milliseconds.

export interface Span {
  from: number;
  to: number;
}

/** A name written in a command's argument, and where (inside the braces). */
export interface Named extends Span {
  name: string;
}

export interface Section extends Span {
  /** `section`, `subsection*`, … */
  command: string;
  /** 0 for \part, 1 \chapter, 2 \section, … */
  level: number;
  title: string;
  titleSpan: Span;
}

export interface Environment extends Span {
  name: string;
  nameSpan: Span;
  /**
   * Its optional argument, a theorem's name, say: `\begin{theorem}[Euclid]`
   * (a figure's `[htbp]` too: which are titles is the reader's to say).
   */
  title?: string;
}

export interface Reference extends Named {
  /** `ref`, `eqref`, `cref`, … */
  command: string;
}

export type TokenType =
  | "comment"
  | "macro"
  | "heading"
  | "label"
  | "ref"
  | "keyword"
  | "delim"
  | "emph"
  | "strong"
  | "string";

export interface Token extends Span {
  type: TokenType;
}

export interface Scan {
  sections: Section[];
  labels: Named[];
  refs: Reference[];
  cites: Named[];
  environments: Environment[];
  /** Files `\input`, `\include`d or `\subfile`d, as written. */
  inputs: Named[];
  /** Bibliographies named (`\bibliography{a,b}`, `\addbibresource{a.bib}`). */
  bibliographies: Named[];
  /** Commands defined (`\newcommand{\foo}`), without the backslash. */
  commands: Named[];
  /** Environments defined: `\newenvironment`, `\newtheorem`. */
  environmentsDefined: Named[];
  /** Of those, the theorem-like ones (`\newtheorem{lemma}{Lemma}`). */
  theorems: Named[];
  /** In order; a verbatim body's may run over lines. */
  tokens: Token[];
}

const LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};

/** Commands whose argument is labels, as a regular expression's alternatives. */
export const REFS =
  "ref|eqref|pageref|autoref|Autoref|nameref|vref|Vref|vpageref|cref|Cref|crefrange|Crefrange|cpageref|Cpageref|cpagerefrange|Cpagerefrange|labelcref|labelcpageref|namecref|nameCref|lcnamecref|namecrefs|nameCrefs|lcnamecrefs";
const REF = new RegExp(`^(${REFS})$`);
const CITE = /^([a-zA-Z]*cite[a-zA-Z]*|nocite)$/;
const INPUT = /^(input|include|subfile|subfileinclude|includeonly)$/;
const BIBLIOGRAPHY = /^(bibliography|addbibresource)$/;
const DEFINE =
  /^(newcommand|renewcommand|providecommand|DeclareMathOperator|DeclareRobustCommand|def|gdef|edef|xdef|let)$/;
/** Commands whose argument is a URL, read as it is: a `%` isn't a comment. */
const LINK = /^(url|href|nolinkurl)$/;
/** Environments whose body isn't LaTeX: up to their \end, as it is. */
const VERBATIM =
  /^(verbatim\*?|Verbatim\*?|BVerbatim\*?|LVerbatim\*?|lstlisting|minted|alltt|comment)$/;
const EMPH = /^(emph|textit|textsl)$/;
const STRONG = /^(textbf)$/;

const isLetter = (c: string | undefined) =>
  c !== undefined && /[a-zA-Z@]/.test(c);

/**
 * The end of a `{…}` or `[…]` group opening at `at`, past its closer. One
 * left open (as it is while `\ref{` is typed) ends at the paragraph's end,
 * as TeX's arguments do; a `key`'s (a label, a file's name) at the line's
 * end, unless a comma there carries its list on.
 */
function groupEnd(
  text: string,
  at: number,
  open: string,
  close: string,
  key = false,
): number {
  let depth = 0;
  let last: string | undefined = "";
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      i++;
      last = c;
      continue;
    }
    if (c === "%") {
      const eol = text.indexOf("\n", i);
      if (eol < 0) return text.length;
      i = eol - 1;
      continue;
    }
    if (c === "\n") {
      if ((key && last !== ",") || blankAfter(text, i + 1)) return i;
      continue;
    }
    // A `[` group ends at its `]`, braces inside it kept whole.
    if (open === "[" && c === "{") {
      i = groupEnd(text, i, "{", "}", key) - 1;
      last = "}";
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
    if (key && c !== " " && c !== "\t" && c !== "\r") last = c;
  }
  return text.length;
}

/** Whether the line from `at` is blank: a paragraph break before it. */
function blankAfter(text: string, at: number): boolean {
  let i = at;
  while (text[i] === " " || text[i] === "\t" || text[i] === "\r") i++;
  return text[i] === "\n";
}

/** The end of a `{…}` group read as it is, a URL: braces counted, no more. */
function rawEnd(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") return i;
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return text.length;
}

/** Past spaces and at most one line break, as TeX skips before an argument. */
function skipSpace(text: string, at: number): number {
  let i = at;
  let breaks = 0;
  while (i < text.length && /\s/.test(text[i] as string)) {
    if (text[i] === "\n" && ++breaks > 1) return at;
    i++;
  }
  return i;
}

interface Argument {
  /** Inside the delimiters. */
  inner: Span;
  /** Past the closer. */
  end: number;
}

/**
 * A command's arguments: optional `[…]`s and up to `count` `{…}`s, in order;
 * `key`s (see groupEnd) if `key`.
 */
function argumentsAt(
  text: string,
  at: number,
  count: number,
  key = false,
): { optional: Argument[]; required: Argument[]; end: number } {
  const optional: Argument[] = [];
  const required: Argument[] = [];
  let i = at;
  for (;;) {
    const j = skipSpace(text, i);
    const c = text[j];
    if (
      (c === "[" && required.length === 0) ||
      (c === "{" && required.length < count)
    ) {
      const close = c === "[" ? "]" : "}";
      const end = groupEnd(text, j, c, close, key);
      // One left open has no closer to leave out.
      const to = text[end - 1] === close ? end - 1 : end;
      (c === "[" ? optional : required).push({
        inner: { from: j + 1, to: Math.max(j + 1, to) },
        end,
      });
      // And ends the arguments: what's after isn't one.
      if (to === end) return { optional, required, end };
      i = end;
    } else return { optional, required, end: i };
  }
}

/** The names in a comma-separated list, each with its span; comments skipped. */
function listAt(text: string, span: Span): Named[] {
  const out: Named[] = [];
  let start = span.from;
  for (let i = span.from; i <= span.to; i++) {
    if (i === span.to || text[i] === "," || text[i] === "%") {
      const raw = text.slice(start, i);
      const lead = raw.length - raw.trimStart().length;
      const name = raw.trim();
      if (name)
        out.push({
          name,
          from: start + lead,
          to: start + lead + name.length,
        });
      if (text[i] === "%") {
        const eol = text.indexOf("\n", i);
        i = eol < 0 || eol > span.to ? span.to : eol;
      }
      start = i + 1;
    }
  }
  return out;
}

/** A named argument: its text trimmed, and that text's span. */
function namedAt(text: string, span: Span): Named | null {
  const raw = text.slice(span.from, span.to);
  const name = raw.trim();
  if (!name) return null;
  const from = span.from + (raw.length - raw.trimStart().length);
  return { name, from, to: from + name.length };
}

/** The last of `list` named `name`, by index; -1 if none. */
function lastNamed(list: readonly { name: string }[], name: string): number {
  for (let k = list.length - 1; k >= 0; k--)
    if (list[k]?.name === name) return k;
  return -1;
}

export function scan(text: string): Scan {
  const out: Scan = {
    sections: [],
    labels: [],
    refs: [],
    cites: [],
    environments: [],
    inputs: [],
    bibliographies: [],
    commands: [],
    environmentsDefined: [],
    theorems: [],
    tokens: [],
  };
  const tokens = out.tokens;
  /** Arguments whose text is a heading, emphasised or strong. */
  const contexts: Array<Span & { type: TokenType }> = [];
  const open: Environment[] = [];
  /** Up to here is a definition's body: its commands are only text. */
  let quiet = 0;

  const token = (from: number, to: number, type: TokenType) => {
    if (to > from) tokens.push({ from, to, type });
  };
  /**
   * Plain text from..to: tokens only where it's inside a heading, \emph or
   * \textbf (the innermost, where they nest), line by line, since a token
   * doesn't cross a line break.
   */
  const prose = (from: number, to: number) => {
    // Text comes in order: those ended before it are done with.
    for (let k = contexts.length - 1; k >= 0; k--)
      if ((contexts[k] as Span).to <= from) contexts.splice(k, 1);
    const near = contexts.filter((c) => c.from < to && from < c.to);
    if (!near.length) return;
    const cuts = new Set([from, to]);
    for (const c of near) {
      if (c.from > from) cuts.add(c.from);
      if (c.to < to) cuts.add(c.to);
    }
    for (let k = from; k < to; k++) if (text[k] === "\n") cuts.add(k);
    const points = [...cuts].sort((a, b) => a - b);
    for (let n = 0; n + 1 < points.length; n++) {
      let a = points[n] as number;
      const b = points[n + 1] as number;
      if (text[a] === "\n") a++;
      let inner: (Span & { type: TokenType }) | undefined;
      for (const c of near)
        if (c.from <= a && b <= c.to && (!inner || c.from >= inner.from))
          inner = c;
      // Braces are syntax, whatever they're in.
      if (inner && /[^{}\s]/.test(text.slice(a, b))) token(a, b, inner.type);
    }
  };

  let i = 0;
  let run = 0;
  const flush = (at: number) => {
    if (at > run) prose(run, at);
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "%") {
      flush(i);
      const eol = text.indexOf("\n", i);
      let end = eol < 0 ? text.length : eol;
      if (text[end - 1] === "\r") end--;
      token(i, end, "comment");
      i = run = end;
      continue;
    }
    if (c === "$") {
      flush(i);
      const length = text[i + 1] === "$" ? 2 : 1;
      token(i, i + length, "delim");
      i = run = i + length;
      continue;
    }
    if (c !== "\\") {
      i++;
      continue;
    }
    flush(i);
    const start = i;
    if (!isLetter(text[i + 1])) {
      // A control symbol: `\\`, `\%`, `\{`; `\(` and `\[` open math.
      const s = text[i + 1] ?? "";
      // A backslash ending the text is one character, not two.
      token(
        i,
        Math.min(text.length, i + 2),
        s === "(" || s === ")" || s === "[" || s === "]" ? "delim" : "macro",
      );
      i = run = Math.min(text.length, i + 2);
      continue;
    }
    let j = i + 1;
    while (isLetter(text[j])) j++;
    const name = text.slice(i + 1, j);
    if (text[j] === "*") j++;
    const command = text.slice(i + 1, j);
    token(start, j, "macro");
    i = run = j;
    if (start < quiet) continue;

    if (name in LEVELS) {
      const args = argumentsAt(text, j, 1);
      const title = args.required[0];
      if (!title) continue;
      out.sections.push({
        command,
        level: LEVELS[name] as number,
        title: text
          .slice(title.inner.from, title.inner.to)
          .trim()
          .replace(/\s+/g, " "),
        titleSpan: title.inner,
        from: start,
        to: title.end,
      });
      contexts.push({ ...title.inner, type: "heading" });
      // Its optional argument (a short title) is read as text: lexed on.
      i = run = j;
      continue;
    }
    if (EMPH.test(name) || STRONG.test(name)) {
      const args = argumentsAt(text, j, 1);
      const arg = args.required[0];
      if (arg)
        contexts.push({
          ...arg.inner,
          type: EMPH.test(name) ? "emph" : "strong",
        });
      continue;
    }
    if (name === "label") {
      const arg = argumentsAt(text, j, 1, true).required[0];
      if (!arg) continue;
      const label = namedAt(text, arg.inner);
      if (label) {
        out.labels.push(label);
        token(label.from, label.to, "label");
      }
      i = run = arg.end;
      continue;
    }
    if (REF.test(name) || CITE.test(name)) {
      // `\crefrange{a}{b}`: two labels.
      const args = argumentsAt(text, j, name.endsWith("range") ? 2 : 1, true);
      if (!args.required.length) continue;
      for (const arg of args.required)
        for (const key of listAt(text, arg.inner)) {
          if (CITE.test(name)) out.cites.push(key);
          else out.refs.push({ ...key, command: name });
          token(key.from, key.to, "ref");
        }
      i = run = args.end;
      continue;
    }
    if (name === "begin" || name === "end") {
      const arg = argumentsAt(text, j, 1, true).required[0];
      if (!arg) continue;
      const env = namedAt(text, arg.inner);
      i = run = arg.end;
      if (!env) continue;
      token(env.from, env.to, "keyword");
      if (VERBATIM.test(env.name)) {
        // Its body isn't LaTeX: up to its \end, as it is. A minted's
        // starts after its language: `\begin{minted}[opts]{python}`.
        if (name === "begin") {
          const body =
            env.name === "minted"
              ? argumentsAt(text, arg.end, 1, true).end
              : arg.end;
          const close = text.indexOf(`\\end{${env.name}}`, body);
          const stop = close < 0 ? text.length : close;
          token(body, stop, env.name === "comment" ? "comment" : "string");
          i = run = stop;
          open.push({
            name: env.name,
            nameSpan: env,
            from: start,
            to: text.length,
          });
        } else {
          const at = lastNamed(open, env.name);
          if (at >= 0) {
            const [done] = open.splice(at, 1);
            if (done) out.environments.push({ ...done, to: arg.end });
          }
        }
        continue;
      }
      if (name === "begin") {
        const after = argumentsAt(text, arg.end, 0);
        const title = after.optional[0];
        open.push({
          name: env.name,
          nameSpan: { from: env.from, to: env.to },
          from: start,
          to: text.length,
          ...(title
            ? { title: text.slice(title.inner.from, title.inner.to).trim() }
            : {}),
        });
      } else {
        const at = lastNamed(open, env.name);
        if (at >= 0) {
          const [done] = open.splice(at, 1);
          if (done) out.environments.push({ ...done, to: arg.end });
        }
      }
      continue;
    }
    if (INPUT.test(name) || BIBLIOGRAPHY.test(name)) {
      const arg = argumentsAt(text, j, 1, true).required[0];
      if (!arg) continue;
      const names = INPUT.test(name)
        ? [namedAt(text, arg.inner)].filter((n): n is Named => n !== null)
        : listAt(text, arg.inner);
      for (const n of names) {
        (INPUT.test(name) ? out.inputs : out.bibliographies).push(n);
        token(n.from, n.to, "string");
      }
      i = run = arg.end;
      continue;
    }
    if (DEFINE.test(name)) {
      // `\newcommand{\foo}` or `\newcommand\foo`; `\def\foo`.
      const k = skipSpace(text, j);
      const braced = text[k] === "{";
      const at = braced ? skipSpace(text, k + 1) : k;
      if (text[at] === "\\" && isLetter(text[at + 1])) {
        let e = at + 1;
        while (isLetter(text[e])) e++;
        out.commands.push({ name: text.slice(at + 1, e), from: at, to: e });
        token(at, e, "macro");
        i = run = braced ? groupEnd(text, k, "{", "}") : e;
        quiet = bodyEnd(text, i, name);
      }
      continue;
    }
    if (
      name === "newenvironment" ||
      name === "renewenvironment" ||
      name === "newtheorem"
    ) {
      const theorem = name === "newtheorem";
      const arg = argumentsAt(text, j, 1).required[0];
      if (!arg) continue;
      const env = namedAt(text, arg.inner);
      if (env) {
        out.environmentsDefined.push(env);
        if (theorem) out.theorems.push(env);
        token(env.from, env.to, "keyword");
      }
      i = run = arg.end;
      // An environment's begin and end code are bodies, as a command's.
      if (!theorem) quiet = argumentsAt(text, arg.end, 2).end;
      continue;
    }
    if (name === "hyperref") {
      // `\hyperref[label]{text}`: the label's a reference, the text read on.
      const arg = argumentsAt(text, j, 0, true).optional[0];
      const label = arg && namedAt(text, arg.inner);
      if (!arg || !label) continue;
      out.refs.push({ ...label, command: name });
      token(label.from, label.to, "ref");
      i = run = arg.end;
      continue;
    }
    if (name === "verb") {
      // `\verb|…|`: up to the delimiter again, on its line, as it is.
      const mark = text[j];
      if (mark === undefined || /\s/.test(mark)) continue;
      const eol = text.indexOf("\n", j + 1);
      const line = eol < 0 ? text.length : eol;
      const close = text.indexOf(mark, j + 1);
      const end = close < 0 || close > line ? line : close + 1;
      token(j, end, "string");
      i = run = end;
      continue;
    }
    if (LINK.test(name)) {
      const k = skipSpace(text, j);
      if (text[k] !== "{") continue;
      const end = rawEnd(text, k);
      token(k + 1, text[end - 1] === "}" ? end - 1 : end, "string");
      // \href's text, after, is read on.
      i = run = end;
    }
  }
  flush(text.length);
  for (const env of open) out.environments.push(env);
  out.environments.sort((a, b) => a.from - b.from);
  tokens.sort((a, b) => a.from - b.from);
  return out;
}

/**
 * The end of the body of a command defined by `define` (`newcommand`,
 * `def`, …), its name read up to `at`: past `[1]{…}`, or `#1#2{…}`.
 */
function bodyEnd(text: string, at: number, define: string): number {
  if (define === "let") return at;
  if (!define.endsWith("def")) return argumentsAt(text, at, 1).end;
  // A \def's parameters, up to its body's brace on the line.
  let i = at;
  while (i < text.length && text[i] !== "{" && text[i] !== "\n") i++;
  return text[i] === "{" ? groupEnd(text, i, "{", "}") : at;
}

/** Offsets to LSP positions, and back, for one text. */
export class Lines {
  private starts: number[] = [0];
  constructor(readonly text: string) {
    for (let i = 0; i < text.length; i++)
      if (text[i] === "\n") this.starts.push(i + 1);
  }
  position(offset: number): { line: number; character: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.starts[mid] as number) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - (this.starts[lo] as number) };
  }
  offset(position: { line: number; character: number }): number {
    const start = this.starts[position.line];
    if (start === undefined) return this.text.length;
    // A character past the line's end is at its end (before any `\r\n`).
    const next = this.starts[position.line + 1];
    let end = next === undefined ? this.text.length : next - 1;
    if (end > start && this.text[end - 1] === "\r") end--;
    return Math.min(end, start + position.character);
  }
  range(span: Span) {
    return { start: this.position(span.from), end: this.position(span.to) };
  }
}
