// For a plugin translated as Vienna's own are (i18n.ts): a Lingui extractor
// for its plugin.json's words for people, so they go in its catalogs with
// the rest of its messages. A lingui.config.ts lists it with Lingui's own:
//
//   import { extractor } from "@lingui/cli/api";
//   import { pluginJsonExtractor } from "@aufbau/vienna-plugin/lingui";
//   export default defineConfig({
//     extractors: [extractor, pluginJsonExtractor], …
//   });
//
// The builder looks them up in the compiled catalogs (build.ts).

import type { ExtractorType } from "@lingui/conf";
import { type PluginJson, pluginJsonWords } from "./plugin-json";

export const pluginJsonExtractor: ExtractorType = {
  match: (filename) => /(^|[/\\])plugin\.json$/.test(filename),
  extract(filename, code, onMessageExtracted) {
    for (const { text, comment } of pluginJsonWords(
      JSON.parse(code) as PluginJson,
    ))
      onMessageExtracted({ id: text, comment, origin: [filename, 1] });
  },
};
