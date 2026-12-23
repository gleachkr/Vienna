import { expect, test } from "bun:test";
import { type Diagnostic, setDiagnostics } from "@codemirror/lint";
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";
import {
  countDiagnostics,
  hidesMessage,
  offsetOf,
  toEditorDiagnostics,
} from "../src/lsp/diagnostics";
import { type Settings, sanitize } from "../src/settings";
import { indexProject } from "../src/symbols";
import { groupByDir } from "../src/ui/files";
import { describedScore, matchedAt, rank, score } from "../src/ui/match";

test("ranking prefers exact names, then prefixes, then substrings", () => {
  const names = ["mp_and", "and_comm", "and", "comm_and", "a_n_d"];
  expect(rank("and", names, (x) => x)).toEqual([
    "and",
    "and_comm",
    "mp_and",
    "comm_and",
    "a_n_d",
  ]);
  expect(score("xyz", "and")).toBeNull();
});

test("an item is found by a word of its description, below its label", () => {
  const items = [
    { label: "Show preview", note: "a view, from the LaTeX plugin" },
    { label: "l_a_t_e_x", note: "" },
    { label: "latex_comm", note: "" },
  ];
  const found = rank(
    "latex",
    items,
    (x) => x.label,
    60,
    false,
    (x) => x.note,
  ).map((x) => x.label);
  expect(found).toEqual(["latex_comm", "Show preview", "l_a_t_e_x"]);
  // A word's start, not its middle, and never scattered.
  expect(describedScore("view", "a view, from")).not.toBeNull();
  expect(describedScore("iew", "a view, from")).toBeNull();
  expect(describedScore("avf", "a view, from")).toBeNull();
});

test("files are grouped under their directories, the top level first", () => {
  const groups = groupByDir(
    ["spec/tg/b.mm0", "spec/lean.mm0", "spec/tg/a.auf", "spec/ex/c.mm0"],
    "spec",
  );
  expect(groups.map((g) => g.dir)).toEqual(["", "ex", "tg"]);
  expect(groups[2]?.files.map((f) => f.name)).toEqual(["a.auf", "b.mm0"]);
});

test("the symbol index pairs theorems with their proof blocks", () => {
  const symbols = indexProject([
    {
      path: "x.mm0",
      text: "provable sort wff;\naxiom ax: $ a $;\ntheorem thm (a: wff): $ a $;\n",
    },
    {
      path: "x.auf",
      text: "lemma helper: $ a $\n---\nl1: $ a $ by ax\n\nthm\n---\nl1: $ a $ by helper\n",
    },
  ]);
  const byName = Object.fromEntries(symbols.map((s) => [s.name, s]));
  expect(byName.wff?.kind).toBe("sort");
  expect(byName.ax?.kind).toBe("axiom");
  expect(byName.thm?.proof?.path).toBe("x.auf");
  expect(byName.helper?.kind).toBe("lemma");
});

const diag = (
  line: number,
  start: number,
  end: number,
  severity?: lsp.DiagnosticSeverity,
  code?: string,
): lsp.Diagnostic => ({
  range: { start: { line, character: start }, end: { line, character: end } },
  message: "m",
  ...(severity ? { severity } : {}),
  ...(code ? { code } : {}),
});

test("diagnostic counts skip search-status placeholders", () => {
  expect(
    countDiagnostics([
      diag(0, 0, 1),
      diag(0, 0, 1, 2),
      diag(0, 0, 1, 2, "search-status"),
      diag(0, 0, 1, 3),
    ]),
  ).toEqual({ errors: 1, warnings: 1, goals: 0 });
});

test("open goals are counted apart from warnings", () => {
  expect(
    countDiagnostics([diag(0, 0, 1, 2), diag(0, 0, 1, 2, "OpenGoal")]),
  ).toEqual({ errors: 0, warnings: 1, goals: 1 });
});

test("diagnostic positions follow edits the server hasn't seen", () => {
  const synced = Text.of(["ab", "cd"]);
  expect(offsetOf(synced, { line: 1, character: 1 })).toBe(4);
  expect(offsetOf(synced, { line: 9, character: 9 })).toBe(5);
  const current = synced.toString();
  const insert = ChangeSet.of([{ from: 0, insert: "xx" }], current.length);
  const [d] = toEditorDiagnostics([diag(1, 0, 2)], synced, insert);
  expect(d).toMatchObject({ from: 5, to: 7, severity: "error" });
});

test("a problem's message stays while the problem does", () => {
  const problem = (from: number, message: string): Diagnostic => ({
    from,
    to: from + 3,
    severity: "error",
    message,
  });
  const empty = EditorState.create({ doc: "one two" });
  const state = empty.update(
    setDiagnostics(empty, [problem(4, "no two")]),
  ).state;
  const hides = (...now: Diagnostic[]) =>
    hidesMessage(state.update(setDiagnostics(state, now)), 4, 7);
  // Said again; with another elsewhere; with another there.
  expect(hides(problem(4, "no two"))).toBe(false);
  expect(hides(problem(0, "no one"), problem(4, "no two"))).toBe(false);
  expect(hides(problem(4, "no two"), problem(4, "nor this"))).toBe(false);
  // Gone, or another: as CodeMirror has it, which closes it.
  expect(hides()).toBeNull();
  expect(hides(problem(4, "not two"))).toBeNull();
  // An edit, too.
  expect(
    hidesMessage(state.update({ changes: { from: 0, insert: "x" } }), 4, 7),
  ).toBeNull();
});

test("settings keep only allowed values", () => {
  const defaults: Settings = { theme: "system", language: "browser" };
  expect(sanitize({ theme: "dark" })).toEqual({ ...defaults, theme: "dark" });
  expect(sanitize({ theme: "purple", extra: 1 })).toEqual(defaults);
  expect(sanitize(null)).toEqual(defaults);
  expect(sanitize({ language: "de" })).toEqual({
    ...defaults,
    language: "de",
  });
  expect(sanitize({ language: "fr" })).toEqual(defaults);
  // Kept, though not offered: the pseudolocale, for tests.
  expect(sanitize({ language: "en-XA" }).language).toBe("en-XA");
});

test("matched characters: one run for a substring, else in order", () => {
  expect(matchedAt("ax", "Apply ax_k")).toEqual([6, 7]);
  expect(matchedAt("APP", "Apply ax_k")).toEqual([0, 1, 2]);
  expect(matchedAt("ak", "Apply ax_k")).toEqual([0, 9]);
  expect(matchedAt("zz", "Apply ax_k")).toBeNull();
  expect(matchedAt("", "Apply")).toEqual([]);
  // Wherever score finds a match, matchedAt marks one, and vice versa.
  const pairs: Array<[string, string]> = [
    ["mp", "Apply mp"],
    ["xk", "ax_k"],
    ["q", "ax"],
  ];
  for (const [q, l] of pairs)
    expect(matchedAt(q, l) === null).toBe(score(q, l) === null);
});
