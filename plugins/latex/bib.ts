// A .bib file read for citations: each entry's key and where it is, with
// the fields worth showing (author, title, year), and the highlighting.
// Not BibTeX's own reading: @string macros aren't expanded, and a field's
// value is its text with braces and quotes dropped.

import type { Named, Span, Token } from "./scan";

export interface BibEntry extends Named {
  /** `article`, `book`, … lowercased. */
  type: string;
  fields: Record<string, string>;
  /** The whole entry, `@` to its closer. */
  span: Span;
}

export interface Bib {
  entries: BibEntry[];
  /** In order; a string's may run over lines. */
  tokens: Token[];
}

/**
 * A value's end: a `{…}` (or `(…)`) group, a `"…"` string, or a bare word,
 * which stops at the entry's `closer` too.
 */
function valueEnd(text: string, at: number, closer = "}"): number {
  const open = text[at];
  if (open === "{" || open === "(") {
    const close = open === "{" ? "}" : ")";
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === open) depth++;
      else if (text[i] === close && --depth === 0) return i + 1;
    }
    return text.length;
  }
  if (text[at] === '"') {
    let depth = 0;
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      else if (text[i] === '"' && depth === 0) return i + 1;
    }
    return text.length;
  }
  let i = at;
  while (
    i < text.length &&
    text[i] !== closer &&
    /[^,}\s#]/.test(text[i] as string)
  )
    i++;
  return i;
}

/**
 * Past the comma after a field that can't be read, from `at`; -1 if the
 * entry closes first (or another seems to start).
 */
function nextField(text: string, at: number, closer: string): number {
  for (let i = at; i < text.length; ) {
    const c = text[i];
    if (c === ",") return i + 1;
    if (c === closer || c === "@") return -1;
    i = c === "{" || c === '"' ? valueEnd(text, i, closer) : i + 1;
  }
  return -1;
}

/** A value as text: delimiters and inner braces dropped, space tidied. */
function valueText(raw: string): string {
  return raw
    .replace(/^[{"]|[}"]$/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function readBib(text: string): Bib {
  const entries: BibEntry[] = [];
  const tokens: Token[] = [];
  const at = /@([a-zA-Z]+)\s*([{(])/g;
  for (let m = at.exec(text); m; m = at.exec(text)) {
    const type = (m[1] as string).toLowerCase();
    const closer = m[2] === "(" ? ")" : "}";
    const start = m.index;
    tokens.push({
      from: start,
      to: start + 1 + (m[1] as string).length,
      type: "keyword",
    });
    let i = m.index + m[0].length;
    if (type === "comment" || type === "string" || type === "preamble") {
      const end = valueEnd(text, i - 1);
      at.lastIndex = Math.max(end, i);
      continue;
    }
    // The key, up to its comma, or the closer of an entry without fields.
    const keyMatch = /^\s*([^,\s{}()]+)\s*(?=[,})])/.exec(text.slice(i));
    if (!keyMatch) continue;
    const name = keyMatch[1] as string;
    const keyFrom = i + keyMatch[0].indexOf(name);
    tokens.push({ from: keyFrom, to: keyFrom + name.length, type: "label" });
    i += keyMatch[0].length;
    if (text[i] === ",") i++;
    const fields: Record<string, string> = {};
    // Fields: `name = value`, values joined by `#`, up to the entry's closer.
    // Names as biblatex's may be: `author+an`, `date:short`.
    while (text[i] !== closer) {
      const field = /^\s*([a-zA-Z][\w+:.-]*)\s*=\s*/.exec(text.slice(i));
      if (!field) {
        const next = nextField(text, i, closer);
        if (next < 0) break;
        i = next;
        continue;
      }
      const fieldName = (field[1] as string).toLowerCase();
      const nameFrom = i + field[0].indexOf(field[1] as string);
      tokens.push({
        from: nameFrom,
        to: nameFrom + (field[1] as string).length,
        type: "macro",
      });
      i += field[0].length;
      let value = "";
      for (;;) {
        const end = valueEnd(text, i, closer);
        if (end > i && (text[i] === "{" || text[i] === '"'))
          tokens.push({ from: i, to: end, type: "string" });
        value += text.slice(i, end);
        i = end;
        const hash = /^\s*#\s*/.exec(text.slice(i));
        if (!hash) break;
        i += hash[0].length;
      }
      fields[fieldName] = valueText(value);
      const comma = /^\s*,/.exec(text.slice(i));
      if (!comma) break;
      i += comma[0].length;
    }
    const close = /^\s*[})]/.exec(text.slice(i));
    const end = close ? i + close[0].length : i;
    entries.push({
      name,
      from: keyFrom,
      to: keyFrom + name.length,
      type,
      fields,
      span: { from: start, to: end },
    });
    at.lastIndex = end;
  }
  return { entries, tokens };
}
