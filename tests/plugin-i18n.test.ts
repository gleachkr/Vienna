import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlugin } from "@aufbau/vienna-plugin/build";
import {
  type Catalogs,
  localeFor,
  pluginI18n,
} from "@aufbau/vienna-plugin/i18n";
import { pluginJsonExtractor } from "@aufbau/vienna-plugin/lingui";

// Compiled catalogs, as `lingui compile` writes them.
const catalogs: Catalogs = {
  en: { View: ["View"], "{count} lines": [["count"], " lines"] },
  de: { View: ["Ansicht"], "{count} lines": [["count"], " Zeilen"] },
};

describe("a plugin's translator", () => {
  test("takes the language's catalog, else its primary's, else English", () => {
    expect(localeFor(catalogs, "de")).toBe("de");
    expect(localeFor(catalogs, "de-AT")).toBe("de");
    expect(localeFor(catalogs, "fr")).toBe("en");
    expect(localeFor(catalogs, undefined)).toBe("en");
  });

  test("speaks it, and switches when told", () => {
    const i18n = pluginI18n(catalogs, "de");
    expect(i18n.t("View")).toBe("Ansicht");
    expect(i18n.t("{count} lines", { count: 3 })).toBe("3 Zeilen");
    i18n.activate(localeFor(catalogs, "en"));
    expect(i18n.t("View")).toBe("View");
  });
});

describe("a plugin.json's words", () => {
  const json = {
    name: "Kit",
    api: 1,
    main: "worker.js",
    views: [{ id: "v", title: "View", main: "view.js" }],
    configuration: {
      properties: {
        mode: {
          type: "string",
          enum: ["a"],
          enumItemLabels: ["Plain"],
          title: "Mode",
        },
      },
    },
  };

  test("are extracted for the plugin's catalogs", () => {
    const found: string[] = [];
    if (!("extract" in pluginJsonExtractor)) throw new Error("per file");
    pluginJsonExtractor.extract(
      "plugins/kit/plugin.json",
      JSON.stringify(json),
      (message) => found.push(message.id),
      // biome-ignore lint/suspicious/noExplicitAny: unused here
      {} as any,
    );
    expect(found).toEqual(["Kit", "View", "Mode", "Plain"]);
    expect(pluginJsonExtractor.match("plugins/kit/view.ts")).toBe(false);
  });

  test("are put in the built plugin.json from its catalogs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vienna-plugin-i18n-"));
    try {
      await Bun.write(join(dir, "plugin.json"), JSON.stringify(json));
      await Bun.write(join(dir, "worker.ts"), "");
      await Bun.write(join(dir, "view.ts"), "");
      await Bun.write(
        join(dir, "locales/de/messages.ts"),
        `export const messages = ${JSON.stringify({
          Kit: ["Kit"],
          View: ["Ansicht"],
          Mode: ["Modus"],
        })};`,
      );
      await buildPlugin(dir, join(dir, "out"));
      const built = await Bun.file(join(dir, "out/plugin.json")).json();
      // What's the same in German, and what isn't translated, left out.
      expect(built.translations).toEqual({
        de: { View: "Ansicht", Mode: "Modus" },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
