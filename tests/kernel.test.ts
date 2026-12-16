import { expect, test } from "bun:test";
import {
  describe as describeResult,
  kernelTarget,
} from "../src/kernel/kernel";

const project = new Set(["a.mm0", "a.auf", "lib.auf", "d/b.mm0"]);
const exists = (path: string) => project.has(path);

test("a file's theory is the .mm0 beside it, with its proof file", () => {
  expect(kernelTarget("a.auf", exists)).toEqual({
    root: "a.mm0",
    proof: "a.auf",
  });
  expect(kernelTarget("a.mm0", exists)).toEqual({
    root: "a.mm0",
    proof: "a.auf",
  });
  expect(kernelTarget("d/b.mm0", exists)).toEqual({
    root: "d/b.mm0",
    proof: null,
  });
});

test("a proof file others include has no theory to compile", () => {
  expect(kernelTarget("lib.auf", exists)).toBeNull();
  expect(kernelTarget("README.md", exists)).toBeNull();
});

test("the result says what happened in one line", () => {
  const mmb = new Uint8Array(61_704);
  const verdict = { ok: true, phase: "verify", message: "ok", ms: 8.4 };
  expect(
    describeResult("d/numerals.mm0", {
      compiled: true,
      diagnostics: [],
      mmb,
      verdict,
      compileMs: 312,
    }),
  ).toBe(
    "The kernel verified numerals.mm0: 60 KB, compiled in 0.3 s, checked in 8 ms",
  );
  expect(
    describeResult("a.mm0", {
      compiled: true,
      diagnostics: [],
      mmb,
      verdict: { ...verdict, ok: false, message: "bad proof" },
      compileMs: 1,
    }),
  ).toBe("The kernel rejected a.mm0: bad proof (verify)");
  expect(
    describeResult("exercises.mm0", {
      compiled: false,
      compileMs: 1,
      diagnostics: [
        {
          severity: "warning",
          error: "OpenGoal",
          file: "/exercises.auf",
          message: "open goal: this step is still to be proved\ntheorem: x",
        },
        { severity: "warning", error: "OpenGoal", file: "/exercises.auf" },
      ],
    }),
  ).toBe("exercises.mm0 didn't compile (2 open goals)");
  expect(
    describeResult("a.mm0", {
      compiled: false,
      compileMs: 1,
      diagnostics: [
        {
          severity: "error",
          file: "/d/a.auf",
          message: "type mismatch\nmore",
        },
        { severity: "warning", error: "OpenGoal" },
      ],
    }),
  ).toBe(
    "a.mm0 didn't compile (1 error, 1 open goal). First: a.auf: type mismatch",
  );
});
