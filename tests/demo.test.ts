import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { loadCompiler } from "@aufbau/compiler";
import { loadVerifier } from "@aufbau/verifier";

// The arithmetic demo (examples/arithmetic) must keep compiling with the
// compiler Vienna ships, so the welcome screen never offers a broken
// example. Each theory is compiled with its proofs, from the same file
// table Vienna would build.

const dir = resolve(import.meta.dir, "../examples/arithmetic");
const names = (await readdir(dir)).filter((name) =>
  /\.(mm0|auf)$/.test(name),
);
const files = await Promise.all(
  names.map(async (name) => ({
    path: `/${name}`,
    text: await Bun.file(resolve(dir, name)).text(),
  })),
);
const compiler = await loadCompiler();
const verifier$ = loadVerifier();

// The exercises are left open on purpose: their only diagnostics should be
// open goals, one per exercise.
const EXERCISES = "exercises.mm0";
const isOpenGoal = (d: { error?: string }) => d.error === "OpenGoal";

test("the demo's exercises are open goals, and nothing else", async () => {
  const theory = await Bun.file(resolve(dir, EXERCISES)).text();
  const exercises = [...theory.matchAll(/^theorem /gm)].length;
  const result = compiler.compileFiles({ files, root: `/${EXERCISES}` });
  const diagnostics = result.diagnostics ?? [];
  const others = diagnostics
    .filter((d) => !isOpenGoal(d))
    .map((d) => `${d.file}: ${d.severity}: ${d.message}`);
  expect(others).toEqual([]);
  expect(diagnostics.length).toBe(exercises);
});

test("the demo's exercises can all be done", async () => {
  const solutions = await Bun.file(
    resolve(import.meta.dir, "demo/exercises-solutions.auf"),
  ).text();
  const result = compiler.compileFiles({
    files: [...files, { path: "/solutions.auf", text: solutions }],
    root: `/${EXERCISES}`,
    proof: "/solutions.auf",
  });
  const problems = (result.diagnostics ?? []).map(
    (d) => `${d.file}: ${d.severity}: ${d.message}`,
  );
  expect({ ok: result.ok, problems }).toEqual({ ok: true, problems: [] });
});

for (const root of names.filter(
  (name) => name.endsWith(".mm0") && name !== EXERCISES,
)) {
  test(`the demo's ${root} compiles with its proofs, and verifies`, async () => {
    const result = compiler.compileFiles({ files, root: `/${root}` });
    const problems = (result.diagnostics ?? []).map(
      (d) => `${d.file}: ${d.severity}: ${d.message}`,
    );
    expect({ ok: result.ok, problems }).toEqual({ ok: true, problems: [] });
    // The kernel checks the MMB against the theory joined with its imports.
    const verifier = await verifier$;
    const verdict = verifier.verifyPair(
      result.joinedMm0 as string,
      result.mmbBytes as Uint8Array,
    );
    expect({ ok: verdict.ok, message: verdict.message }).toEqual({
      ok: true,
      message: "ok",
    });
  });
}
