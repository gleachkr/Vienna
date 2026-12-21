import { describe, expect, test } from "bun:test";
import {
  matchSupportedLocale,
  PSEUDO_LOCALE,
  resolveLocale,
  SELECTABLE_LOCALES,
} from "../src/i18n/locales";

describe("choosing a language", () => {
  test("a tag matches exactly, or by its language, in any case", () => {
    expect(matchSupportedLocale("de")).toBe("de");
    expect(matchSupportedLocale("de-AT")).toBe("de");
    expect(matchSupportedLocale("EN-gb")).toBe("en");
    expect(matchSupportedLocale("en-XA")).toBe("en-XA");
    expect(matchSupportedLocale("fr")).toBeNull();
    expect(matchSupportedLocale("")).toBeNull();
  });

  test("the one chosen, whatever the browser's", () => {
    expect(resolveLocale("de", ["en-US"])).toBe("de");
    expect(resolveLocale("en", ["de"])).toBe("en");
  });

  test("else the browser's first language Vienna has, else English", () => {
    expect(resolveLocale("browser", ["fr-FR", "de-CH", "en"])).toBe("de");
    expect(resolveLocale("browser", ["en-US", "de"])).toBe("en");
    expect(resolveLocale("browser", ["fr", "ja"])).toBe("en");
    expect(resolveLocale("browser", [])).toBe("en");
  });

  test("the pseudolocale is never offered; taken only if asked for first", () => {
    expect(SELECTABLE_LOCALES).not.toContain(PSEUDO_LOCALE);
    expect(resolveLocale("browser", ["de", "en-XA"])).toBe("de");
    expect(resolveLocale("browser", ["en-XA", "de"])).toBe("en-XA");
    expect(resolveLocale("en-XA", ["de"])).toBe("en-XA");
  });
});
