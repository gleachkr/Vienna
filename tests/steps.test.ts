import { describe, expect, test } from "bun:test";
import { aufBlocks } from "@aufbau/vienna-project/auf";
import type { BlockMarks } from "@aufbau/vienna-project/marks";
import { haltsOf, stepStatuses } from "@aufbau/vienna-project/steps";

const proof = [
  "chain",
  "-----",
  "l1: $ a $ by refl",
  "l2: $ b $ by shaky",
  "l3: $ c $ by trans [#1, l1]",
  "l4: $ d $ by trans [trans [l3, l2], #2]",
  "l5: $ e $ by trans [(x := $ l2 $) l1]",
  "l6: $ f $",
  "l7: $ g $ by trans [l1, refl [shaky []]]",
].join("\n");
const [block] = aufBlocks(proof);
const sound = (name: string) =>
  name === "shaky" ? false : ["refl", "trans"].includes(name) ? true : null;
const statuses = (marks: BlockMarks | null, halt?: string) => {
  if (!block) throw new Error("no proof");
  return [...stepStatuses(block, marks, halt, sound).values()];
};

describe("how a proof's lines stand", () => {
  test("by what Aufbau says, and what they rest on, however deep", () => {
    expect(statuses({ lines: {} })).toEqual([
      "proved",
      "rests",
      "proved",
      "rests",
      "proved",
      "open",
      "rests",
    ]);
    const error = { status: "error", message: "" } as const;
    expect(
      statuses({
        lines: { l1: error, l2: { status: "goal", message: "" } },
      }),
    ).toEqual([
      "failing",
      "open",
      "rests",
      "rests",
      "rests",
      "open",
      "rests",
    ]);
  });

  test("no word on lines Aufbau hasn't checked", () => {
    expect(statuses(null)).toEqual(Array(7).fill(null));
    expect(
      statuses({ block: { status: "error", message: "" }, lines: {} }),
    ).toEqual(Array(7).fill(null));
    // It stopped at l3, a syntax error there.
    expect(
      statuses({ lines: { l3: { status: "error", message: "" } } }, "l3"),
    ).toEqual(["proved", "rests", "failing", null, null, null, null]);
  });

  test("a syntax error stops the reading of its proof, no other does", () => {
    const at = (line: number, code: string) => ({
      range: { start: { line, character: 0 }, end: { line, character: 1 } },
      message: "",
      code,
    });
    expect([...haltsOf(proof, [at(4, "ExpectedLineEnd")])]).toEqual([
      ["chain", "l3"],
    ]);
    expect([...haltsOf(proof, [at(4, "ConclusionMismatch")])]).toEqual([]);
  });
});
