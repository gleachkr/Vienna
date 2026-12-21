// Which languages Vienna speaks, and which one a person gets: the one they
// chose in Settings (settings.ts), or else the first of their browser's
// languages that Vienna has, or else English. As Carnap's
// src/worker/i18n/locales.ts, less the server.

/**
 * The locales there are catalogs for. `en-XA` is the generated
 * pseudolocale, every message accented and lengthened, to show what isn't
 * translated and where longer text overflows: never offered, but taken if
 * stored (as tests do).
 */
export const SUPPORTED_LOCALES = ["en", "de", "en-XA"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = "en";

export const PSEUDO_LOCALE = "en-XA" satisfies SupportedLocale;

/** The languages Settings offers: every one but the pseudolocale. */
export const SELECTABLE_LOCALES: readonly SupportedLocale[] =
  SUPPORTED_LOCALES.filter((locale) => locale !== PSEUDO_LOCALE);

/** Each language named in itself, so a reader can find their own. */
export const LOCALE_NAMES: Record<SupportedLocale, string> = {
  de: "Deutsch",
  en: "English",
  "en-XA": "Pseudolocale",
};

export function isSupportedLocale(value: string): value is SupportedLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * The locale closest to `tag`, or null: an exact match, else its primary
 * subtag (`de-AT` is German). Case doesn't matter, by BCP 47.
 */
export function matchSupportedLocale(tag: string): SupportedLocale | null {
  const wanted = tag.trim().toLowerCase();
  if (!wanted) return null;
  const exact = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === wanted);
  if (exact) return exact;
  const primary = wanted.split("-")[0] ?? "";
  return SELECTABLE_LOCALES.find((l) => l.toLowerCase() === primary) ?? null;
}

/**
 * The locale to use: the one chosen in Settings, else the first of the
 * browser's languages Vienna has (the pseudolocale only if it's the first,
 * asked for outright, as tests do), else English.
 */
export function resolveLocale(
  chosen: string,
  languages: readonly string[] = navigator.languages,
): SupportedLocale {
  if (isSupportedLocale(chosen)) return chosen;
  if (languages[0] && matchSupportedLocale(languages[0]) === PSEUDO_LOCALE)
    return PSEUDO_LOCALE;
  for (const tag of languages) {
    const match = matchSupportedLocale(tag);
    if (match && match !== PSEUDO_LOCALE) return match;
  }
  return DEFAULT_LOCALE;
}
