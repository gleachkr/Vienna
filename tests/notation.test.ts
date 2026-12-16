import { expect, test } from "bun:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import {
  backslashOptions,
  notationCompletion,
  operatorOptions,
  rankSymbols,
} from "../src/editor/notation";
import { isUnicode, notationsIn, projectNotations } from "../src/notation";
import { UNICODE_SYMBOLS } from "../src/unicode";

const theory = `
infixr imp: $->$ prec 25;
infixr imp: $→$ prec 25;
prefix not: $¬$ prec 40;
term bot: wff; notation bot: wff = ($⊥$:max);
notation lam (A e: expr): expr = ($\\$:55) A ($,$:5) e;
`;

test("notation declarations are read with their terms", () => {
  expect(notationsIn(theory)).toEqual([
    { kind: "infixr", term: "imp", token: "->" },
    { kind: "infixr", term: "imp", token: "→" },
    { kind: "prefix", term: "not", token: "¬" },
    { kind: "notation", term: "bot", token: "⊥" },
    { kind: "notation", term: "lam", token: "\\" },
    { kind: "notation", term: "lam", token: "," },
  ]);
});

test("each token appears once across files", () => {
  expect(projectNotations([theory, theory])).toHaveLength(6);
});

test("isUnicode tells → from ->", () => {
  expect(isUnicode("→")).toBe(true);
  expect(isUnicode("->")).toBe(false);
});

test("\\name offers the project's Unicode notation before the table", () => {
  const options = backslashOptions(notationsIn(theory));
  const first = options[0];
  expect(first?.label).toBe("\\imp");
  expect(first?.apply).toBe("→");
  // ASCII spellings are easier typed directly.
  expect(options.some((o) => o.apply === "->")).toBe(false);
  expect(options.some((o) => o.label === "\\forall" && o.apply === "∀")).toBe(
    true,
  );
});

test("an operator offers the other spellings of its term, Unicode first", () => {
  const items = [
    { label: "->", kind: 24, detail: "infixr imp" },
    { label: "→", kind: 24, detail: "infixr imp" },
    { label: "<->", kind: 24, detail: "infixr iff" },
    { label: "↔", kind: 24, detail: "infixr iff" },
  ] as const;
  const options = operatorOptions("-", [...items]);
  expect(options.map((o) => o.apply)).toEqual(["→", "->"]);
  expect(options.every((o) => o.label === "->")).toBe(true);
  expect(operatorOptions("<", [...items]).map((o) => o.apply)).toEqual([
    "↔",
    "<->",
  ]);
});

test("the symbol table has no blank names", () => {
  for (const s of UNICODE_SYMBOLS) {
    expect(s.symbol.length).toBeGreaterThan(0);
    for (const name of s.names) expect(name.length).toBeGreaterThan(0);
  }
});

/** Completions as typing would ask for them, at the end of `text`. */
async function completeAt(text: string) {
  const state = EditorState.create({ doc: text });
  const source = notationCompletion(() => notationsIn(theory));
  return source(new CompletionContext(state, text.length, false));
}

test("a bare \\ already offers symbols, in a formula or out", async () => {
  for (const text of ["l1: $ a \\", "l1: $ a $ by \\", "\\"]) {
    const result = await completeAt(text);
    expect(result?.from).toBe(text.length - 1);
    expect(result?.options.some((o) => o.apply === "∀")).toBe(true);
  }
});

test("a \\ ending an ASCII operator isn't taken for a symbol", async () => {
  // `/\` is and: the operator path answers (with nothing, here, since no
  // server is asked), not the symbol list.
  const result = await completeAt("l1: $ a /\\");
  expect(result?.options.some((o) => o.apply === "∀") ?? false).toBe(false);
  // A name after it is a symbol's again.
  const named = await completeAt("l1: $ a /\\fo");
  expect(named?.options.some((o) => o.apply === "∀")).toBe(true);
});

test("symbols keep the table's order for a bare \\, then rank as typed", () => {
  const options = backslashOptions(notationsIn(theory));
  // Nothing typed: the project's notation, then the table from the top.
  const bare = rankSymbols("\\", options);
  expect(bare[0]?.apply).toBe("→");
  expect(bare.find((o) => o.section !== options[0]?.section)?.apply).toBe(
    UNICODE_SYMBOLS[0]?.symbol,
  );
  // An exact name first, then names it starts.
  const to = rankSymbols("\\to", options).map((o) => o.label);
  expect(to[0]).toBe("\\to");
  expect(to.indexOf("\\top")).toBeGreaterThan(0);
  // Case: \lambda before \Lambda, and \Lam finds Λ first.
  expect(rankSymbols("\\lambda", options)[0]?.apply).toBe("λ");
  expect(rankSymbols("\\Lam", options)[0]?.apply).toBe("Λ");
});
