// The LaTeX plugin's reading of the project, apart from the engine: which
// .tex files are documents (those with a \documentclass), what each
// includes, how the engine sees a document's files, which of the files it
// missed are worth fetching, and its diagnostics in LSP's terms.
//
// TeX reads files against the folder it runs in, which latexmk and the
// rest make the document's own: `\input{sections/one}` in paper/main.tex
// is paper/sections/one.tex. The engine runs at its file system's root, so
// a document's files are given to it relative to the document's folder:
// every project file, those outside it named with `..`
// (`\input{../shared/macros}`), which the engine reads as named.

import type * as lsp from "vscode-languageserver-protocol";
import { joinLog } from "./synctex";

/** A file's path from the project root: `paper/main.tex`. */
export function pathOf(uri: string, root: string): string | null {
  if (!uri.startsWith(root)) return null;
  return uri.slice(root.length).split("/").map(decodeURIComponent).join("/");
}

/** The URI of a project path, as Vienna writes URIs. */
export function uriOf(path: string, root: string): string {
  return root + path.split("/").map(encodeURIComponent).join("/");
}

export const isTex = (path: string) => path.endsWith(".tex");

/** The folder a path is in, `` at the root, else ending in `/`. */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash + 1);
}

/** `name` read against `folder` (`` or ending in `/`); null if it leaves the project. */
export function resolve(folder: string, name: string): string | null {
  const parts = folder.split("/").filter(Boolean);
  for (const part of name.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** The text without its comments (`%` to the line's end, `\%` kept). */
export function withoutComments(text: string): string {
  return text.replace(/(^|[^\\])%.*$/gm, "$1");
}

const DOCUMENT_CLASS = /\\documentclass\s*(\[[^\]]*\])?\s*\{/;
const INPUT = /\\(?:input|include|subfile)\s*\{([^}\n]+)\}/g;

/** Whether a .tex file is a document of its own. */
export const isDocument = (text: string) =>
  DOCUMENT_CLASS.test(withoutComments(text));

/** The project paths of the .tex files a file brings in, read against `folder`. */
export function inputsOf(text: string, folder: string): string[] {
  const out: string[] = [];
  for (const m of withoutComments(text).matchAll(INPUT)) {
    const name = (m[1] as string).trim();
    const path = resolve(folder, /\.\w+$/.test(name) ? name : `${name}.tex`);
    if (path) out.push(path);
  }
  return out;
}

// A file may name its document in a comment, as TeXShop, TeXstudio and
// LaTeX Workshop read it: `% !TeX root = ../main.tex` (the name read
// against the file's folder, `.tex` added if it has no extension). It
// belongs to that document then, whether or not the document inputs it,
// and before any other that does; with a \documentclass of its own (the
// subfiles package's), it isn't a document itself.
const ROOT = /^[ \t]*%[ \t]*!\s*TeX[ \t]+root[ \t]*=[ \t]*(.*?)[ \t]*$/im;

/** A file's root comment: the name it gives, and where that is. */
export function rootComment(
  text: string,
): { name: string; from: number; to: number } | null {
  const m = ROOT.exec(text);
  if (!m?.[1]) return null;
  const from = m.index + m[0].lastIndexOf(m[1]);
  return { name: m[1], from, to: from + m[1].length };
}

/** The project path a root comment names, read against the file's folder. */
function rootNamed(path: string, text: string): string | null {
  const comment = rootComment(text);
  if (!comment) return null;
  const name = /\.\w+$/.test(comment.name)
    ? comment.name
    : `${comment.name}.tex`;
  return resolve(folderOf(path), name);
}

/**
 * The files that name another as their document, each with that document:
 * followed through files that name another in turn, to one with a
 * \documentclass. A comment naming no such file is passed over.
 */
export function rootsOf(
  texts: ReadonlyMap<string, string>,
): Map<string, string> {
  const named = new Map<string, string>();
  for (const [path, text] of texts) {
    if (!isTex(path)) continue;
    const root = rootNamed(path, text);
    if (root && root !== path) named.set(path, root);
  }
  const out = new Map<string, string>();
  for (const path of named.keys()) {
    let at: string | undefined = path;
    for (let hops = 0; at && named.has(at) && hops < 8; hops++)
      at = named.get(at);
    if (
      at &&
      at !== path &&
      !named.has(at) &&
      isDocument(texts.get(at) ?? "")
    )
      out.set(path, at);
  }
  return out;
}

/** What's wrong with a file's root comment, if anything, in words. */
export function rootProblem(
  path: string,
  text: string,
  texts: ReadonlyMap<string, string>,
): { message: string; from: number; to: number } | null {
  const comment = rootComment(text);
  const named = rootNamed(path, text);
  if (!comment) return null;
  const at = { from: comment.from, to: comment.to };
  if (!named || !texts.has(named))
    return { ...at, message: `There's no ${comment.name} in the project.` };
  if (named !== path && !rootsOf(texts).has(path))
    return {
      ...at,
      message: `${comment.name} isn't a document: it has no \\documentclass.`,
    };
  return null;
}

/**
 * The documents, each with the .tex files it reaches, itself first: those
 * it inputs, read against its folder wherever written, those naming it as
 * their document (and what they input).
 */
export function documentsOf(
  texts: ReadonlyMap<string, string>,
  roots: ReadonlyMap<string, string> = rootsOf(texts),
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [path, text] of texts) {
    if (!isTex(path) || !isDocument(text) || roots.has(path)) continue;
    const folder = folderOf(path);
    const reached = new Set([path]);
    for (const [file, root] of roots) if (root === path) reached.add(file);
    const todo = [...reached];
    for (let p = todo.pop(); p !== undefined; p = todo.pop())
      for (const q of inputsOf(texts.get(p) ?? "", folder))
        if (!reached.has(q) && texts.has(q)) {
          reached.add(q);
          todo.push(q);
        }
    out.set(path, reached);
  }
  return out;
}

/**
 * The document to show for the file at the caret: the one it names as its
 * document, else one that reaches it, else the one document there is;
 * null if that's no one.
 */
export function documentFor(
  documents: ReadonlyMap<string, ReadonlySet<string>>,
  file: string | null,
  roots: ReadonlyMap<string, string> = new Map(),
): string | null {
  const named = file ? roots.get(file) : undefined;
  if (named && documents.has(named)) return named;
  if (file)
    for (const [document, reached] of documents)
      if (reached.has(file)) return document;
  return documents.size === 1 ? ([...documents.keys()][0] ?? null) : null;
}

/** A project file as the engine names it: relative to the document's folder. */
export function engineName(document: string, path: string): string {
  const from = folderOf(document).split("/").filter(Boolean);
  const to = path.split("/");
  let shared = 0;
  while (
    shared < from.length &&
    shared < to.length - 1 &&
    from[shared] === to[shared]
  )
    shared++;
  return [...from.slice(shared).map(() => ".."), ...to.slice(shared)].join(
    "/",
  );
}

/** Files whose change may change any document, wherever they are. */
export const isTexInput = (path: string) =>
  /\.(tex|bib|sty|cls|bst|bbx|cbx|lbx|def|cfg|clo|fd|ldf)$/.test(path);

/** The engine's name for a file, as a project path. */
export function projectPath(document: string, name: string): string | null {
  return resolve(folderOf(document), name);
}

/** The engine's own files, which a compile writes: never fetched. */
const OUTPUT =
  /\.(aux|bbl|blg|log|out|toc|lof|lot|nav|snm|vrb|bcf|run\.xml|idx|ind|ilg|synctex(\.gz)?|xdv|pdf)$/;

/**
 * Of the files a compile missed, those that may be the project's. The engine
 * records each name it tried, with every suffix it tried after it
 * (`hyperref.cfg`, then `hyperref.cfg.sty`, …; `figure.png`, then
 * `figure.png.AI.tex`, …): only the name tried first is meant, but for
 * `\input{x}`, tried as `x` and then `x.tex`, it's the second. A name without an extension is a probe (`cmr10`), as are the
 * font lookups' (`name:0-0-GID`, `name/rsrc`), and the compile's own
 * outputs come later.
 */
export function wantedOf(missing: readonly string[]): string[] {
  const all = new Set(missing);
  return missing.filter((name) => {
    if (!/\.[\w-]+$/.test(name) || OUTPUT.test(name)) return false;
    if (name.includes(":") || /\/rsrc(\.\w+)?$/.test(name)) return false;
    // Tried after a shorter name: a suffix tried on it (`x.png.AI.tex`).
    const tried = [...name.matchAll(/\./g)]
      .map((m) => name.slice(0, m.index))
      .filter((prefix) => all.has(prefix));
    if (!tried.length) return true;
    // But `\input{x}`'s second try, `x.tex`, is meant.
    return (
      tried.length === 1 &&
      tried[0] === name.slice(0, -4) &&
      !/\./.test(tried[0]) &&
      name.endsWith(".tex")
    );
  });
}

const NEEDED: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/File `([^']+)' not found/, (m) => m[1] as string],
  // A font without its metrics: `\x=stmary10 at 10pt`, or NFSS's
  // `T1/cmr/bx/n/10=ecbx1000`. XeTeX says "file or installed font".
  [
    /Font \\?[^=\s]+=([^\s:]+)\S*(?: at \S+)? not loadable: Metric \(TFM\) file(?: or installed font)? not found/,
    (m) => `${m[1]}.tfm`,
  ],
  // A font family without its definitions: `U/stmry/m/n` wants ustmry.fd.
  [
    /Font shape `([^/']+)\/([^/']+)\/[^']*' undefined/,
    (m) => `${(m[1] as string).toLowerCase()}${m[2]}.fd`,
  ],
];

/** Names a project's own files have, not TeX Live's: never asked for there. */
const PROJECT_KIND = /\.(tex|bib|png|jpe?g|pdf|eps|svg)$/i;

/**
 * The files a compile's diagnostics (and log) say it needed and didn't
 * have: worth fetching from TeX Live. Not every file it missed: it looks
 * for files it can do without (`hyperref.cfg`), which the bundle leaves out
 * on purpose, and a later TeX Live's copy may not suit it. Nor a .tex file
 * or an image the project's own files asked for (`\input{chapter3}`): the
 * project's, missing, and its name isn't TeX Live's business. TeX wraps
 * its log at 79 columns, so lines are joined first.
 */
export function neededOf(
  diagnostics: readonly TexDiagnostic[],
  log = "",
  ours: (file: string) => boolean = () => false,
): string[] {
  const out = new Set<string>();
  const find = (text: string, mine: boolean) => {
    for (const [pattern, name] of NEEDED) {
      const m = text.replace(/\n/g, "").match(pattern);
      if (!m) continue;
      const found = name(m);
      if (!(mine && PROJECT_KIND.test(found))) out.add(found);
    }
  };
  for (const { message, file } of diagnostics)
    find(message, file === null || ours(file));
  // Font shapes substituted are only warned of in the log.
  for (const m of joinLog(log).matchAll(/Font shape `[^']*' undefined/g))
    find(m[0], false);
  return [...out];
}

/** A diagnostic as the engine gives it (glyphtex-engine's `Diagnostic`). */
export interface TexDiagnostic {
  severity: "error" | "warning" | "info";
  file: string | null;
  line: number | null;
  message: string;
  package: string | null;
}

/** The range of a line's text, leading space aside. */
function lineRange(text: string | undefined, line: number): lsp.Range {
  const content = text?.split("\n")[line] ?? "";
  const start = content.length - content.trimStart().length;
  return {
    start: { line, character: start },
    end: { line, character: Math.max(start, content.trimEnd().length) },
  };
}

/**
 * A compile's diagnostics, by project path. Those in files of the
 * document's go there, at their line; an error in a file of TeX's own (a
 * package) or at no line goes on the document's first line, naming the
 * file; warnings from packages' own files are left out.
 */
export function diagnosticsOf(
  diagnostics: readonly TexDiagnostic[],
  document: string,
  textOf: (path: string) => string | undefined,
): Map<string, lsp.Diagnostic[]> {
  const out = new Map<string, lsp.Diagnostic[]>();
  const add = (path: string, diagnostic: lsp.Diagnostic) =>
    out.set(path, [...(out.get(path) ?? []), diagnostic]);
  for (const d of diagnostics) {
    if (d.severity === "info") continue;
    const severity = d.severity === "error" ? 1 : 2;
    const path = d.file === null ? document : projectPath(document, d.file);
    const text = path ? textOf(path) : undefined;
    if (path && text !== undefined && d.line !== null) {
      add(path, {
        range: lineRange(text, Math.max(0, d.line - 1)),
        severity,
        source: "LaTeX",
        message: d.message,
      });
      continue;
    }
    if (severity === 2 && d.file !== null) continue;
    const where = d.file && path !== document ? `${d.file}: ` : "";
    add(document, {
      range: lineRange(textOf(document), 0),
      severity,
      source: "LaTeX",
      message: where + d.message,
    });
  }
  return out;
}
