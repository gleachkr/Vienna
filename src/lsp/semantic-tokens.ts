// LSP semantic tokens (`textDocument/semanticTokens/full`), as a plugin
// gives them, read into spans of the text they're about: each with the
// classes the editor styles it by. The plugin names each token's type and
// modifiers (its legend); Vienna decides how each looks (style.css,
// `.cm-sem-*`), so a name Vienna doesn't style is simply plain.

import type { Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";

export interface TokenSpan {
  from: number;
  to: number;
  /** `cm-sem-<type>`, and `cm-sem-<modifier>` for each modifier. */
  classes: string;
}

/** Semantic tokens for a text: `doc`, as it was when they were asked. */
export interface Tokens {
  doc: Text;
  spans: readonly TokenSpan[];
}

const className = (name: string) =>
  `cm-sem-${name.replace(/[^A-Za-z0-9-]/g, "-")}`;

/**
 * The spans the relative-encoded `data` (five numbers a token: line and
 * start, each from the token before, length, type, modifier bits) mark
 * in `doc`. Positions are in UTF-16, as CodeMirror's are; a token past its
 * line's end is cut there, one off the text dropped.
 */
export function decodeTokens(
  doc: Text,
  data: ArrayLike<number>,
  legend: lsp.SemanticTokensLegend,
): TokenSpan[] {
  const types = legend.tokenTypes.map(className);
  const modifiers = legend.tokenModifiers.map(className);
  const classesOf = new Map<number, string>();
  const spans: TokenSpan[] = [];
  let line = 0;
  let start = 0;
  let last = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const dLine = data[i] as number;
    line += dLine;
    start = dLine ? (data[i + 1] as number) : start + (data[i + 1] as number);
    if (line >= doc.lines) break;
    const text = doc.line(line + 1);
    const from = text.from + start;
    const to = Math.min(from + (data[i + 2] as number), text.to);
    if (from >= to || from < last) continue;
    const type = data[i + 3] as number;
    const bits = data[i + 4] as number;
    const key = type * 2 ** 16 + bits;
    let classes = classesOf.get(key);
    if (classes === undefined) {
      const names = [types[type] ?? ""];
      for (let m = 0; m < modifiers.length; m++)
        if (bits & (1 << m)) names.push(modifiers[m] as string);
      classes = names.filter(Boolean).join(" ");
      classesOf.set(key, classes);
    }
    if (!classes) continue;
    spans.push({ from, to, classes });
    last = to;
  }
  return spans;
}
