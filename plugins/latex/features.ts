// The LaTeX plugin's language features, from the files as scanned
// (scan.ts, bib.ts): the outline, labels (go to, find, rename, complete
// in \ref), citations (complete from, go to, hover on the .bib entry),
// inputs (go to), commands and environments (complete), highlighting.
//
// Labels are shared by the files of one document (project.ts): a \ref in
// a section finds the \label in another. A document's citations come from
// the .bib files it names (`\bibliography`, `\addbibresource`), read
// against its folder; if it names none, from every .bib file there is.

import type * as lsp from "vscode-languageserver-protocol";
import { type Bib, type BibEntry, readBib } from "./bib";
import {
  documentFor,
  documentsOf,
  folderOf,
  resolve,
  rootComment,
  rootsOf,
  uriOf,
} from "./project";
import {
  type Environment,
  Lines,
  type Named,
  REFS,
  type Scan,
  type Span,
  scan,
  type Token,
  type TokenType,
} from "./scan";

export const TOKEN_TYPES: TokenType[] = [
  "comment",
  "macro",
  "heading",
  "label",
  "ref",
  "keyword",
  "delim",
  "emph",
  "strong",
  "string",
];
export const LEGEND = { tokenTypes: TOKEN_TYPES, tokenModifiers: [] };

const isLatex = (path: string) => /\.(tex|sty|cls)$/.test(path);
const isBib = (path: string) => path.endsWith(".bib");

/** Environments offered after `\begin{`, beyond those the project defines. */
const ENVIRONMENTS = [
  "abstract",
  "align",
  "align*",
  "alignat",
  "array",
  "cases",
  "center",
  "corollary",
  "definition",
  "description",
  "document",
  "enumerate",
  "equation",
  "equation*",
  "example",
  "figure",
  "flushleft",
  "flushright",
  "gather",
  "gather*",
  "itemize",
  "lemma",
  "list",
  "matrix",
  "minipage",
  "multline",
  "pmatrix",
  "bmatrix",
  "proof",
  "proposition",
  "quotation",
  "quote",
  "remark",
  "split",
  "subequations",
  "table",
  "tabular",
  "theorem",
  "thebibliography",
  "tikzpicture",
  "verbatim",
  "prooftree",
];

/** Theorem-like environments, shown in the outline, beyond those defined. */
const THEOREMS = [
  "theorem",
  "lemma",
  "proposition",
  "corollary",
  "definition",
  "remark",
  "example",
  "conjecture",
  "claim",
  "fact",
  "axiom",
  "exercise",
];

/** Commands offered after `\`, beyond those the project defines. */
const COMMANDS = [
  "begin",
  "end",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "chapter",
  "part",
  "label",
  "ref",
  "eqref",
  "cref",
  "Cref",
  "autoref",
  "pageref",
  "cite",
  "citep",
  "citet",
  "emph",
  "textbf",
  "textit",
  "texttt",
  "textsc",
  "mathbb",
  "mathcal",
  "mathfrak",
  "mathrm",
  "mathbf",
  "frac",
  "sqrt",
  "sum",
  "prod",
  "int",
  "forall",
  "exists",
  "neg",
  "land",
  "lor",
  "to",
  "rightarrow",
  "leftarrow",
  "Rightarrow",
  "Leftrightarrow",
  "vdash",
  "models",
  "vee",
  "wedge",
  "in",
  "notin",
  "subseteq",
  "cup",
  "cap",
  "emptyset",
  "infty",
  "ldots",
  "cdots",
  "cdot",
  "times",
  "leq",
  "geq",
  "neq",
  "equiv",
  "approx",
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "varphi",
  "phi",
  "psi",
  "lambda",
  "mu",
  "sigma",
  "tau",
  "omega",
  "Gamma",
  "Delta",
  "Sigma",
  "Phi",
  "Psi",
  "Omega",
  "item",
  "usepackage",
  "documentclass",
  "input",
  "include",
  "includegraphics",
  "caption",
  "centering",
  "footnote",
  "newcommand",
  "renewcommand",
  "newtheorem",
  "newenvironment",
  "maketitle",
  "title",
  "author",
  "date",
  "tableofcontents",
  "bibliography",
  "bibliographystyle",
  "url",
  "href",
  "quad",
  "qquad",
  "hspace",
  "vspace",
  "noindent",
  "par",
  "left",
  "right",
  "text",
  "operatorname",
  "overline",
  "underline",
  "hat",
  "bar",
  "tilde",
  "AxiomC",
  "UnaryInfC",
  "BinaryInfC",
  "TrinaryInfC",
  "RightLabel",
  "LeftLabel",
];

interface TexFile {
  text: string;
  scan: Scan;
  lines: Lines;
}
interface BibFile {
  text: string;
  bib: Bib;
  lines: Lines;
}

/** The project's files, scanned as they're asked about, and kept till changed. */
export class Index {
  private tex = new Map<string, TexFile>();
  private bibs = new Map<string, BibFile>();
  private documents: Map<string, Set<string>> | null = null;
  private roots: Map<string, string> | null = null;

  /** `texts`: the project's text files by path, kept up to date by the caller. */
  constructor(private texts: () => ReadonlyMap<string, string>) {}

  /** The files changed: which file is in which document may have too. */
  changed(): void {
    this.documents = null;
    this.roots = null;
  }

  texFile(path: string): TexFile | null {
    const text = this.texts().get(path);
    if (text === undefined || !isLatex(path)) return null;
    const kept = this.tex.get(path);
    if (kept?.text === text) return kept;
    const made = { text, scan: scan(text), lines: new Lines(text) };
    this.tex.set(path, made);
    return made;
  }

  bibFile(path: string): BibFile | null {
    const text = this.texts().get(path);
    if (text === undefined || !isBib(path)) return null;
    const kept = this.bibs.get(path);
    if (kept?.text === text) return kept;
    const made = { text, bib: readBib(text), lines: new Lines(text) };
    this.bibs.set(path, made);
    return made;
  }

  /** The documents, each with the files it reaches. */
  allDocuments(): Map<string, Set<string>> {
    this.roots ??= rootsOf(this.texts());
    this.documents ??= documentsOf(this.texts(), this.roots);
    return this.documents;
  }

  /** The document a file is in: the one it names, else one reaching it. */
  documentOf(path: string): string | null {
    const documents = this.allDocuments();
    const document = documentFor(documents, path, this.roots ?? new Map());
    return document && documents.get(document)?.has(path) ? document : null;
  }

  /** The .tex files sharing labels with `path`: its document's, else itself. */
  scopeOf(path: string): string[] {
    const document = this.documentOf(path);
    return document ? [...(this.allDocuments().get(document) ?? [])] : [path];
  }

  /** The .bib files a file's citations come from. */
  bibsFor(path: string): string[] {
    const texts = this.texts();
    const document = this.documentOf(path) ?? path;
    const folder = folderOf(document);
    const named = new Set<string>();
    for (const p of this.scopeOf(path))
      for (const b of this.texFile(p)?.scan.bibliographies ?? []) {
        const resolved = resolve(
          folder,
          b.name.endsWith(".bib") ? b.name : `${b.name}.bib`,
        );
        if (resolved && texts.has(resolved)) named.add(resolved);
      }
    return named.size ? [...named] : [...texts.keys()].filter(isBib);
  }

  paths(): string[] {
    return [...this.texts().keys()];
  }
}

/** What's at an offset in a .tex file. */
type At =
  | { kind: "label"; named: Named }
  | { kind: "ref"; named: Named }
  | { kind: "cite"; named: Named }
  | { kind: "input"; named: Named };

function at(file: TexFile, offset: number): At | null {
  const within = (n: Named) => n.from <= offset && offset <= n.to;
  const { scan: s } = file;
  for (const named of s.labels)
    if (within(named)) return { kind: "label", named };
  for (const named of s.refs)
    if (within(named)) return { kind: "ref", named };
  for (const named of s.cites)
    if (within(named)) return { kind: "cite", named };
  for (const named of s.inputs)
    if (within(named)) return { kind: "input", named };
  return null;
}

/** The theorem-like environments in a file's document. */
function theoremsFor(index: Index, path: string): Set<string> {
  const theorems = new Set(THEOREMS);
  for (const p of index.scopeOf(path))
    for (const t of index.texFile(p)?.scan.theorems ?? [])
      theorems.add(t.name);
  return theorems;
}

/** Each place a label is defined or referred to, in a scope. */
function labelPlaces(
  index: Index,
  scope: readonly string[],
  name: string,
): { path: string; named: Named; definition: boolean }[] {
  const out = [];
  for (const path of scope) {
    const file = index.texFile(path);
    if (!file) continue;
    for (const named of file.scan.labels)
      if (named.name === name) out.push({ path, named, definition: true });
    for (const named of file.scan.refs)
      if (named.name === name) out.push({ path, named, definition: false });
  }
  return out;
}

function entryFor(
  index: Index,
  path: string,
  key: string,
): { path: string; entry: BibEntry; lines: Lines } | null {
  for (const bibPath of index.bibsFor(path)) {
    const bib = index.bibFile(bibPath);
    const entry = bib?.bib.entries.find((e) => e.name === key);
    if (bib && entry) return { path: bibPath, entry, lines: bib.lines };
  }
  return null;
}

export function definition(
  index: Index,
  root: string,
  path: string,
  position: lsp.Position,
): lsp.Location[] | null {
  const file = index.texFile(path);
  if (!file) return null;
  const offset = file.lines.offset(position);
  // A root comment's name: the file it names.
  const comment = rootComment(file.text);
  if (comment && comment.from <= offset && offset <= comment.to) {
    const name = /\.\w+$/.test(comment.name)
      ? comment.name
      : `${comment.name}.tex`;
    const target = resolve(folderOf(path), name);
    if (!target || !index.paths().includes(target)) return null;
    const start = { line: 0, character: 0 };
    return [{ uri: uriOf(target, root), range: { start, end: start } }];
  }
  const found = at(file, offset);
  if (!found) return null;
  if (found.kind === "ref" || found.kind === "label") {
    const places = labelPlaces(index, index.scopeOf(path), found.named.name);
    return places
      .filter((p) => p.definition)
      .flatMap((p) => {
        const lines = index.texFile(p.path)?.lines;
        return lines
          ? [{ uri: uriOf(p.path, root), range: lines.range(p.named) }]
          : [];
      });
  }
  if (found.kind === "cite") {
    const hit = entryFor(index, path, found.named.name);
    return hit
      ? [{ uri: uriOf(hit.path, root), range: hit.lines.range(hit.entry) }]
      : null;
  }
  // An input: the file, read against the document's folder.
  const folder = folderOf(index.documentOf(path) ?? path);
  const name = found.named.name;
  const target = resolve(folder, /\.\w+$/.test(name) ? name : `${name}.tex`);
  if (!target || !index.paths().includes(target)) return null;
  const start = { line: 0, character: 0 };
  return [{ uri: uriOf(target, root), range: { start, end: start } }];
}

export function references(
  index: Index,
  root: string,
  path: string,
  position: lsp.Position,
  includeDeclaration: boolean,
): lsp.Location[] | null {
  const file = index.texFile(path);
  if (!file) return null;
  const found = at(file, file.lines.offset(position));
  if (!found) return null;
  if (found.kind === "label" || found.kind === "ref")
    return labelPlaces(index, index.scopeOf(path), found.named.name)
      .filter((p) => includeDeclaration || !p.definition)
      .flatMap((p) => {
        const lines = index.texFile(p.path)?.lines;
        return lines
          ? [{ uri: uriOf(p.path, root), range: lines.range(p.named) }]
          : [];
      });
  if (found.kind === "cite") {
    // Every citation of the key, in the document's files.
    const out: lsp.Location[] = [];
    for (const p of index.scopeOf(path)) {
      const f = index.texFile(p);
      for (const c of f?.scan.cites ?? [])
        if (f && c.name === found.named.name)
          out.push({ uri: uriOf(p, root), range: f.lines.range(c) });
    }
    if (includeDeclaration) {
      const hit = entryFor(index, path, found.named.name);
      if (hit)
        out.push({
          uri: uriOf(hit.path, root),
          range: hit.lines.range(hit.entry),
        });
    }
    return out;
  }
  return null;
}

export function prepareRename(
  index: Index,
  path: string,
  position: lsp.Position,
): lsp.Range | null {
  const file = index.texFile(path);
  if (!file) return null;
  const found = renamable(file, position);
  return found ? file.lines.range(found) : null;
}

/** The label or reference at a position, if it's one that can be renamed. */
function renamable(file: TexFile, position: lsp.Position): Named | null {
  const found = at(file, file.lines.offset(position));
  if (!found || (found.kind !== "label" && found.kind !== "ref")) return null;
  // Spaces in it: likely a `\ref{` still being typed, run on.
  return /\s/.test(found.named.name) ? null : found.named;
}

/** A label renamed, with every reference to it in its document. */
export function rename(
  index: Index,
  root: string,
  path: string,
  position: lsp.Position,
  newName: string,
): lsp.WorkspaceEdit | null {
  const file = index.texFile(path);
  if (!file) return null;
  const found = renamable(file, position);
  if (!found) return null;
  if (!newName.trim() || /[{},\\%#\s]/.test(newName))
    throw new Error(`${newName} can't be a label.`);
  const changes: Record<string, lsp.TextEdit[]> = {};
  for (const p of labelPlaces(index, index.scopeOf(path), found.name)) {
    const lines = index.texFile(p.path)?.lines;
    if (!lines) continue;
    const uri = uriOf(p.path, root);
    changes[uri] = [
      ...(changes[uri] ?? []),
      { range: lines.range(p.named), newText: newName },
    ];
  }
  return { changes };
}

/**
 * Where each of `labels` (a file's, in order) sits, in words: `theorem
 * (Euclid) in Introduction`. One sweep through the file's environments and
 * sections, keeping those open at each label.
 */
function labelContexts(
  file: TexFile,
  labels: readonly Named[],
  theorems: ReadonlySet<string>,
): string[] {
  const { environments, sections } = file.scan;
  const open: Environment[] = [];
  let e = 0;
  let s = 0;
  return labels.map((label) => {
    for (; e < environments.length; e++) {
      const env = environments[e] as Environment;
      if (env.from > label.from) break;
      if (env.name !== "document") open.push(env);
    }
    // Those ended before it end before any label after.
    while (open.length && (open.at(-1) as Environment).to < label.to)
      open.pop();
    while (s < sections.length && (sections[s] as Span).from <= label.from)
      s++;
    const env = open.at(-1);
    const section = sections[s - 1];
    const parts = [];
    if (env) {
      // An optional argument's a title only to a theorem: not `[htbp]`.
      const base = env.name.replace(/\*$/, "");
      const titled = theorems.has(base) || base === "proof";
      parts.push(
        env.title && titled ? `${env.name} (${env.title})` : env.name,
      );
    }
    if (section) parts.push(`in ${section.title}`);
    return parts.join(" ");
  });
}

const CITING =
  /\\([a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\s*\[[^\]]*\])*\s*\{([^}]*)$/;
const REFERRING = new RegExp(
  `\\\\(?:(?:${REFS})\\*?\\s*\\{|hyperref\\s*\\[)([^\\]}]*)$`,
);
const BEGINNING = /\\(begin|end)\s*\{([a-zA-Z*]*)$/;
/** A command typed: after a backslash that isn't itself escaped (`\\`). */
const COMMANDING = /(?<!\\)(?:\\\\)*\\([a-zA-Z@]*)$/;

export function completion(
  index: Index,
  path: string,
  position: lsp.Position,
): lsp.CompletionList | null {
  const file = index.texFile(path);
  if (!file) return null;
  const offset = file.lines.offset(position);
  const lineStart = file.lines.offset({ line: position.line, character: 0 });
  const before = file.text.slice(lineStart, offset);
  // What's typed before the cursor replaced; not what's after it, which
  // the editor would match too (`\ref{th|everything` matching nothing).
  const replacing = (typed: string) => ({
    start: file.lines.position(offset - typed.length),
    end: position,
  });
  const keyTyped = (list: string) =>
    (list.split(",").pop() ?? "").trimStart();

  const citing = CITING.exec(before);
  if (citing) {
    const typed = keyTyped(citing[2] as string);
    const items: lsp.CompletionItem[] = [];
    const seen = new Set<string>();
    for (const bibPath of index.bibsFor(path))
      for (const entry of index.bibFile(bibPath)?.bib.entries ?? []) {
        if (seen.has(entry.name)) continue;
        seen.add(entry.name);
        const { author, title, year } = entry.fields;
        items.push({
          label: entry.name,
          kind: 18,
          detail: [author, year && `(${year})`].filter(Boolean).join(" "),
          documentation: title,
          textEdit: {
            range: replacing(typed),
            newText: entry.name,
          },
        });
      }
    return { isIncomplete: false, items };
  }
  const referring = REFERRING.exec(before);
  if (referring) {
    const typed = keyTyped(referring[1] as string);
    const range = replacing(typed);
    const theorems = theoremsFor(index, path);
    const items: lsp.CompletionItem[] = [];
    const seen = new Set<string>();
    for (const p of index.scopeOf(path)) {
      const f = index.texFile(p);
      if (!f) continue;
      const contexts = labelContexts(f, f.scan.labels, theorems);
      f.scan.labels.forEach((label, n) => {
        if (seen.has(label.name)) return;
        seen.add(label.name);
        items.push({
          label: label.name,
          kind: 18,
          detail: contexts[n],
          textEdit: { range, newText: label.name },
        });
      });
    }
    return { isIncomplete: false, items };
  }
  const beginning = BEGINNING.exec(before);
  if (beginning) {
    const typed = beginning[2] as string;
    const names = new Set(ENVIRONMENTS);
    for (const p of index.scopeOf(path))
      for (const e of index.texFile(p)?.scan.environmentsDefined ?? [])
        names.add(e.name);
    return {
      isIncomplete: false,
      items: [...names].map((name) => ({
        label: name,
        kind: 14,
        textEdit: { range: replacing(typed), newText: name },
      })),
    };
  }
  const commanding = COMMANDING.exec(before);
  if (commanding) {
    const typed = commanding[1] as string;
    const names = new Set(COMMANDS);
    for (const p of index.scopeOf(path))
      for (const c of index.texFile(p)?.scan.commands ?? [])
        names.add(c.name);
    return {
      isIncomplete: false,
      items: [...names].map((name) => ({
        label: `\\${name}`,
        filterText: name,
        kind: 3,
        textEdit: { range: replacing(typed), newText: name },
      })),
    };
  }
  return null;
}

export function hover(
  index: Index,
  path: string,
  position: lsp.Position,
): lsp.Hover | null {
  const file = index.texFile(path);
  if (!file) return null;
  const found = at(file, file.lines.offset(position));
  if (!found) return null;
  const range = file.lines.range(found.named);
  if (found.kind === "cite") {
    const hit = entryFor(index, path, found.named.name);
    if (!hit) return null;
    const { author, title, year } = hit.entry.fields;
    const lines = [
      title ? `**${title}**` : `**${hit.entry.name}**`,
      [author, year && `(${year})`].filter(Boolean).join(" "),
    ].filter(Boolean);
    return {
      contents: { kind: "markdown", value: lines.join("\n\n") },
      range,
    };
  }
  if (found.kind === "ref") {
    for (const p of index.scopeOf(path)) {
      const f = index.texFile(p);
      const label = f?.scan.labels.find((l) => l.name === found.named.name);
      if (!f || !label) continue;
      const [context] = labelContexts(f, [label], theoremsFor(index, path));
      return {
        contents: { kind: "markdown", value: `${context || "label"} — ${p}` },
        range,
      };
    }
  }
  return null;
}

/** The outline: sections nested by level, theorem-like environments in them. */
export function symbols(
  index: Index,
  path: string,
): lsp.DocumentSymbol[] | null {
  const file = index.texFile(path);
  if (!file) return null;
  const { scan: s, lines, text } = file;
  const theorems = theoremsFor(index, path);
  type Item = { level: number; from: number; symbol: lsp.DocumentSymbol };
  const items: Item[] = [];
  const sections = s.sections;
  // Each up to the next section at its level or above, else the file's end:
  // those still waiting for theirs, by level rising.
  const ends = sections.map(() => text.length);
  const waiting: number[] = [];
  sections.forEach((section, n) => {
    while (
      waiting.length &&
      (sections[waiting.at(-1) as number]?.level ?? 0) >= section.level
    )
      ends[waiting.pop() as number] = section.from;
    waiting.push(n);
  });
  sections.forEach((section, n) => {
    const to = ends[n] as number;
    items.push({
      level: section.level,
      from: section.from,
      symbol: {
        name: section.title || section.command,
        detail: section.command.replace(/\*$/, ""),
        kind: 3,
        range: lines.range({ from: section.from, to }),
        selectionRange: lines.range(section.titleSpan),
        children: [],
      },
    });
  });
  for (const env of s.environments as Environment[]) {
    const base = env.name.replace(/\*$/, "");
    if (!theorems.has(base)) continue;
    const first = s.labels[firstFrom(s.labels, env.from)];
    const label = first && first.to <= env.to ? first : undefined;
    items.push({
      level: 99,
      from: env.from,
      symbol: {
        name: env.title || label?.name || base,
        detail: base,
        kind: 5,
        range: lines.range(env),
        selectionRange: lines.range(env.nameSpan),
        children: [],
      },
    });
  }
  items.sort((a, b) => a.from - b.from);
  // Nest: each under the last item above it at a lower level.
  const top: lsp.DocumentSymbol[] = [];
  const stack: Item[] = [];
  for (const item of items) {
    while (stack.length && (stack.at(-1) as Item).level >= item.level)
      stack.pop();
    const parent = stack.at(-1);
    if (parent) parent.symbol.children?.push(item.symbol);
    else top.push(item.symbol);
    stack.push(item);
  }
  return top;
}

/** Semantic tokens, encoded as LSP wants. */
export function tokens(
  index: Index,
  path: string,
): { data: number[] } | null {
  const tex = index.texFile(path);
  const bib = tex ? null : index.bibFile(path);
  const file = tex ?? bib;
  if (!file) return null;
  const list = tex ? tex.scan.tokens : (bib?.bib.tokens ?? []);
  const data: number[] = [];
  let line = 0;
  let character = 0;
  for (const t of byLine(file.text, list)) {
    const start = file.lines.position(t.from);
    const deltaLine = start.line - line;
    const deltaStart = deltaLine
      ? start.character
      : start.character - character;
    data.push(
      deltaLine,
      deltaStart,
      t.to - t.from,
      TOKEN_TYPES.indexOf(t.type),
      0,
    );
    line = start.line;
    character = start.character;
  }
  return { data };
}

/**
 * Tokens (in order) cut at line breaks, a verbatim body's, say, as LSP
 * wants them.
 */
/** The first of `spans` (in order) from `at` on: a binary search. */
function firstFrom(spans: readonly { from: number }[], at: number): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((spans[mid] as { from: number }).from < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function byLine(text: string, list: readonly Token[]): Token[] {
  const out: Token[] = [];
  // The next line break, found once for the tokens before it.
  let eol = -1;
  for (const t of list) {
    let from = t.from;
    // Within the text, whatever the token says: else no line ends it.
    const end = Math.min(t.to, text.length);
    for (;;) {
      if (eol < from) {
        eol = text.indexOf("\n", from);
        if (eol < 0) eol = text.length;
      }
      if (eol >= end) break;
      const to = text[eol - 1] === "\r" ? eol - 1 : eol;
      if (to > from) out.push({ from, to, type: t.type });
      from = eol + 1;
    }
    if (end > from) out.push({ from, to: end, type: t.type });
  }
  return out;
}
