import { pluginJsonExtractor } from "@aufbau/vienna-plugin/lingui";
import { extractor } from "@lingui/cli/api";
import { defineConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";

/**
 * Vienna's message catalogs, set up as Carnap's are (its lingui.config.ts
 * and docs/i18n.md), with the same two conventions:
 *
 * 1. **A message's id is its English source text**, gettext-style: an
 *    untranslated message reads as English, and a translator sees the
 *    sentence as the `msgid`.
 * 2. **The extractor matches calls by receiver name**: only `i18n.t(…)` and
 *    `i18n._(…)` are found. A destructured `const { t } = i18n` extracts
 *    nothing, silently; the translator is always named `i18n`.
 *
 * Where the same English needs two translations, the id is made unique and
 * the shown text given apart:
 *
 *   i18n.t("Open (a file)", {}, { message: "Open", comment: "Verb." })
 *
 * Unlike Carnap's, Vienna's catalogs are used in the browser: there's no
 * server. One locale's compiled catalog is loaded before the app starts
 * (src/i18n/index.ts).
 *
 * Each of Vienna's own plugins has catalogs of its own, in its folder's
 * locales/, bundled with it (@aufbau/vienna-plugin/i18n): its own words,
 * and its plugin.json's, which the builder puts in the plugin.json it
 * writes, as `translations`.
 */

/** Vienna's own plugins (plugins/<name>/), each with its catalogs. */
export const PLUGINS = ["blueprint", "citations", "fitch", "git"];

/**
 * Where the catalogs are written, normally the committed tree;
 * scripts/i18n-check.ts points it at a temporary directory, to check
 * without changing the tree (the plugins' under its plugins/<name>/).
 */
const catalogDir = process.env.VIENNA_I18N_CATALOG_DIR;

export default defineConfig({
  catalogs: [
    {
      include: ["<rootDir>/src"],
      exclude: ["<rootDir>/src/locales"],
      path: `${catalogDir ?? "<rootDir>/src/locales"}/{locale}/messages`,
    },
    ...PLUGINS.map((name) => ({
      include: [`<rootDir>/plugins/${name}`],
      exclude: [`<rootDir>/plugins/${name}/locales`],
      path: `${catalogDir ? `${catalogDir}/plugins/${name}` : `<rootDir>/plugins/${name}/locales`}/{locale}/messages`,
    })),
  ],
  extractors: [extractor, pluginJsonExtractor],
  compileNamespace: "ts",
  format: formatter({
    // Ids are the source text: the explicit-id marker says nothing.
    explicitIdAsDefault: true,
    // File paths stay, line numbers go, so moving code doesn't churn them.
    lineNumbers: false,
    printPlaceholdersInComments: false,
  }),
  locales: ["en", "de", "en-XA"],
  // On the id: the default sorts on a field explicit ids leave undefined.
  orderBy: "messageId",
  // Generated from the English at compile time, never edited: it shows
  // what's untranslated, and where longer text overflows.
  pseudoLocale: { extend: 0.35, locale: "en-XA" },
  sourceLocale: "en",
});
