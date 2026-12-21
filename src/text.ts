// Small pieces of wording used all over.

import { i18n } from "./i18n";

/** A number to a tenth, as the language writes it: `12.3`, `12,3`. */
export function tenths(n: number): string {
  return new Intl.NumberFormat(i18n.locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    useGrouping: false,
  }).format(n);
}

/** Bytes as megabytes, to a tenth: `12.3 MB`, or `12.3` without the unit. */
export function megabytes(bytes: number, unit = true): string {
  const mb = tenths(bytes / 1e6);
  return unit
    ? i18n.t("{size} MB", { size: mb }, { comment: "Megabytes." })
    : mb;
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
