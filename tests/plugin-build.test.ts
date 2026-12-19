import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { buildPlugin } from "@aufbau/vienna-plugin/build";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** A plugin's folder, written from `files`; removed after `run`. */
async function plugin(
  files: Record<string, string | Uint8Array>,
  run: (dir: string, out: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "plugin-"));
  try {
    for (const [name, contents] of Object.entries(files))
      await Bun.write(join(dir, name), contents);
    await run(dir, join(dir, "out"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the reference builder", () => {
  const wasm = new Uint8Array([0, 97, 115, 109, 1]);
  const json = (resource: object) =>
    JSON.stringify({
      name: "T",
      api: 1,
      main: "worker.js",
      views: [{ id: "v", title: "V", main: "view.js" }],
      resources: [
        resource,
        { url: "https://cdn.example.org/x.wasm", sha256: "0".repeat(64) },
      ],
    });

  test("classic scripts, a ?worker as text, its own resources checked", async () => {
    await plugin(
      {
        "plugin.json": json({
          url: "lib/x.wasm",
          sha256: sha256(wasm),
          size: 5,
        }),
        "worker.ts":
          'import source from "./engine.ts?worker";\nimport { twice } from "./lib";\npostMessage(twice(source.length));\n',
        "engine.ts": 'postMessage("engine " + import.meta.url);\n',
        "lib.ts": "export const twice = (n: number) => 2 * n;\n",
        "view.ts": 'document.title = "view";\n',
        "lib/x.wasm": wasm,
        LICENSE: "Licence.",
      },
      async (dir, out) => {
        const written = await buildPlugin(dir, out, { minify: false });
        expect(written.sort()).toEqual(
          [
            "LICENSE",
            "lib/x.wasm",
            "plugin.json",
            "view.js",
            "worker.js",
          ].sort(),
        );
        const worker = await Bun.file(join(out, "worker.js")).text();
        // One classic script: nothing imported, the engine in it as text.
        expect(worker).not.toMatch(/^\s*import /m);
        expect(worker).toContain("engine ");
        expect(worker).toContain("about:blank");
        expect(await readdir(join(out, "lib"))).toEqual(["x.wasm"]);
      },
    );
  });

  test("from a folder named relative to here, as the CLI is given it", async () => {
    await plugin(
      {
        "plugin.json": JSON.stringify({ api: 1, main: "worker.js" }),
        "worker.ts":
          'import source from "./engine.ts?worker";\npostMessage(source);\n',
        "engine.ts": 'postMessage("engine");\n',
      },
      async (dir, out) => {
        const here = process.cwd();
        process.chdir(dirname(dir));
        try {
          await buildPlugin(basename(dir), out);
        } finally {
          process.chdir(here);
        }
        expect(await Bun.file(join(out, "worker.js")).text()).toContain(
          "engine",
        );
      },
    );
  });

  test("a resource that isn't the file pinned is refused", async () => {
    await plugin(
      {
        "plugin.json": json({ url: "x.wasm", sha256: "1".repeat(64) }),
        "worker.ts": "postMessage(1);\n",
        "view.ts": "postMessage(1);\n",
        "x.wasm": wasm,
      },
      async (dir, out) => {
        await expect(buildPlugin(dir, out)).rejects.toThrow(
          "isn't the file plugin.json pins",
        );
      },
    );
  });
});
