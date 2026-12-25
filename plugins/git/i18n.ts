// This plugin's words in the person's language (@aufbau/vienna-plugin/i18n).
import { localeFor, pluginI18n } from "@aufbau/vienna-plugin/i18n";
import { messages as de } from "./locales/de/messages";
import { messages as en } from "./locales/en/messages";
import { messages as pseudo } from "./locales/en-XA/messages";

export const CATALOGS = { en, de, "en-XA": pseudo };

/** In English until told the person's language (`speak`). */
export const i18n = pluginI18n(CATALOGS);

/** Speak `locale`'s language from now on. */
export function speak(locale: string | undefined): void {
  i18n.activate(localeFor(CATALOGS, locale));
}
