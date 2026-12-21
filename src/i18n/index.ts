// Vienna's translator, `i18n`: Lingui's, with one locale's compiled catalog
// loaded before the app starts (main.ts), and never changed after; a new
// choice of language takes effect on reloading. Its `t` takes the English
// text and any values; it's always called on `i18n`, by that name, so
// `lingui extract` finds the call (lingui.config.ts). Never at a module's
// top level: that runs on import, before the catalog is in.

import type { Messages } from "@lingui/core";
import { setupI18n } from "@lingui/core";
import type { SupportedLocale } from "./locales";

export const i18n = setupI18n();

/** Each catalog, loaded only when it's the one: a chunk of its own. */
const CATALOGS: Record<
  SupportedLocale,
  () => Promise<{ messages: Messages }>
> = {
  de: () => import("../locales/de/messages"),
  en: () => import("../locales/en/messages"),
  "en-XA": () => import("../locales/en-XA/messages"),
};

/**
 * Load the person's language and make it the translator's, the page's
 * (`<html lang>`) and, through `i18n.locale`, everything else's: the
 * engine, the plugins, dates and numbers.
 */
export async function startI18n(locale: SupportedLocale): Promise<void> {
  const { messages } = await CATALOGS[locale]();
  i18n.loadAndActivate({ locale, messages });
  document.documentElement.lang = locale;
}
