import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import {
  blockAt,
  occurrencesIn,
  placeFrom,
  placesIn,
  unknownAt,
} from "../src/editor/unknowns";

const proofs = `one
---
l1: $ s 0 = ?b $ by ?
l2: $ ?b = s 0 $ by auto?
l3: $ s 0 = s 0 $ by trans [l1, l2]

zero
----
l1: $ 0 = ?b $ by ?
l2: $ ?b1 = ?b $ by ?
`;
const state = EditorState.create({ doc: proofs });
const at = (needle: string, from = 0) => proofs.indexOf(needle, from);

test("a named unknown is ? and a name, not auto? or a bare ?", () => {
  expect(unknownAt(state, at("?b") + 1)?.name).toBe("?b");
  // Touching its end counts.
  expect(unknownAt(state, at("?b") + 2)?.name).toBe("?b");
  expect(unknownAt(state, at("by ?") + 3)).toBeNull();
  expect(unknownAt(state, at("auto?") + 4)).toBeNull();
  expect(unknownAt(state, at("?b1") + 1)?.name).toBe("?b1");
});

test("a proof block runs from its header to the next", () => {
  const block = blockAt(state, at("?b"));
  expect(proofs.slice(block.from, block.to).startsWith("one\n---")).toBe(
    true,
  );
  expect(proofs.slice(block.from, block.to).includes("zero")).toBe(false);
});

test("an unknown's occurrences stay within its proof, by whole name", () => {
  const first = occurrencesIn(state, "?b", at("?b"));
  expect(first.map((r) => r.from)).toEqual([at("?b"), at("?b = s 0")]);
  const second = occurrencesIn(state, "?b", at("zero"));
  // ?b1 is a different name.
  expect(second.length).toBe(2);
  expect(second.every((r) => r.from > at("zero"))).toBe(true);
});

test("the places to fill are each ? and each named unknown", () => {
  expect(placesIn(state, at("?b")).map((p) => p.name)).toEqual([
    "?b",
    "?",
    "?b",
  ]);
  const commented = EditorState.create({ doc: "l1: $ ?a $ by ? -- why ?" });
  expect(placesIn(commented, 0).map((p) => p.name)).toEqual(["?a", "?"]);
});

test("next and previous places go round within the proof", () => {
  const from = (anchor: number, head: number, direction: 1 | -1) =>
    placeFrom(state.update({ selection: { anchor, head } }).state, direction)
      ?.from;
  const [first, hole, second] = placesIn(state, 0);
  if (!first || !hole || !second) throw new Error("three places");
  expect(from(0, 0, 1)).toBe(first.from);
  expect(from(first.from, first.to, 1)).toBe(hole.from);
  expect(from(hole.from, hole.to, 1)).toBe(second.from);
  expect(from(second.from, second.to, 1)).toBe(first.from);
  expect(from(first.from, first.to, -1)).toBe(second.from);
  expect(from(second.from, second.to, -1)).toBe(hole.from);
  // A caret on a place selects that one, either way.
  for (const caret of [hole.from, hole.to]) {
    expect(from(caret, caret, 1)).toBe(hole.from);
    expect(from(caret, caret, -1)).toBe(hole.from);
  }
  // Any other selection is to be indented.
  expect(from(0, second.to, 1)).toBeUndefined();
});
