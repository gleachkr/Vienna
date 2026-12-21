// A plugin's own words in the person's language, as Vienna translates its
// own: Lingui, each message's id its English text, the catalogs compiled
// (`lingui compile`, `.ts`) and bundled with the plugin. Make the
// translator, call it `i18n` (Lingui's extractor finds `i18n.t("…")` by
// that name), and say the English:
//
//   import { messages as de } from "./locales/de/messages";
//   import { messages as en } from "./locales/en/messages";
//   const i18n = pluginI18n({ en, de }, vienna.locale); // in a frame
//   i18n.t("{count, plural, one {# line} other {# lines}}", { count });
//
// A worker learns the language in `initialize` (its `locale`): make the
// translator first, then `i18n.activate(localeFor(catalogs, locale))`.
// Its plugin.json's words go in the same catalogs (lingui.ts), and the
// builder puts their translations in the plugin.json it writes.

import { type I18n, type Messages, setupI18n } from "@lingui/core";

/** Compiled catalogs, by language: `{ en, de }`. */
export type Catalogs = Record<string, Messages>;

/**
 * The catalog for `locale`: its own (`de-AT`), else its language's
 * (`de`), else `fallback`'s, the language the messages are written in.
 */
export function localeFor(
  catalogs: Catalogs,
  locale: string | undefined,
  fallback = "en",
): string {
  if (locale && Object.hasOwn(catalogs, locale)) return locale;
  const primary = locale?.split("-")[0];
  if (primary && Object.hasOwn(catalogs, primary)) return primary;
  return fallback;
}

/** A translator over `catalogs`, in `locale`'s language, or the English. */
export function pluginI18n(catalogs: Catalogs, locale?: string): I18n {
  return setupI18n({
    locale: localeFor(catalogs, locale),
    messages: catalogs,
  });
}
