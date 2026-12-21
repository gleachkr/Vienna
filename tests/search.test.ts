import { expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { Search, searchFiles } from "../src/search";

const file = (path: string, text: string) => ({
  path,
  doc: Text.of(text.split("\n")),
});

const files = [
  file("a.auf", "theorem add_zero: a + 0 = a\n  by Add_zero;\nnothing"),
  file("b.mm0", "axiom ax_add (a b: nat): $ a + b $;\n-- add twice: add add"),
];

test("finds each line with the text, its matches, in the files' order", () => {
  const { hits, more } = searchFiles("add", files);
  expect(more).toBe(0);
  expect(hits.map((h) => `${h.path}:${h.line}`)).toEqual([
    "a.auf:1",
    "a.auf:2",
    "b.mm0:1",
    "b.mm0:2",
  ]);
  expect(hits[1]?.from).toBe(28);
  expect(hits[3]?.matches).toEqual([
    [3, 6],
    [14, 17],
    [18, 21],
  ]);
});

test("ignores case unless the query has a capital", () => {
  expect(searchFiles("add_zero", files).hits).toHaveLength(2);
  expect(searchFiles("Add_zero", files).hits).toHaveLength(1);
});

test("takes the query literally", () => {
  expect(searchFiles("$ a + b $", files).hits).toHaveLength(1);
  expect(searchFiles("a.b", files).hits).toHaveLength(0);
});

test("lists up to the limit, counting the lines beyond", () => {
  const { hits, more } = searchFiles("add", files, 3);
  expect(hits).toHaveLength(3);
  expect(more).toBe(1);
});

test("a query adding to the last reads only the lines it found", () => {
  const wider = searchFiles("add", files);
  // Reading a whole file is by its lines, in order.
  let whole = 0;
  const counted = files.map(({ path, doc }) => {
    const lines = doc.iterLines.bind(doc);
    return {
      path,
      doc: Object.assign(doc, {
        iterLines: (...args: Parameters<Text["iterLines"]>) => {
          whole++;
          return lines(...args);
        },
      }),
    };
  });
  const narrow = searchFiles("Add_", counted, 200, wider);
  expect(narrow.hits.map((h) => `${h.path}:${h.line}`)).toEqual(["a.auf:2"]);
  expect(whole).toBe(0);
  // Not one that doesn't add to it: that reads every file.
  const other = searchFiles("nothing", counted, 200, wider);
  expect(other.hits).toHaveLength(1);
  expect(whole).toBe(2);
});

test("goes a slice at a time, listing what it has found so far", () => {
  const many = [file("big.auf", "x\n".repeat(50_000))];
  const search = new Search("x", many, 10);
  expect(search.step(0)).toBe(false);
  expect(search.hits).toHaveLength(10);
  while (!search.step(1));
  expect(search.more).toBe(49_990);
});
