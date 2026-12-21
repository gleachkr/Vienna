// A plugin frame starts on Vienna's message alone: from its parent, docked;
// from its window's opener, detached. Docked, the opener is whatever page
// opened Vienna, and mustn't start it.

import { describe, expect, test } from "bun:test";
import { frameDocument } from "../src/plugins/panel";

/** Which windows' messages start the frame's script. */
function startsOn(detached: boolean) {
  const html = frameDocument([], detached);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
  const parent = { opener: {} };
  let start: ((event: unknown) => void) | undefined;
  const document = { documentElement: { lang: "" } };
  new Function("addEventListener", "parent", "document", script)(
    (_: string, listener: (event: unknown) => void) => {
      start = listener;
    },
    parent,
    document,
  );
  const started = (source: unknown) => {
    document.documentElement.lang = "";
    // No code: it reads the locale, then stops.
    start?.({ source, data: { locale: "de" } });
    return document.documentElement.lang === "de";
  };
  return {
    parent: started(parent),
    opener: started(parent.opener),
    other: started({}),
  };
}

describe("a plugin frame's start", () => {
  test("docked: its parent's message only", () => {
    expect(startsOn(false)).toEqual({
      parent: true,
      opener: false,
      other: false,
    });
  });

  test("detached: its window's opener's only", () => {
    expect(startsOn(true)).toEqual({
      parent: false,
      opener: true,
      other: false,
    });
  });
});
