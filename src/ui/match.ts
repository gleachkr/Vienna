// Ranking for the search palette. A query matches a label when its
// characters appear in order; exact names beat prefixes, prefixes beat
// substrings, and substrings beat scattered matches. An item may also be
// found by its description, where the query starts a word, ranking below
// any substring of a label.

export function score(
  query: string,
  label: string,
  caseSensitive = false,
): number | null {
  const q = caseSensitive ? query : query.toLowerCase();
  const l = caseSensitive ? label : label.toLowerCase();
  if (!q) return 0;
  if (l === q) return 1000;
  if (l.startsWith(q)) return 800 - l.length;
  const at = l.indexOf(q);
  if (at >= 0) {
    // A match at a word boundary (after _ . / - or a space) reads as a prefix.
    const boundary = /[_./\- ]/.test(l[at - 1] ?? "");
    return (boundary ? 600 : 400) - at - l.length / 10;
  }
  let i = 0;
  let gaps = 0;
  let last = -1;
  for (let j = 0; j < l.length && i < q.length; j++) {
    if (l[j] === q[i]) {
      if (last >= 0 && j > last + 1) gaps++;
      last = j;
      i++;
    }
  }
  return i === q.length ? 200 - gaps * 10 - l.length / 10 : null;
}

/** Where a query starts a word of a description: no scattered matches. */
export function describedScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1))
    if (!/[\p{L}\p{N}]/u.test(t[at - 1] ?? "")) return 300 - at / 100;
  return null;
}

export function rank<T>(
  query: string,
  items: readonly T[],
  label: (item: T) => string,
  limit = 60,
  caseSensitive = false,
  description?: (item: T) => string | undefined,
): T[] {
  const scored: Array<{ item: T; s: number; index: number }> = [];
  items.forEach((item, index) => {
    const byLabel = score(query, label(item), caseSensitive);
    const text = description?.(item);
    const byText = text ? describedScore(query, text) : null;
    const s =
      byLabel === null
        ? byText
        : byText === null
          ? byLabel
          : Math.max(byLabel, byText);
    if (s !== null) scored.push({ item, s, index });
  });
  scored.sort((a, b) => b.s - a.s || a.index - b.index);
  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * Where a query matches a label, as the indices of the matched characters,
 * found the way `score` finds them: one run at the first substring match if
 * there is one, else the query's characters in order, each at its earliest.
 * Null when it doesn't match.
 */
export function matchedAt(
  query: string,
  label: string,
  caseSensitive = false,
): number[] | null {
  const q = caseSensitive ? query : query.toLowerCase();
  const l = caseSensitive ? label : label.toLowerCase();
  if (!q) return [];
  const at = l.indexOf(q);
  // Indices in UTF-16 units, as strings index (𝔸 is two).
  if (at >= 0) return Array.from({ length: q.length }, (_, i) => at + i);
  const found: number[] = [];
  for (let j = 0; j < l.length && found.length < q.length; j++)
    if (l[j] === q[found.length]) found.push(j);
  return found.length === q.length ? found : null;
}
