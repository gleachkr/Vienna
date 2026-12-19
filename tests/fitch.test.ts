import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSpec, SurfaceLanguage } from "@aufbau/syntax";
import { aufBlocks } from "@aufbau/vienna-project/auf";
import { marksOf } from "@aufbau/vienna-project/marks";
import { joinedTheory, theoryUri } from "@aufbau/vienna-project/theory";
import {
  type FitchLine,
  type FitchRoles,
  fitchProof,
  fitchRoles,
  isAssumptionRule,
  ruleShapes,
  spellingFor,
  statementOf,
  tidyFormula,
} from "../plugins/fitch/fitch";
import {
  citationProblems,
  lowerRefs,
  readFitchText,
} from "../plugins/fitch/fitch-text";
import { fitchToAuf } from "../plugins/fitch/forward";
import { fitchSource } from "../plugins/fitch/reverse";

// forallx: Calgary, from Aufbau-Server, and proofs in the shape its Fitch
// translator writes them (tests/fixtures/fitch).
const DIR = join(import.meta.dir, "fixtures", "fitch");
const root = `${pathToFileURL(DIR).href}/`;
const read = (uri: string) => {
  try {
    return readFileSync(new URL(uri), "utf8");
  } catch {
    return undefined;
  }
};
const proofs = read(`${root}proofs.auf`) as string;
const theory = joinedTheory(theoryUri(`${root}proofs.auf`), read, root);
const language = new SurfaceLanguage(parseSpec(theory ?? "").spec);
const roles = fitchRoles(language.spec) as FitchRoles;

function proof(name: string) {
  const block = aufBlocks(proofs).find((b) => b.name === name);
  if (!block) throw new Error(`no block ${name}`);
  return fitchProof(language, roles, block);
}

/** A proof as text: bars, formula, justification. */
const show = (lines: FitchLine[]) =>
  lines.map((l) =>
    `${"|".repeat(l.depth + 1)} ${l.formula}${l.bar ? " _" : ""} : ${l.rule} ${l.refs.join(",")}`.trimEnd(),
  );

describe("the Fitch view", () => {
  test("reads the theory's roles", () => {
    expect(theory).not.toBeNull();
    expect(roles).toEqual({
      turnstile: "nd",
      join: "join",
      empty: "emp",
      assumption: "AS",
      judgement: "judgement",
    });
    const arithmetic = parseSpec("sort wff; term imp (a b: wff): wff;");
    expect(fitchRoles(arithmetic.spec)).toEqual({
      missing: ["turnstile", "context-join", "assumption"],
    });
  });

  test("puts premises in the main proof, under a bar", () => {
    expect(show(proof("mp").lines)).toEqual([
      "| ph → ps : AS",
      "| ph _ : AS",
      "| ps : →E 1,2",
    ]);
  });

  test("nests subproofs by their assumptions, citing them as ranges", () => {
    const lines = proof("kcomb").lines;
    expect(show(lines)).toEqual([
      "|| ph _ : AS",
      "||| ps _ : AS",
      "||| ph : R 1",
      "|| ps → ph : →I 2–3",
      "| ph → (ps → ph) : →I 1–4",
    ]);
    expect(lines.map((l) => l.opens)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  test("starts a sibling subproof for each case", () => {
    const lines = proof("orcomm").lines;
    expect(show(lines)).toEqual([
      "| ph ∨ ps _ : AS",
      "|| ph _ : AS",
      "|| ps ∨ ph : ∨I 2",
      "|| ps _ : AS",
      "|| ps ∨ ph : ∨I 4",
      "| ps ∨ ph : ∨E 1,2–3,4–5",
    ]);
    expect(lines[3]?.opens).toBe(true);
  });

  test("reads quantifiers, displayed as the textbook writes them", () => {
    expect(show(proof("exelim").lines)).toEqual([
      "| ∃xF(x) : AS",
      "| ∀x(F(x) → G(x)) _ : AS",
      "|| F(a) _ : AS",
      "|| F(a) → G(a) : ∀E 2",
      "|| G(a) : →E 4,3",
      "|| ∃xG(x) : ∃I 5",
      "| ∃xG(x) : ∃E 1,3–6",
    ]);
  });

  test("keeps a line it can't read, as written", () => {
    const text = `mp
----
l1: $ (ph → ps) ; ph ⊢ ph → ps $ by AS []
l2: $ (ph → ps) ; ph ⊢ ph ∧∧ $ by AS []
l3: $ (ph → ps) ; ph ⊢ ps $ by imp_elim [l1, l2]
`;
    const block = aufBlocks(text)[0];
    if (!block) throw new Error("no block");
    const lines = fitchProof(language, roles, block).lines;
    expect(lines[1]?.formula).toBe("(ph → ps) ; ph ⊢ ph ∧∧");
    expect(lines[1]?.problem).toBeString();
    expect(lines[2]?.refs).toEqual(["1", "2"]);
  });
});

describe("reading an .auf file", () => {
  test("finds blocks, lines over several lines, bindings and references", () => {
    const blocks = aufBlocks(`-- a comment
lemma lq (a: wff):
  $ a $ > $ a $
---
l1: $ a $ by keep (x := $ a $) [#1, inner [l0,
  #2]] -- and [this]
other
-----
l1: $ a $ by ?
`);
    expect(blocks.map((b) => [b.name, b.header])).toEqual([
      ["lq", 1],
      ["other", 6],
    ]);
    expect(blocks[0]?.lines).toEqual([
      {
        label: "l1",
        math: " a ",
        rule: "keep",
        refs: ["#1", "inner [l0,\n  #2]"],
        first: 4,
        last: 5,
        column: 0,
      },
    ]);
    expect(blocks[1]?.lines[0]?.rule).toBe("?");
  });
});

describe("what Aufbau says, as marks", () => {
  const at = (
    line: number,
    severity: 1 | 2 | 3 | 4,
    message: string,
    code?: string,
  ) => ({
    range: {
      start: { line, character: 0 },
      end: { line, character: 4 },
    },
    severity,
    message,
    ...(code ? { code } : {}),
  });

  test("fall on the proof lines, by label, or on the block", () => {
    // mp: header on line 0, l1 to l3 on lines 2 to 4; kcomb's l3 on 10.
    const marks = marksOf(proofs, [
      at(4, 1, "doesn't follow"),
      at(4, 2, "and a warning"),
      at(0, 1, "the last line isn't the theorem"),
      at(10, 2, "open", "OpenGoal"),
      at(3, 3, "a hint, not shown"),
      at(2, 4, "search", "search-status"),
    ]);
    expect(marks).toEqual({
      mp: {
        block: {
          status: "error",
          message: "the last line isn't the theorem",
        },
        lines: {
          l3: { status: "error", message: "doesn't follow\nand a warning" },
        },
      },
      kcomb: { lines: { l3: { status: "goal", message: "open" } } },
    });
  });
});

describe("Carnap's Fitch text", () => {
  const isAssumption = (rule: string) =>
    isAssumptionRule(language.spec, roles, rule);

  test("reads steps, subproofs, siblings and ranges", () => {
    const read = readFitchText(
      [
        "ph ∨ ps :AS",
        "",
        "    ph :PR",
        "    ps ∨ ph :∨I 2",
        "    ps :AS",
        "    ps ∨ ph :∨I 4",
        "ps ∨ ph :∨E 1, 2-3 4-5",
      ].join("\n"),
      isAssumption,
    );
    expect(read.problems).toEqual([]);
    expect(
      read.lines.map((l) => [l.step, l.line, l.path, l.openFrom, l.columns]),
    ).toEqual([
      [1, 0, [0], 0, []],
      [2, 2, [0, 1], 0, [4]],
      [3, 3, [0, 1], 1, [4]],
      [4, 4, [0, 2], 0, [4]],
      [5, 5, [0, 2], 1, [4]],
      [6, 6, [0], 0, []],
    ]);
    expect(read.lines[5]?.refs).toEqual([
      { step: 1, from: null },
      { step: 3, from: 2 },
      { step: 5, from: 4 },
    ]);
  });

  test("says what's wrong with a line", () => {
    const read = readFitchText(
      ["ph :AS", "    ps :AS", "  ps", "ph :R 9 x"].join("\n"),
      isAssumption,
    );
    expect(read.problems.map((p) => [p.line, p.message])).toEqual([
      [
        2,
        "This line's indentation matches no subproof it could close back to.",
      ],
      [2, "No justification: write `:rule` after the formula."],
      [3, "9 isn't an earlier line."],
      [3, '"x" isn\'t a line or a range of lines.'],
    ]);
  });

  test("goes to an .auf block and back, the same proof", () => {
    for (const block of aufBlocks(proofs)) {
      const before = fitchProof(language, roles, block);
      const source = fitchSource(before.lines);
      expect(source.readOnly).toBeUndefined();
      const auf = fitchToAuf(
        readFitchText(source.text, isAssumption),
        spellingFor(language, roles, block.name),
      );
      expect(auf.unread).toEqual([]);
      const again = aufBlocks(
        `${block.name}\n----\n${auf.lines.join("\n")}\n`,
      )[0];
      if (!again) throw new Error("no block");
      expect(show(fitchProof(language, roles, again).lines)).toEqual(
        show(before.lines),
      );
    }
  });

  test("is written as the engine reads it, from what a student types", () => {
    const auf = fitchToAuf(
      readFitchText("P :AS\nQ :AS\nP & Q :&I 1 2\nQ :", isAssumption),
      spellingFor(language, roles, "conj"),
    );
    expect(auf.lines).toEqual([
      "l1: $ P (snil) ; Q (snil) ⊢ P (snil) $ by AS []",
      "l2: $ P (snil) ; Q (snil) ⊢ Q (snil) $ by AS []",
      "l3: $ P (snil) ; Q (snil) ⊢ ((P (snil)) ∧ (Q (snil))) $ by and_intro [l1, l2]",
      "l4: $ P (snil) ; Q (snil) ⊢ Q (snil) $ by ?",
    ]);
  });

  test("isn't offered for a proof it can't say", () => {
    const text = `mp
----
l1: $ (ph → ps) ; ph ⊢ ph → ps $ by AS []
l2: $ (ph → ps) ; ph ⊢ ps $ by imp_elim [l1, #1]
`;
    const block = aufBlocks(text)[0];
    if (!block) throw new Error("no block");
    const source = fitchSource(fitchProof(language, roles, block).lines);
    expect(source.readOnly).toBe(
      "Line 2 cites #1, which a Fitch proof can't.",
    );
  });
});

describe("citations in Fitch text", () => {
  const isAssumption = (rule: string) =>
    isAssumptionRule(language.spec, roles, rule);
  const shapes = ruleShapes(language, roles);
  const shapeOf = (rule: string) =>
    shapes.get(language.spec.ruleAliases.get(rule) ?? rule);
  const problems = (lines: string[]) =>
    citationProblems(
      readFitchText(lines.join("\n"), isAssumption),
      shapeOf,
    ).map((p) => [p.line, p.message]);

  test("take a subproof as a range where the rule wants one", () => {
    expect(
      problems([
        "ph ∨ ps :AS",
        "    ph :AS",
        "    ps ∨ ph :∨I 2",
        "    ps :AS",
        "    ps ∨ ph :∨I 4",
        "ps ∨ ph :∨E 1 3 5",
      ]),
    ).toEqual([
      [
        5,
        "∨E wants a subproof here: cite it as a range, from its assumption to its last line (3 alone is one line).",
      ],
      [
        5,
        "∨E wants a subproof here: cite it as a range, from its assumption to its last line (5 alone is one line).",
      ],
    ]);
  });

  test("can't reach into a closed subproof, or range over what isn't one", () => {
    expect(
      problems([
        "ph :AS",
        "    ps :AS",
        "    ph :R 1",
        "ps → ph :→I 2-3",
        "ph :R 3",
        "ps → ph :→I 1-3",
      ]),
    ).toEqual([
      [4, "Line 3 is inside a subproof that has closed."],
      [
        5,
        "1-3 isn't a subproof: a range runs from a subproof's first line to its last, once it has closed.",
      ],
    ]);
  });

  test("give a range's last lines where it supplies several premises", () => {
    const read = readFitchText(
      "ph :AS\n    ps :AS\n    a :R\n    b :R\nc :¬I 2-4",
      isAssumption,
    );
    const line = read.lines[4];
    if (!line) throw new Error("no line");
    const magnus = {
      premises: 2,
      slots: [{ kind: "range" as const, premises: [0, 1] }],
    };
    expect(lowerRefs(line, magnus)).toEqual([3, 4]);
    expect(lowerRefs(line, shapeOf("¬I"))).toEqual([4]);
  });

  test("the statement, and tidied formulas, as the theory displays them", () => {
    expect(statementOf(language, roles, "exelim")).toBe(
      "∃xF(x); ∀x(F(x) → G(x)) ⊢ ∃xG(x)",
    );
    expect(tidyFormula(language, "conj", "P & Q")).toBe("P ∧ Q");
    expect(tidyFormula(language, "conj", "P &")).toBeNull();
  });
});
