// The declarations of the file on screen, from the server's documentSymbol,
// for the sidebar's outline and the palette's `@` mode. Kept per file and
// reloaded when the text changes; until the new outline arrives the old one
// stands, so the sidebar doesn't flicker while you type.

import type { LSPClient } from "@codemirror/lsp-client";
import type { Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";

export interface OutlineSymbol {
  name: string;
  /** What the server calls it: theorem, axiom, term, sort, lemma, def… */
  detail: string;
  /** The whole declaration (a theorem's proof block, say). */
  range: lsp.Range;
  /** Just the name. */
  selection: lsp.Range;
}

type Item = lsp.DocumentSymbol | lsp.SymbolInformation;

export function flatten(items: readonly Item[]): OutlineSymbol[] {
  const out: OutlineSymbol[] = [];
  const walk = (list: readonly Item[]) => {
    for (const item of list) {
      if ("selectionRange" in item) {
        out.push({
          name: item.name,
          detail: item.detail ?? "",
          range: item.range,
          selection: item.selectionRange,
        });
        if (item.children) walk(item.children);
      } else {
        const range = item.location.range;
        out.push({ name: item.name, detail: "", range, selection: range });
      }
    }
  };
  walk(items);
  return out;
}

/** The innermost declaration containing a (0-based) line. */
export function symbolAtLine(
  symbols: readonly OutlineSymbol[],
  line: number,
): number {
  let found = -1;
  symbols.forEach((symbol, index) => {
    if (symbol.range.start.line <= line && line <= symbol.range.end.line) {
      // Later entries are nested or later starting: prefer them.
      if (
        found < 0 ||
        symbol.range.start.line >=
          (symbols[found] as OutlineSymbol).range.start.line
      ) {
        found = index;
      }
    }
  });
  return found;
}

export class OutlineSource {
  private entries = new Map<
    string,
    { doc: Text; symbols: OutlineSymbol[] }
  >();
  private loading = new Map<string, Text>();

  constructor(
    /** Who gives the outline of a file, if anyone. */
    private client: (uri: string) => LSPClient | null,
    private loaded: (uri: string) => void,
  ) {}

  /**
   * The outline of `uri`, which may lag the text `doc` by an edit or two.
   * Null until one has loaded. Starts a reload if `doc` is newer.
   */
  get(uri: string, doc: Text): OutlineSymbol[] | null {
    const entry = this.entries.get(uri);
    if (entry?.doc !== doc && this.loading.get(uri) !== doc)
      void this.load(uri, doc);
    return entry?.symbols ?? null;
  }

  private async load(uri: string, doc: Text): Promise<void> {
    const client = this.client(uri);
    if (!client?.connected) return;
    this.loading.set(uri, doc);
    client.sync();
    let result: Item[] | null = null;
    try {
      result = await client.request<lsp.DocumentSymbolParams, Item[] | null>(
        "textDocument/documentSymbol",
        { textDocument: { uri } },
      );
    } catch {
      result = null;
    }
    if (this.loading.get(uri) !== doc) return; // a newer load is under way
    this.loading.delete(uri);
    this.entries.set(uri, { doc, symbols: flatten(result ?? []) });
    this.loaded(uri);
  }
}
