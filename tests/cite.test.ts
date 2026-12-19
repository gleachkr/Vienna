import { describe, expect, test } from "bun:test";
import { blueprint, notationOf } from "../plugins/blueprint/graph";
import {
  citationProblems,
  citationsOf,
  typstMath,
} from "../plugins/typst/cite";
import { shownStatement } from "../plugins/typst/display";

const notation = {
  tokens: new Set(["suc", "+", "=", "0", "P", "⊢", "_"]),
  delimiters: "()",
};

describe("statements as Typst math", () => {
  test("symbols as written, term names upright, variables italic", () => {
    expect(typstMath("_ ⊢ suc a + b = suc (a + b)", notation)).toBe(
      '⊢ op("suc") a + b = op("suc") ( a + b )',
    );
    // A single-letter term, variables side by side, an indexed one, a long
    // one.
    expect(typstMath("P x y1 abc", notation)).toBe(
      'upright("P") x thin y_1 thin italic("abc")',
    );
  });

  test("Typst's own syntax escaped, its shorthands kept", () => {
    expect(typstMath("a -> b / c _ d", notation)).toBe("a -> b \\/ c \\_ d");
    expect(typstMath('a -|" b', notation)).toBe('a "-|\\"" b');
  });
});

describe("the project's theorems, for citing", () => {
  const root = "file:///p/";
  const texts = new Map([
    [
      `${root}a.mm0`,
      [
        "sort nat;",
        "term z: nat; prefix z: $0$ prec max;",
        "term s (a: nat): nat;",
        "term eq (a b: nat): wff; infixl eq: $=$ prec 50;",
        "--| Zero is",
        "--| itself.",
        "theorem refl0: $ 0 = 0 $;",
        "theorem step (a: nat): $ a = 0 $ > $ s a = s 0 $;",
        "def two: nat = $ s (s 0) $;",
      ].join("\n"),
    ],
    [`${root}b.mm0`, 'import "a.mm0";\ntheorem refl0: $ s 0 = s 0 $;'],
    // Another theory, not imported, making a letter a term.
    [`${root}c.mm0`, "sort nat;\nterm a: nat;\ntheorem c_refl: $ a $;"],
  ]);
  const citations = citationsOf(blueprint(texts, new Map(), root), (node) =>
    notationOf(texts, root, node.stated.uri),
  );

  test("each stated, by id, its names listed", () => {
    expect(citations.names.refl0).toEqual(["a.mm0#refl0", "b.mm0#refl0"]);
    const step = citations.theorems["a.mm0#step"];
    // `a` a variable here, whatever c.mm0 makes it.
    expect(step?.premises).toEqual(["a = 0"]);
    expect(step?.conclusion).toBe('upright("s") a = upright("s") 0');
    expect(step?.link).toBe("vienna:a.mm0%23step");
    // No proof file: not yet proved.
    expect(step?.status).toBe("missing");
    expect(citations.theorems["a.mm0#refl0"]?.doc).toBe("Zero is itself.");
    expect(citations.theorems["a.mm0#two"]?.conclusion).toBe(
      'op("two") := upright("s") ( upright("s") 0 )',
    );
    expect(citations.theorems["a.mm0#two"]?.kind).toBe("Definition");
  });

  test("a name that's no theorem's, or more than one's, is a problem", () => {
    const text = [
      '#import "@vienna/project:0.1.0": *',
      '#theorem("step") #thm("refl0") #thm("a.mm0#refl0") #thm("nope")',
    ].join("\n");
    const problems = citationProblems(text, citations);
    expect(problems.map((p) => p.message)).toEqual([
      "refl0 names 2 theorems: write one of a.mm0#refl0, b.mm0#refl0.",
      "There's no theorem nope in the project.",
    ]);
    const at = (text.split("\n")[1] ?? "").indexOf('"nope"') + 1;
    expect(problems[1]?.range).toEqual({
      start: { line: 1, character: at },
      end: { line: 1, character: at + 4 },
    });
    // A layout there's none of, by name; the known ones, and functions, not.
    const layouts = [
      '#import "@vienna/project:0.1.0": *',
      '#theorem-layout("fancy") #theorem("step", layout: "list")',
      '#theorem("step", layout: (ps, c) => c) #theorem("step", layout: "tree")',
    ].join("\n");
    expect(
      citationProblems(layouts, citations).map((p) => p.message),
    ).toEqual([
      "There's no theorem layout fancy: rule, list or inline, or a function.",
      "There's no theorem layout tree: rule, list or inline, or a function.",
    ]);
    // Not citing the package: nothing to check.
    expect(citationProblems('#thm("nope")', citations)).toEqual([]);
  });

  test("only calls are read: not in a comment or raw, nor another's", () => {
    const text = [
      '#import "@vienna/project:0.1.0": *',
      '// #thm("commented") /* #thm("blocked") */',
      '`#thm("raw")` #my-thm("mine") #thm_("other")',
      '#show: conf.with(layout: "two-column")',
      '#theorem("step", layout: "list") #theorem(',
      '  "step",',
      '  layout: "tree",',
      ') #vp.thm("nope")',
    ].join("\n");
    expect(citationProblems(text, citations).map((p) => p.message)).toEqual([
      "There's no theorem layout tree: rule, list or inline, or a function.",
      "There's no theorem nope in the project.",
    ]);
  });

  test("a layout is its innermost theorem's, once", () => {
    const text = [
      '#import "@vienna/project:0.1.0": *',
      // Prose isn't a call.
      'Of theorem( layout: "prose" ).',
      // Another call's layout, in a theorem's arguments: not its.
      '#theorem("step", f(layout: "other"))',
      // A stray call while typing: the layout after it is said once.
      "#theorem(",
      '#theorem("step", layout: "bad")',
    ].join("\n");
    expect(citationProblems(text, citations).map((p) => p.message)).toEqual([
      "There's no theorem layout bad: rule, list or inline, or a function.",
    ]);
    // Unclosed calls are read in one pass (each used to be read to the
    // text's end: 16k took 25 s).
    const unclosed = `#import "@vienna/project:0.1.0": *\n${'#theorem( layout: "x" '.repeat(16000)}`;
    const started = performance.now();
    expect(citationProblems(unclosed, citations).length).toBe(16000);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("a name an object has (toString, __proto__) is a theorem's like any", () => {
    const names = ["toString", "constructor", "__proto__", "hasOwnProperty"];
    const texts = new Map([
      [
        `${root}o.mm0`,
        ["sort nat;", "term z: nat;"]
          .concat(names.map((name) => `theorem ${name}: $ z $;`))
          .join("\n"),
      ],
    ]);
    const cited = citationsOf(blueprint(texts, new Map(), root), (node) =>
      notationOf(texts, root, node.stated.uri),
    );
    expect(Object.keys(cited.names).sort()).toEqual([...names].sort());
    expect(cited.theorems["o.mm0#__proto__"]?.name).toBe("__proto__");
    const cites = (name: string) =>
      citationProblems(
        `#import "@vienna/project:0.1.0": *\n#thm("${name}")`,
        cited,
      ).map((p) => p.message);
    expect(cites("toString")).toEqual([]);
    expect(cites("__proto__")).toEqual([]);
    // In another project, none of them is known.
    expect(
      citationProblems(
        '#import "@vienna/project:0.1.0": *\n#thm("valueOf") #thm("toString")',
        citations,
      ).map((p) => p.message),
    ).toEqual([
      "There's no theorem valueOf in the project.",
      "There's no theorem toString in the project.",
    ]);
  });

  test("many problems are placed in time", () => {
    const line = '#thm("nope") lorem ipsum dolor sit amet';
    const text = `#import "@vienna/project:0.1.0": *\n${`${line}\n`.repeat(20000)}`;
    const started = performance.now();
    const problems = citationProblems(text, citations);
    // Placing each by its line once took seconds.
    expect(performance.now() - started).toBeLessThan(2000);
    expect(problems.length).toBe(20000);
    expect(problems[19999]?.range.start).toEqual({
      line: 20000,
      character: 6,
    });
  });
});

describe("statements as their theory displays them", () => {
  const root = "file:///q/";
  const theory = [
    // Outer parentheses dropped, as the books do (else every connective's
    // pair is kept).
    "--| @syntax display drop-outer-parens",
    "--| @syntax metavariables $ 𝒜 ℬ 𝒞 $",
    "provable sort wff;",
    "term imp (a b: wff): wff; infixr imp: $→$ prec 25;",
    "theorem mp (a b: wff): $ a → b $ > $ a $ > $ b $;",
    "theorem twice (p: wff): $ p → p $;",
  ].join("\n");
  const texts = new Map([[`${root}l.mm0`, theory]]);
  const read = (uri: string) => texts.get(uri);

  test("binders take their sort's letters, in the order met", () => {
    expect(shownStatement(`${root}l.mm0`, "mp", read, root)).toEqual({
      premises: ["𝒜 → ℬ", "𝒜"],
      conclusion: "ℬ",
    });
    expect(shownStatement(`${root}l.mm0`, "twice", read, root)).toEqual({
      premises: [],
      conclusion: "𝒜 → 𝒜",
    });
  });

  test("a theory is read once for all its statements", () => {
    const many = Array.from(
      { length: 200 },
      (_, i) => `theorem t${i} (p: wff): $ p → p $;`,
    );
    const big = new Map([[`${root}big.mm0`, [theory, ...many].join("\n")]]);
    let reads = 0;
    const counted = (uri: string) => {
      reads++;
      return big.get(uri);
    };
    for (let i = 0; i < 200; i++)
      expect(
        shownStatement(`${root}big.mm0`, `t${i}`, counted, root)?.conclusion,
      ).toBe("𝒜 → 𝒜");
    // Each statement's file once, and the theory joined once.
    expect(reads).toBeLessThan(210);
  });

  test("a theory declaring no surface syntax is left to translation", () => {
    const plain = new Map([
      [`${root}p.mm0`, theory.replace(/^--\| @syntax.*\n/gm, "")],
    ]);
    expect(
      shownStatement(`${root}p.mm0`, "mp", (u) => plain.get(u), root),
    ).toBeNull();
  });
});
