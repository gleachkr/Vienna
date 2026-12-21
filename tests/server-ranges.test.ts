import { expect, test } from "bun:test";
import { EditorState, Text } from "@codemirror/state";
import { foldsOf } from "../src/editor/folding";
import { chainOf } from "../src/editor/selection-ranges";

const doc = Text.of(["= Intro", "Some text.", "More.", "= Next", "End."]);

test("a folding range folds from its first line's end to its last's", () => {
  expect(
    foldsOf(
      [
        { startLine: 0, endLine: 2 },
        // One line, nothing to fold; past the end, not this text's.
        { startLine: 3, endLine: 3 },
        { startLine: 3, endLine: 9 },
      ],
      doc,
    ),
  ).toEqual([{ from: 7, to: 24 }]);
});

test("a selection range's chain, inmost first, each range once", () => {
  const state = EditorState.create({ doc });
  const range = (line: number, from: number, to: number) => ({
    start: { line, character: from },
    end: { line, character: to },
  });
  // Position to offset, as LSPPlugin does it.
  const plugin = {
    fromPosition: (p: { line: number; character: number }, d: Text) =>
      d.line(p.line + 1).from + p.character,
  };
  const chain = chainOf(
    {
      range: range(1, 0, 4),
      parent: {
        range: range(1, 0, 4),
        parent: { range: range(1, 0, 10) },
      },
    },
    state,
    plugin,
  );
  expect(chain).toEqual([
    { from: 8, to: 12 },
    { from: 8, to: 18 },
  ]);
});
