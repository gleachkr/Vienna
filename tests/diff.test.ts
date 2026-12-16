import { expect, test } from "bun:test";
import { diffLines } from "../src/editor/diff";

const lines = (text: string) => text.split("\n");
const summary = (base: string, current: string) => {
  const d = diffLines(lines(base), lines(current));
  return {
    lines: Object.fromEntries(d.lines),
    deletedAbove: [...d.deletedAbove],
    deletedAtEnd: d.deletedAtEnd,
  };
};

test("no changes", () => {
  expect(summary("a\nb", "a\nb")).toEqual({
    lines: {},
    deletedAbove: [],
    deletedAtEnd: false,
  });
});

test("an added line", () => {
  expect(summary("a\nc", "a\nb\nc").lines).toEqual({ 1: "added" });
});

test("a changed line", () => {
  expect(summary("a\nb\nc", "a\nB\nc").lines).toEqual({ 1: "changed" });
});

test("a deleted line is marked on the line below it", () => {
  expect(summary("a\nb\nc", "a\nc")).toEqual({
    lines: {},
    deletedAbove: [1],
    deletedAtEnd: false,
  });
});

test("deleting the last lines", () => {
  expect(summary("a\nb\nc", "a")).toEqual({
    lines: {},
    deletedAbove: [],
    deletedAtEnd: true,
  });
});

test("separate edits in one file", () => {
  const base = "1\n2\n3\n4\n5\n6\n7";
  const current = "1\nX\n3\n4\nnew\n5\n7";
  expect(summary(base, current)).toEqual({
    lines: { 1: "changed", 4: "added" },
    deletedAbove: [6],
    deletedAtEnd: false,
  });
});

test("the alignment is a longest common one, on random texts", () => {
  // Small alphabet, so lines repeat and alignments compete.
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const text = (length: number) =>
    Array.from({ length }, () => "abc"[Math.floor(random() * 3)] as string);
  const lcs = (a: string[], b: string[]) => {
    const t = Array.from({ length: a.length + 1 }, () =>
      new Array<number>(b.length + 1).fill(0),
    );
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        (t[i] as number[])[j] =
          a[i] === b[j]
            ? ((t[i + 1] as number[])[j + 1] as number) + 1
            : Math.max(
                (t[i + 1] as number[])[j] as number,
                (t[i] as number[])[j + 1] as number,
              );
    return (t[0] as number[])[0] as number;
  };
  for (let round = 0; round < 300; round++) {
    const a = text(Math.floor(random() * 12));
    const b = text(Math.floor(random() * 12));
    const diff = diffLines(a, b);
    expect(b.length - diff.lines.size).toBe(lcs(a, b));
  }
});

test("a long file with its first and last lines edited marks just those", () => {
  const base = Array.from({ length: 2100 }, (_, i) => `line ${i}`);
  const current = [...base];
  current[0] = "edited";
  current[2099] = "edited too";
  const diff = diffLines(base, current);
  expect([...diff.lines.keys()]).toEqual([0, 2099]);
});
