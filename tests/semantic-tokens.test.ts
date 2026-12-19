import { describe, expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { decodeTokens } from "../src/lsp/semantic-tokens";

const legend = {
  tokenTypes: ["keyword", "heading", "text", "weird name"],
  tokenModifiers: ["strong", "emph"],
};

describe("semantic tokens", () => {
  test("are read relative to the token before, into spans with classes", () => {
    const doc = Text.of(["= Title *here*", "#let x = 1"]);
    // Line 0: "= Title" a heading, "here" a strong heading; line 1: "let".
    const data = [0, 0, 7, 1, 0, 0, 9, 4, 1, 1, 1, 1, 3, 0, 0];
    expect(decodeTokens(doc, data, legend)).toEqual([
      { from: 0, to: 7, classes: "cm-sem-heading" },
      { from: 9, to: 13, classes: "cm-sem-heading cm-sem-strong" },
      { from: 16, to: 19, classes: "cm-sem-keyword" },
    ]);
  });

  test("are kept to their line and the text, names made safe", () => {
    const doc = Text.of(["ab", "c"]);
    const data = [
      // Past the line's end: cut there.
      0, 1, 9, 3, 2,
      // Overlapping the one before: dropped.
      0, 0, 1, 0, 0,
      // An unknown type: dropped.
      1, 0, 1, 9, 0,
      // Past the last line: the rest dropped.
      5, 0, 1, 0, 0,
    ];
    expect(decodeTokens(doc, data, legend)).toEqual([
      { from: 1, to: 2, classes: "cm-sem-weird-name cm-sem-emph" },
    ]);
  });
});
