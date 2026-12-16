import { expect, test } from "bun:test";
import { flatten, symbolAtLine } from "../src/outline";

const range = (a: number, b: number) => ({
  start: { line: a, character: 0 },
  end: { line: b, character: 0 },
});

test("nested declarations are flattened in order", () => {
  const symbols = flatten([
    {
      name: "outer",
      detail: "theorem",
      kind: 6,
      range: range(0, 10),
      selectionRange: range(0, 0),
      children: [
        {
          name: "inner",
          kind: 6,
          range: range(2, 4),
          selectionRange: range(2, 2),
        },
      ],
    },
    {
      name: "after",
      detail: "axiom",
      kind: 6,
      range: range(12, 12),
      selectionRange: range(12, 12),
    },
  ]);
  expect(symbols.map((s) => s.name)).toEqual(["outer", "inner", "after"]);
  expect(symbols[1]?.detail).toBe("");
});

test("the caret's declaration is the innermost one containing it", () => {
  const symbols = flatten([
    {
      name: "outer",
      kind: 6,
      range: range(0, 10),
      selectionRange: range(0, 0),
      children: [
        {
          name: "inner",
          kind: 6,
          range: range(2, 4),
          selectionRange: range(2, 2),
        },
      ],
    },
    {
      name: "after",
      kind: 6,
      range: range(12, 12),
      selectionRange: range(12, 12),
    },
  ]);
  expect(symbolAtLine(symbols, 3)).toBe(1);
  expect(symbolAtLine(symbols, 7)).toBe(0);
  expect(symbolAtLine(symbols, 12)).toBe(2);
  expect(symbolAtLine(symbols, 11)).toBe(-1);
});
