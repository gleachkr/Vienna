// A quick index of the names a project declares, for the search palette.
// It reads declarations straight from the text, so it is instant and works
// before the language server has analysed anything.

export type SymbolKind =
  | "theorem"
  | "axiom"
  | "def"
  | "term"
  | "sort"
  | "lemma";

export interface ProjectSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  /** Offset of the name in the file. */
  offset: number;
  /** For theorems: where its proof block starts, if a proof file has one. */
  proof?: { path: string; offset: number };
}

const MM0_DECL =
  /^[ \t]*(?:(?:pure|strict|provable|free|local)\s+)*(theorem|axiom|def|term|sort)\s+([A-Za-z_][\w.'-]*)/gm;
const AUF_LEMMA = /^lemma\s+([A-Za-z_][\w.'-]*)/gm;
const AUF_BLOCK =
  /^([A-Za-z_][\w.'-]*)[ \t]*(?:--[^\n]*)?\r?\n[ \t]*-{3,}[ \t]*$/gm;

function mm0Symbols(path: string, text: string): ProjectSymbol[] {
  const out: ProjectSymbol[] = [];
  for (const match of text.matchAll(MM0_DECL)) {
    const name = match[2] as string;
    const offset = (match.index ?? 0) + match[0].length - name.length;
    out.push({ name, kind: match[1] as SymbolKind, path, offset });
  }
  return out;
}

function aufSymbols(
  path: string,
  text: string,
): {
  lemmas: ProjectSymbol[];
  proofs: Map<string, number>;
} {
  const lemmas: ProjectSymbol[] = [];
  for (const match of text.matchAll(AUF_LEMMA)) {
    const name = match[1] as string;
    lemmas.push({
      name,
      kind: "lemma",
      path,
      // Where the name starts, however much space comes before it.
      offset: (match.index ?? 0) + match[0].length - name.length,
    });
  }
  const proofs = new Map<string, number>();
  for (const match of text.matchAll(AUF_BLOCK)) {
    const name = match[1] as string;
    if (name !== "lemma" && !proofs.has(name))
      proofs.set(name, match.index ?? 0);
  }
  return { lemmas, proofs };
}

/**
 * Index a whole project. A theorem's proof is looked for in the `.auf`
 * file paired with its `.mm0` file.
 */
export function indexProject(
  files: ReadonlyArray<{ path: string; text: string }>,
): ProjectSymbol[] {
  const texts = new Map(files.map((f) => [f.path, f.text]));
  const out: ProjectSymbol[] = [];
  const proofCache = new Map<string, Map<string, number>>();
  for (const { path, text } of files) {
    if (path.endsWith(".auf")) {
      const { lemmas, proofs } = aufSymbols(path, text);
      out.push(...lemmas);
      proofCache.set(path, proofs);
    }
  }
  for (const { path, text } of files) {
    if (!path.endsWith(".mm0")) continue;
    const proofPath = path.replace(/\.mm0$/, ".auf");
    const proofs = texts.has(proofPath)
      ? proofCache.get(proofPath)
      : undefined;
    for (const symbol of mm0Symbols(path, text)) {
      const offset =
        symbol.kind === "theorem" || symbol.kind === "def"
          ? proofs?.get(symbol.name)
          : undefined;
      if (offset !== undefined) symbol.proof = { path: proofPath, offset };
      out.push(symbol);
    }
  }
  return out;
}
