import { describe, expect, test } from "bun:test";
import { setupI18n } from "@lingui/core";
import { CATALOG_SETS } from "../scripts/i18n-check";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { messages as de } from "../src/locales/de/messages";
import { messages as en } from "../src/locales/en/messages";
import { messages as pseudo } from "../src/locales/en-XA/messages";

// The catalogs themselves, as Carnap's tests/i18n-catalogs.test.ts has it:
// most of what goes wrong here is silent, the app reading as English while
// every other language quietly stops working.

const CATALOGS = { de, en, "en-XA": pseudo };

const translator = (locale: keyof typeof CATALOGS) =>
  setupI18n({ locale, messages: { [locale]: CATALOGS[locale] } });

/** The ICU argument names a compiled message fills in. */
function argumentsIn(message: unknown, found = new Set<string>()) {
  if (!Array.isArray(message)) return found;
  for (const token of message) {
    if (!Array.isArray(token)) continue;
    const [name, , choices] = token as unknown[];
    if (typeof name === "string") found.add(name);
    if (typeof choices === "object" && choices !== null)
      for (const branch of Object.values(choices)) argumentsIn(branch, found);
  }
  return found;
}

describe("i18n catalogs", () => {
  test("German is loaded and active, and is German", () => {
    const i18n = translator("de");
    expect(i18n.locale).toBe("de");
    expect(i18n.t("Settings")).toBe("Einstellungen");
  });

  test("a message with no entry reads as its English", () => {
    expect(translator("de").t("Not a message in any catalog.")).toBe(
      "Not a message in any catalog.",
    );
  });

  test("plurals choose by count, in German too", () => {
    const i18n = translator("de");
    const one = i18n.t("{count, plural, one {# file} other {# files}}", {
      count: 1,
    });
    const two = i18n.t("{count, plural, one {# file} other {# files}}", {
      count: 2,
    });
    expect(one).toBe("1 Datei");
    expect(two).toBe("2 Dateien");
  });

  test("the pseudolocale differs from English", () => {
    expect(translator("en-XA").t("Settings")).not.toBe("Settings");
  });

  test("every locale's catalog has the English keys", () => {
    const keys = Object.keys(en).sort();
    expect(keys.length).toBeGreaterThan(300);
    for (const locale of SUPPORTED_LOCALES)
      expect(Object.keys(CATALOGS[locale]).sort()).toEqual(keys);
  });

  // Vienna's catalogs, and each of its plugins'.
  for (const { path } of CATALOG_SETS) {
    test(`${path}: German translates every message`, async () => {
      const po = await Bun.file(`${path}/de/messages.po`).text();
      const untranslated = [
        ...po.matchAll(/^msgid "((?:[^"\\]|\\.)+)"\nmsgstr ""$/gm),
      ].map((m) => m[1]);
      expect(untranslated).toEqual([]);
    });

    test(`${path}: no translation drops or invents a placeholder`, async () => {
      const load = async (locale: string) =>
        (
          (await import(`../${path}/${locale}/messages`)) as {
            messages: Record<string, unknown>;
          }
        ).messages;
      const english = await load("en");
      const wrong: string[] = [];
      for (const locale of SUPPORTED_LOCALES)
        for (const [id, message] of Object.entries(await load(locale))) {
          // As the English compiles: a plural's branches aren't arguments.
          const declared = [...argumentsIn(english[id])].sort();
          const filled = [...argumentsIn(message)].sort();
          if (declared.join() !== filled.join())
            wrong.push(`${locale}: ${id} → ${filled.join(", ")}`);
        }
      expect(wrong).toEqual([]);
    });
  }
});
