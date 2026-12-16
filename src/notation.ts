// The notation a project's theories declare, read from their text (at the
// start of a line or after another statement's `;`): the
// tokens of `infixl`, `infixr`, `prefix` and `notation` declarations, each
// with the term it spells. Used to offer a project's own symbols first,
// ahead of the general table in unicode.ts.

export interface Notation {
  token: string;
  term: string;
  kind: "infixl" | "infixr" | "prefix" | "notation";
}

const SIMPLE =
  /(?:^|;)[ \t]*(infixl|infixr|prefix)[ \t]+([\w.'-]+)[ \t]*:[ \t]*\$([^$]+)\$/gm;
const NOTATION = /(?:^|;)[ \t]*notation[ \t]+([\w.'-]+)[^;=]*=([^;]*);/gm;
const TOKEN = /\(\s*\$([^$]+)\$\s*:/g;

export function notationsIn(text: string): Notation[] {
  const out: Notation[] = [];
  for (const m of text.matchAll(SIMPLE)) {
    out.push({
      kind: m[1] as Notation["kind"],
      term: m[2] as string,
      token: (m[3] as string).trim(),
    });
  }
  for (const m of text.matchAll(NOTATION)) {
    for (const t of (m[2] as string).matchAll(TOKEN)) {
      out.push({
        kind: "notation",
        term: m[1] as string,
        token: (t[1] as string).trim(),
      });
    }
  }
  return out;
}

/** Each token once, in first-declared order. */
export function projectNotations(texts: Iterable<string>): Notation[] {
  const seen = new Set<string>();
  const out: Notation[] = [];
  for (const text of texts) {
    for (const n of notationsIn(text)) {
      const key = `${n.token} ${n.term}`;
      if (n.token && !seen.has(key)) {
        seen.add(key);
        out.push(n);
      }
    }
  }
  return out;
}

/** Whether a token uses characters beyond ASCII (→ rather than ->). */
export const isUnicode = (token: string) =>
  [...token].some((c) => (c.codePointAt(0) ?? 0) > 0x7f);
