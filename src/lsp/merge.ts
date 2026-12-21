// How the proxy (proxy.ts) makes one server's answer of several: Aufbau's
// and the plugins'. Pure functions over LSP values, each for one kind of
// answer; which kind a request gets is the proxy's policy table.

import type * as lsp from "vscode-languageserver-protocol";

// ------------------------------------------------------------ capabilities

/** The capabilities the proxy asks of servers by request, merged. */
const PROVIDERS = [
  "hoverProvider",
  "signatureHelpProvider",
  "definitionProvider",
  "declarationProvider",
  "typeDefinitionProvider",
  "implementationProvider",
  "referencesProvider",
  "documentHighlightProvider",
  "documentSymbolProvider",
  "codeActionProvider",
  "renameProvider",
  "documentFormattingProvider",
  "documentRangeFormattingProvider",
  "selectionRangeProvider",
  "documentLinkProvider",
  "foldingRangeProvider",
  "workspaceSymbolProvider",
] as const;

/**
 * The capabilities of the servers together, as the editor's client sees
 * one server: the first's (Aufbau's: its sync, its commands), with each
 * feature on that any of them offers, completion's trigger characters
 * joined, and semantic tokens in one legend (`legendOf`).
 */
export function mergeCapabilities(
  first: lsp.ServerCapabilities,
  others: readonly lsp.ServerCapabilities[],
): lsp.ServerCapabilities {
  const merged: lsp.ServerCapabilities = { ...first };
  const all = [first, ...others];
  for (const key of PROVIDERS) {
    if (merged[key]) continue;
    const offered = others.find((c) => c[key])?.[key];
    if (offered)
      (merged as Record<string, unknown>)[key] =
        typeof offered === "object" ? offered : true;
  }
  const completing = all.filter((c) => c.completionProvider);
  if (completing.length) {
    const triggers = new Set(
      completing.flatMap(
        (c) => c.completionProvider?.triggerCharacters ?? [],
      ),
    );
    merged.completionProvider = {
      ...first.completionProvider,
      triggerCharacters: [...triggers],
      // Anyone's items resolved, by whoever gave them (lsp/proxy.ts).
      ...(completing.some((c) => c.completionProvider?.resolveProvider)
        ? { resolveProvider: true }
        : {}),
    };
  }
  const legend = legendOf(all);
  if (legend) merged.semanticTokensProvider = { legend, full: true };
  else delete merged.semanticTokensProvider;
  return merged;
}

/** A server's semantic tokens legend, if it gives tokens whole. */
export function tokensLegendOf(
  capabilities: lsp.ServerCapabilities | null | undefined,
): lsp.SemanticTokensLegend | null {
  const provider = capabilities?.semanticTokensProvider;
  return provider?.full && provider.legend ? provider.legend : null;
}

/** Every server's token types and modifiers, in one legend; null if none. */
export function legendOf(
  all: readonly lsp.ServerCapabilities[],
): lsp.SemanticTokensLegend | null {
  const legends = all.map(tokensLegendOf).filter((l) => l !== null);
  if (!legends.length) return null;
  const types: string[] = [];
  const modifiers: string[] = [];
  for (const legend of legends) {
    for (const t of legend.tokenTypes) if (!types.includes(t)) types.push(t);
    for (const m of legend.tokenModifiers)
      if (!modifiers.includes(m)) modifiers.push(m);
  }
  return { tokenTypes: types, tokenModifiers: modifiers };
}

/** Tokens in one server's legend, renumbered for another (`legendOf`'s). */
export function remapTokens(
  data: readonly number[],
  from: lsp.SemanticTokensLegend,
  to: lsp.SemanticTokensLegend,
): number[] {
  const types = from.tokenTypes.map((t) => to.tokenTypes.indexOf(t));
  const bits = from.tokenModifiers.map((m) => to.tokenModifiers.indexOf(m));
  const out = data.slice();
  for (let i = 0; i + 4 < out.length; i += 5) {
    out[i + 3] = types[out[i + 3] as number] ?? 0;
    let mask = 0;
    const was = out[i + 4] as number;
    bits.forEach((bit, j) => {
      if (bit >= 0 && was & (1 << j)) mask |= 1 << bit;
    });
    out[i + 4] = mask;
  }
  return out;
}

// ------------------------------------------------------------------ hover

const MARKDOWN_SPECIAL = /[\\`*_{}[\]()#+\-.!<>|~]/g;

/** A hover's contents, as Markdown. */
function markdownOf(contents: lsp.Hover["contents"]): string {
  const one = (part: lsp.MarkedString | lsp.MarkupContent): string => {
    if (typeof part === "string") return part;
    if ("kind" in part)
      return part.kind === "markdown"
        ? part.value
        : part.value.replace(MARKDOWN_SPECIAL, "\\$&");
    return `\`\`\`${part.language}\n${part.value}\n\`\`\``;
  };
  return Array.isArray(contents)
    ? contents.map(one).join("\n\n")
    : one(contents);
}

/** Several servers' hovers as one: each in turn, ruled apart. */
export function mergeHovers(hovers: readonly lsp.Hover[]): lsp.Hover | null {
  if (hovers.length <= 1) return hovers[0] ?? null;
  const range = hovers.find((h) => h.range)?.range;
  return {
    contents: {
      kind: "markdown",
      value: hovers.map((h) => markdownOf(h.contents)).join("\n\n---\n\n"),
    },
    ...(range ? { range } : {}),
  };
}

// -------------------------------------------------------------- locations

/**
 * Locations, links made locations: lsp-client reads a location's `uri` and
 * `range` only (some servers answer with links unasked: Tinymist).
 */
export function asLocations(result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const one = (item: unknown) =>
    item && typeof item === "object" && "targetUri" in item
      ? {
          uri: (item as lsp.LocationLink).targetUri,
          range: (item as lsp.LocationLink).targetSelectionRange,
        }
      : item;
  return Array.isArray(result) ? result.map(one) : one(result);
}

/** Several servers' locations, in order, each once. */
export function joinLocations(results: readonly unknown[]): lsp.Location[] {
  const out: lsp.Location[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    const list = asLocations(result);
    for (const location of (Array.isArray(list)
      ? list
      : list
        ? [list]
        : []) as lsp.Location[]) {
      const key = JSON.stringify([location.uri, location.range]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(location);
    }
  }
  return out;
}

// ------------------------------------------------------------- completion

/** One server's completions, and whose they are. */
export interface SourcedCompletions<By = unknown> {
  /** Null for Aufbau's own. */
  source: string | null;
  result: lsp.CompletionList | lsp.CompletionItem[] | null;
  /** The server, for its items' `origins`. */
  by?: By;
}

/** An item merged, as its server gave it, and that server. */
export interface CompletionOrigin<By = unknown> {
  by: By | undefined;
  item: lsp.CompletionItem;
}

/** The characters of a name, as the word before the caret is found. */
const WORD_BEFORE = /[\p{L}\p{N}_']*$/u;

const escapeSnippet = (text: string) => text.replace(/[$}\\]/g, "\\$&");

/**
 * Several servers' completions as one list, and whose each item is (null
 * for Aufbau's). One server's alone are passed on as they are. Together,
 * every item is given one range, since lsp-client replaces one range for
 * the whole list (its first item's): from the earliest start among them
 * to the caret, an item that starts later carrying the text between in
 * its edit and its filter text. `line` is the text of the caret's line.
 */
export function mergeCompletions<By>(
  answers: readonly SourcedCompletions<By>[],
  position: lsp.Position,
  line: string,
): {
  result: lsp.CompletionList | null;
  sources: (string | null)[];
  /** Each item's, in the same order. */
  origins: CompletionOrigin<By>[];
} {
  const lists = answers
    .map(({ source, result, by }) => ({
      source,
      by,
      list: Array.isArray(result)
        ? ({ isIncomplete: false, items: result } as lsp.CompletionList)
        : result,
    }))
    .filter((a) => a.list?.items.length) as Array<{
    source: string | null;
    by: By | undefined;
    list: lsp.CompletionList;
  }>;
  if (!lists.length) return { result: null, sources: [], origins: [] };
  const { character } = position;
  if (lists.length === 1) {
    const [{ source, by, list }] = lists as [(typeof lists)[number]];
    return {
      result: list,
      sources: list.items.map(() => source),
      origins: list.items.map((item) => ({ by, item })),
    };
  }
  const word =
    character - (WORD_BEFORE.exec(line.slice(0, character))?.[0].length ?? 0);
  const placed = lists.flatMap(({ source, by, list }) =>
    list.items.map((item) => {
      const edit = item.textEdit;
      const defaultRange = list.itemDefaults?.editRange;
      const range = edit
        ? "range" in edit
          ? edit.range
          : edit.insert
        : defaultRange
          ? "insert" in defaultRange
            ? defaultRange.insert
            : defaultRange
          : null;
      const start = range ? Math.min(range.start.character, character) : word;
      const format =
        item.insertTextFormat ?? list.itemDefaults?.insertTextFormat;
      const commit =
        item.commitCharacters ?? list.itemDefaults?.commitCharacters;
      return {
        source,
        by,
        original: item,
        item: {
          ...item,
          ...(format !== undefined ? { insertTextFormat: format } : {}),
          ...(commit ? { commitCharacters: commit } : {}),
        },
        start,
      };
    }),
  );
  const from = Math.min(...placed.map((p) => p.start));
  const at = (column: number) => ({ line: position.line, character: column });
  const items = placed.map(({ item, start }) => {
    const before = line.slice(from, start);
    const text =
      item.textEdit?.newText ??
      item.textEditText ??
      item.insertText ??
      item.label;
    const { insertText: _, textEditText: __, ...rest } = item;
    return {
      ...rest,
      filterText: before + (item.filterText ?? item.label),
      textEdit: {
        newText:
          (item.insertTextFormat === 2 ? escapeSnippet(before) : before) +
          text,
        range: { start: at(from), end: at(character) },
      },
    } as lsp.CompletionItem;
  });
  return {
    result: {
      isIncomplete: lists.some((l) => l.list.isIncomplete),
      items,
    },
    sources: placed.map((p) => p.source),
    origins: placed.map((p) => ({ by: p.by, item: p.original })),
  };
}
