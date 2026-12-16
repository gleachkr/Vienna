// Small pieces of wording used all over.

/** "1 file", "3 files". */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** An error's message, or whatever was thrown, as text. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The last part of a path: `lemmas.auf` for `theory/lemmas.auf`. */
export function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}
