import { describe, expect, test } from "bun:test";
import { aufBlocks } from "@aufbau/vienna-project/auf";
import {
  blueprint,
  nodeAt,
  type Report,
} from "@aufbau/vienna-project/blueprint";
import { bundleAt, ROW } from "../plugins/blueprint/layout";
import {
  bundled,
  drawn,
  folded,
  folds,
  LIMIT,
  neighborhood,
  pathsOf,
  reduce,
  startScope,
  tally,
  toDraw,
} from "../plugins/blueprint/scope";

const root = "file:///p/";
const base = `--| The rules.
sort wff;
term imp (a b: wff): wff;
axiom ax (a: wff): $ a $;
axiom mp (a b: wff): $ a $ > $ imp a b $ > $ b $;
--| The first.
--| @lint none
theorem first (p: wff): $ p $;
theorem second (p: wff): $ p $;
`;
const top = `import "base.mm0";

theorem third (p: wff): $ p $;
theorem fourth (p: wff): $ p $;
`;
const baseProofs = `first
-----
l1: $ p $ by ax

second
------
l1: $ p $ by first
l2: $ p $ by mp [l1, l1]
`;
const topProofs = `helper
------
l1: $ p $ by second

third
-----
l1: $ p $ by helper
l2: $ p $ by first
`;

const texts = new Map([
  [`${root}base.mm0`, base],
  [`${root}top.mm0`, top],
  [`${root}base.auf`, baseProofs],
  [`${root}top.auf`, topProofs],
]);

const clean = (): Report => ({ blocks: {}, lines: [] });
const allChecked = () =>
  new Map([...texts.keys()].map((uri) => [uri, clean()] as const));

describe("the blueprint", () => {
  test("has each theorem and lemma, and what each proof cites", () => {
    const print = blueprint(texts, allChecked(), root);
    expect(print.nodes.map((n) => n.id)).toEqual([
      "base.mm0#ax",
      "base.mm0#mp",
      "base.mm0#first",
      "base.mm0#second",
      "top.mm0#third",
      "top.mm0#fourth",
      "top.auf#helper",
    ]);
    expect(print.paths).toEqual(["base.mm0", "top.mm0", "top.auf"]);
    const byName = new Map(print.nodes.map((n) => [n.name, n]));
    expect(byName.get("second")?.uses).toEqual(["base.mm0#first"]);
    expect(byName.get("second")?.axioms).toEqual(["base.mm0#mp"]);
    expect(byName.get("first")?.axioms).toEqual(["base.mm0#ax"]);
    // An axiom: given.
    expect(byName.get("mp")?.kind).toBe("axiom");
    expect(byName.get("mp")?.status).toBe("proved");
    expect(byName.get("mp")?.complete).toBe(true);
    expect(byName.get("third")?.uses).toEqual([
      "top.auf#helper",
      "base.mm0#first",
    ]);
    expect(byName.get("helper")?.kind).toBe("lemma");
    expect(byName.get("first")?.doc).toBe("The first.");
    expect(byName.get("first")?.stated).toEqual({
      uri: `${root}base.mm0`,
      line: 7,
    });
    expect(byName.get("third")?.proof).toEqual({
      uri: `${root}top.auf`,
      line: 4,
    });
  });

  test("reads citations however deep, and labels as labels", () => {
    const proofs = `${topProofs}
fourth
------
second: $ p $ by helper
l2: $ p $ by mp [mp (a := $ first [x] $) [ax [], third
  []], second]
`;
    const deep = new Map(texts).set(`${root}top.auf`, proofs);
    const reports = allChecked();
    const fourth = () =>
      blueprint(deep, reports, root).nodes.find((n) => n.name === "fourth");
    // Not `second`, a line here, nor `first`, in math.
    expect(fourth()?.uses).toEqual(["top.auf#helper", "top.mm0#third"]);
    expect(fourth()?.axioms).toEqual(["base.mm0#mp", "base.mm0#ax"]);
    expect(fourth()?.complete).toBe(true);
    // What's cited deep down counts for how far it's proved.
    reports.set(`${root}top.auf`, {
      blocks: {
        third: { lines: { l2: { status: "error", message: "No." } } },
      },
      lines: [],
    });
    expect(fourth()?.status).toBe("proved");
    expect(fourth()?.complete).toBe(false);
  });

  test("says how far each has got", () => {
    let print = blueprint(texts, new Map(), root);
    expect(
      print.nodes.every(
        (n) =>
          n.kind === "axiom" ||
          n.status === "unchecked" ||
          n.status === "missing",
      ),
    ).toBe(true);
    expect(print.nodes.find((n) => n.name === "fourth")?.status).toBe(
      "missing",
    );

    print = blueprint(texts, allChecked(), root);
    const status = (name: string) => print.nodes.find((n) => n.name === name);
    expect(status("third")?.status).toBe("proved");
    expect(status("third")?.complete).toBe(true);

    // A goal left in second: third, which rests on it by way of helper,
    // is proved but not all the way down.
    const reports = allChecked();
    reports.set(`${root}base.auf`, {
      blocks: {
        second: {
          lines: { l2: { status: "goal", message: "A goal.\nMore." } },
        },
      },
      lines: [],
    });
    print = blueprint(texts, reports, root);
    expect(status("second")?.status).toBe("open");
    expect(status("second")?.message).toBe("A goal.");
    expect(status("helper")?.complete).toBe(false);
    expect(status("third")?.status).toBe("proved");
    expect(status("third")?.complete).toBe(false);
    expect(status("first")?.complete).toBe(true);

    // A fault in a statement fails the theorem, whatever its proof.
    reports.set(`${root}top.mm0`, {
      blocks: {},
      lines: [{ line: 2, mark: { status: "error", message: "Bad." } }],
    });
    print = blueprint(texts, reports, root);
    expect(status("third")?.status).toBe("failing");
    expect(status("fourth")?.status).toBe("missing");
  });

  test("finds the theorem at a place in a file", () => {
    const print = blueprint(texts, allChecked(), root);
    expect(nodeAt(print, texts, `${root}top.auf`, 6)).toBe("top.mm0#third");
    expect(nodeAt(print, texts, `${root}top.auf`, 1)).toBe("top.auf#helper");
    expect(nodeAt(print, texts, `${root}base.mm0`, 8)).toBe(
      "base.mm0#second",
    );
    expect(nodeAt(print, texts, `${root}base.mm0`, 1)).toBe(null);
  });
});

test("a lemma's header may run over many lines", () => {
  const hypotheses = Array.from({ length: 40 }, (_, i) => `  $ p${i} $ >`);
  const text = [
    "lemma long (p: wff):",
    ...hypotheses,
    "  $ q $",
    "----",
    "l1: $ q $ by ax",
  ].join("\n");
  expect(aufBlocks(text).map((b) => [b.name, b.header])).toEqual([
    ["long", 0],
  ]);
});

describe("what's drawn", () => {
  test("leaves out the edges implied by others", () => {
    expect(
      reduce([
        ["a", "b"],
        ["b", "c"],
        ["a", "c"],
        ["c", "d"],
        ["a", "d"],
      ]),
    ).toEqual([
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
    ]);
  });

  test("folds a theorem cited by just one other into it", () => {
    const node = (id: string) => ({
      id,
      label: id,
      kind: "theorem" as const,
      group: "g",
    });
    // a and b are only on the way to c; c and d are both cited by e and f.
    const drawing = {
      nodes: ["a", "b", "c", "d", "e", "f"].map(node),
      edges: [
        ["a", "b"],
        ["b", "c"],
        ["c", "e"],
        ["c", "f"],
        ["d", "e"],
        ["d", "f"],
      ] as Array<[string, string]>,
    };
    // Only lemmas, unless any theorem may fold.
    expect([...folds(drawing)]).toEqual([]);
    expect([...folds(drawing, true)]).toEqual([["c", ["b", "a"]]]);
    const lemmas = {
      ...drawing,
      nodes: drawing.nodes.map((n) =>
        n.id === "a" ? { ...n, lemma: true } : n,
      ),
    };
    // a, a lemma, folds into b, a theorem, which stays.
    expect([...folds(lemmas)]).toEqual([["b", ["a"]]]);
    const closed = folded(drawing, new Set(), true);
    expect(closed.nodes.map((n) => [n.id, n.folded ?? []])).toEqual([
      ["c", ["b", "a"]],
      ["d", []],
      ["e", []],
      ["f", []],
    ]);
    expect(closed.edges).toEqual([
      ["c", "e"],
      ["c", "f"],
      ["d", "e"],
      ["d", "f"],
    ]);
    // Opened, they're drawn, in c's region.
    const opened = folded(drawing, new Set(["c"]), true);
    expect(opened.edges).toEqual(drawing.edges);
    expect(
      opened.nodes.filter((n) => n.fold === "c").map((n) => n.id),
    ).toEqual(["a", "b", "c"]);
  });

  test("bundles where every one of some is cited by every one of others", () => {
    const node = (id: string) => ({
      id,
      label: id,
      kind: "theorem" as const,
      group: "g",
    });
    // s and r are each cited by t, u and v; w cites s alone.
    const edges: Array<[string, string]> = [];
    for (const a of ["s", "r"])
      for (const b of ["t", "u", "v"]) edges.push([a, b]);
    edges.push(["s", "w"]);
    const drawing = {
      nodes: ["r", "s", "t", "u", "v", "w"].map(node),
      edges,
    };
    const out = bundled(drawing);
    expect(out.stacks).toEqual([
      { id: "stack:0a", members: ["r", "s"] },
      { id: "stack:0b", members: ["t", "u", "v"] },
    ]);
    expect(out.bundles).toEqual([
      { id: "stack:0", from: "stack:0a", to: "stack:0b" },
    ]);
    // Every citation is kept; the layout draws the bundled ones as one.
    expect(out.edges).toEqual(edges);
    // Two by two saves only three: still worth it; one by many isn't one.
    expect(
      bundled({
        nodes: ["a", "b", "c"].map(node),
        edges: [
          ["a", "b"],
          ["a", "c"],
        ],
      }).stacks,
    ).toBeUndefined();
  });

  test("a selection's citations, along the edges drawn", () => {
    const edges: Array<[string, string]> = [
      ["first", "second"],
      ["second", "helper"],
      ["helper", "third"],
      ["other", "helper"],
    ];
    // helper cites second; third cites helper: their own edges.
    expect(pathsOf(edges, "helper", ["second"], ["third"])).toEqual({
      edges: [
        ["second", "helper"],
        ["helper", "third"],
      ],
      via: [],
    });
    // third cites first too, which the drawing shows by way of second and
    // helper; not by way of other, which first doesn't reach.
    expect(pathsOf(edges, "third", ["helper", "first"], [])).toEqual({
      edges: [
        ["first", "second"],
        ["second", "helper"],
        ["helper", "third"],
      ],
      via: ["second"],
    });
  });

  test("is every theorem, or for a large project its files", () => {
    const print = blueprint(texts, allChecked(), root);
    expect(startScope(print.nodes)).toEqual({ kind: "all" });
    const all = drawn(print.nodes, { kind: "all" });
    // third cites first directly, but by way of helper and second too.
    expect(all.edges).toEqual([
      ["base.mm0#first", "base.mm0#second"],
      ["top.auf#helper", "top.mm0#third"],
      ["base.mm0#second", "top.auf#helper"],
    ]);
    const files = drawn(print.nodes, { kind: "files" });
    expect(files.nodes.map((n) => n.id)).toEqual(["file:base", "file:top"]);
    expect(files.edges).toEqual([["file:base", "file:top"]]);
    const many = Array.from({ length: LIMIT + 1 }, () => print.nodes[0]);
    expect(startScope(many as never)).toEqual({ kind: "files" });
  });

  test("a theorem's neighborhood: what it rests on, what rests on it", () => {
    const print = blueprint(texts, allChecked(), root);
    const labels = (id: string, depth: number | null = null) =>
      drawn(print.nodes, { kind: "neighborhood", id, depth })
        .nodes.map((n) => n.label)
        .sort();
    // All the way: third rests on first by way of second and helper.
    expect(labels("base.mm0#first")).toEqual([
      "first",
      "helper",
      "second",
      "third",
    ]);
    expect(labels("top.auf#helper")).toEqual([
      "first",
      "helper",
      "second",
      "third",
    ]);
    expect(labels("top.mm0#fourth")).toEqual(["fourth"]);
    // So many citations away: from third, helper and first, then second.
    expect(labels("top.mm0#third", 1)).toEqual(["first", "helper", "third"]);
    expect(labels("top.mm0#third", 2)).toEqual([
      "first",
      "helper",
      "second",
      "third",
    ]);
    expect(labels("base.mm0#first", 1)).toEqual(["first", "second", "third"]);
    // Where it stops: third cites helper, which cites second, not drawn.
    expect(
      drawn(print.nodes, {
        kind: "neighborhood",
        id: "top.mm0#third",
        depth: 1,
      }).clipped,
    ).toEqual([{ id: "top.auf#helper", side: "uses", count: 1 }]);
    expect(
      drawn(print.nodes, {
        kind: "neighborhood",
        id: "top.mm0#third",
        depth: null,
      }).clipped,
    ).toEqual([]);
  });

  test("too large a neighborhood: those nearest, a step at a time", () => {
    // A chain t0 → t1 → … : from the middle, LIMIT/2 steps either way
    // would be all of them.
    const chain = Array.from({ length: LIMIT * 2 }, (_, i) => ({
      id: `t${i}`,
      uses: i ? [`t${i - 1}`] : [],
    }));
    const found = neighborhood(chain as never, `t${LIMIT}`);
    expect(found.within).toBe(Math.floor((LIMIT - 1) / 2));
    expect(found.ids.size).toBe(1 + 2 * (found.within ?? 0));
    expect(neighborhood(chain as never, "t0").within).toBe(LIMIT - 1);
  });
});

test("a bundle's edge meets its stack between rows, clear of the rows' own", () => {
  // Nothing else on that side: the middle line.
  expect(bundleAt(2, [])).toBe(ROW);
  expect(bundleAt(5, [])).toBe(2 * ROW);
  // Rows 0 and 1 have lines of their own: the line under them, not between.
  expect(bundleAt(4, [ROW / 2, ROW * 1.5])).toBe(3 * ROW);
  // Never a row's middle, though row 0 has nothing there.
  expect(bundleAt(2, [ROW * 1.5])).toBe(ROW);
});

describe("axioms", () => {
  // second cites ax directly too, though first, which it cites, does.
  const files = new Map(texts);
  files.set(`${root}base.auf`, `${baseProofs}l3: $ p $ by ax\n`);
  const all = blueprint(files, new Map(), root).nodes;

  test("are drawn only when asked for, and only if cited", () => {
    const ids = (nodes: typeof all) => nodes.map((n) => n.id);
    expect(ids(toDraw(all, { definitions: false, axioms: false }))).toEqual(
      ids(all.filter((n) => n.kind !== "axiom")),
    );
    expect(ids(toDraw(all, { definitions: false, axioms: true }))).toEqual(
      ids(all),
    );
    // No proof cites ax now: it isn't drawn.
    const uncited = blueprint(
      new Map([[`${root}base.mm0`, base]]),
      new Map(),
      root,
    ).nodes;
    expect(
      toDraw(uncited, { definitions: false, axioms: true }).some(
        (n) => n.kind === "axiom",
      ),
    ).toBe(false);
  });

  test("are cited as theorems are, the edges reduced with theirs", () => {
    const nodes = toDraw(all, { definitions: false, axioms: true });
    const drawing = drawn(nodes, { kind: "all" });
    expect(drawing.nodes.find((n) => n.id === "base.mm0#ax")?.kind).toBe(
      "axiom",
    );
    expect(drawing.edges).toContainEqual(["base.mm0#ax", "base.mm0#first"]);
    expect(drawing.edges).toContainEqual(["base.mm0#mp", "base.mm0#second"]);
    // By way of first.
    expect(drawing.edges).not.toContainEqual([
      "base.mm0#ax",
      "base.mm0#second",
    ]);
    // An axiom's neighborhood: what rests on it.
    const { ids } = neighborhood(nodes, "base.mm0#mp", null);
    expect([...ids].sort()).toEqual([
      "base.mm0#mp",
      "base.mm0#second",
      "top.auf#helper",
      "top.mm0#third",
    ]);
    // Not in the files' graph, nor the tally.
    expect(drawn(nodes, { kind: "files" }).edges).toEqual(
      drawn(toDraw(all, { definitions: false, axioms: false }), {
        kind: "files",
      }).edges,
    );
    const counted = Object.values(tally(nodes)).reduce((a, b) => a + b, 0);
    expect(counted).toBe(all.filter((n) => n.kind !== "axiom").length);
  });
});

describe("definitions", () => {
  const theory = `sort nat;
provable sort wff;
term zero: nat;
term suc (n: nat): nat;
term eq (a b: nat): wff;
--| One.
def one: nat = $ suc zero $;
prefix one: $1$ prec max;
def two: nat = $ suc 1 $;
def three: nat;
def four: nat;
axiom refl (a: nat): $ eq a a $;
theorem two_is: $ eq two (suc 1) $;
theorem three_is: $ eq three three $;
theorem shadowed (one: nat): $ eq one one $;
`;
  const proofs = `def three = $ suc two $

two_is
------
l1: $ eq two (suc 1) $ by refl

lemma tidy (x: nat): $ eq x three $
----------------------------------
l1: $ eq x three $ by refl
`;
  const files = new Map([
    [`${root}num.mm0`, theory],
    [`${root}num.auf`, proofs],
  ]);
  const print = blueprint(files, new Map(), root);
  const byName = new Map(print.nodes.map((n) => [n.name, n]));

  test("are nodes, in the order written, defined or not", () => {
    expect(print.nodes.map((n) => [n.name, n.kind])).toEqual([
      ["one", "definition"],
      ["two", "definition"],
      ["three", "definition"],
      ["four", "definition"],
      ["refl", "axiom"],
      ["two_is", "theorem"],
      ["three_is", "theorem"],
      ["shadowed", "theorem"],
      ["tidy", "lemma"],
    ]);
    expect(byName.get("one")?.statement).toBe("suc zero");
    expect(byName.get("one")?.doc).toBe("One.");
    expect(byName.get("one")?.status).toBe("proved");
    // Its body from the proof file.
    expect(byName.get("three")?.statement).toBe("suc two");
    expect(byName.get("three")?.status).toBe("proved");
    expect(byName.get("three")?.proof).toEqual({
      uri: `${root}num.auf`,
      line: 0,
    });
    // No body anywhere.
    expect(byName.get("four")?.status).toBe("missing");
  });

  test("are mentioned by name or by notation, not by a variable's name", () => {
    const mentions = (name: string) => byName.get(name)?.mentions ?? [];
    expect(mentions("two")).toEqual(["num.mm0#one"]);
    expect(mentions("three")).toEqual(["num.mm0#two"]);
    expect(mentions("two_is").sort()).toEqual(["num.mm0#one", "num.mm0#two"]);
    expect(mentions("three_is")).toEqual(["num.mm0#three"]);
    expect(mentions("shadowed")).toEqual([]);
    expect(mentions("tidy")).toEqual(["num.mm0#three"]);
  });

  test("are drawn joined to what mentions them, reduced apart", () => {
    const drawing = drawn(print.nodes, { kind: "all" });
    expect(drawing.nodes.find((n) => n.id === "num.mm0#one")?.kind).toBe(
      "definition",
    );
    // two_is mentions one and two, and two mentions one: one → two_is goes.
    expect(drawing.edges).toContainEqual(["num.mm0#two", "num.mm0#two_is"]);
    expect(drawing.edges).not.toContainEqual([
      "num.mm0#one",
      "num.mm0#two_is",
    ]);
    // Without the definitions, nothing of them.
    const without = drawn(
      print.nodes.filter((n) => n.kind !== "definition"),
      { kind: "all" },
    );
    expect(without.edges).toEqual([]);
  });

  test("are in a neighborhood, and out of the tally", () => {
    const near = neighborhood(print.nodes, "num.mm0#three", 1);
    expect([...near.ids].sort()).toEqual([
      "num.auf#tidy",
      "num.mm0#three",
      "num.mm0#three_is",
      "num.mm0#two",
    ]);
    // three_is and shadowed; four, not defined, isn't counted.
    expect(tally(print.nodes).missing).toBe(2);
  });
});
