// Small pieces of wording used all over.

/** "1 file", "3 files". */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Bytes as megabytes, to a tenth: `12.3 MB`, or `12.3` without the unit. */
export function megabytes(bytes: number, unit = true): string {
  const mb = (bytes / 1e6).toFixed(1);
  return unit ? `${mb} MB` : mb;
}

/** An error's message, or whatever was thrown, as text. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  // An error a language server answered: `{ code, message }`.
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

/** The last part of a path: `lemmas.auf` for `theory/lemmas.auf`. */
export function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}
