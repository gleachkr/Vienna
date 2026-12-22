// Links to the project's theorems and proof lines, in a document citing
// them (cited.ts), and what they go to. Apart, for a preview, which needs
// no more.

/** A theorem's link, or a line's of its proof. */
export const linkOf = (id: string, label?: string) =>
  `vienna:${[id, ...(label === undefined ? [] : [label])]
    .map(encodeURIComponent)
    .join("/")}`;

/** What a link goes to; null if it isn't one of linkOf's. */
export function linkedBy(
  href: string,
): { id: string; label?: string } | null {
  if (!href.startsWith("vienna:")) return null;
  try {
    const [id = "", label] = href
      .slice("vienna:".length)
      .split("/")
      .map(decodeURIComponent);
    return label === undefined ? { id } : { id, label };
  } catch {
    return null;
  }
}
