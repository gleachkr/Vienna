// A reference builder for a plugin: from a folder with a `plugin.json`,
// the plugin as Vienna fetches it. Any tooling will do that produces the
// same (README.md, "What Vienna loads"); this is Bun's, which Vienna's own
// plugins use.
//
// Each script plugin.json names (`main`, each panel's and view's), `x.js`,
// is `x.ts` bundled into one classic script: a plugin's scripts start from
// blob: URLs, so they can't import, and `import.meta` isn't theirs. A
// script may `import source from "./y.ts?worker"`: y.ts bundled too, as
// text, for a worker it starts from a blob: URL (a plugin can't fetch its
// own files). Resources plugin.json names by a relative URL are copied
// beside it, each checked against the hash (and size) it pins.

import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { PluginJson } from "./plugin-json";

export interface BuildOptions {
  minify?: boolean;
}

/** The scripts a plugin.json names: its worker's, its panels', its views'. */
export function scriptsOf(json: PluginJson): string[] {
  return [
    json.main,
    ...[...(json.panels ?? []), ...(json.views ?? [])].map((f) => f.main),
  ];
}

/** The resources a plugin.json names by a path of its own, not a URL. */
export function localResources(json: PluginJson) {
  return (json.resources ?? []).filter((r) => !/^[a-z][a-z0-9+.-]*:/i.test(r.url));
}

/** One script (`worker.js`), bundled from its .ts in `dir`. */
export async function buildScript(
  dir: string,
  script: string,
  options: BuildOptions = {},
): Promise<string> {
  return bundle(join(dir, script.replace(/\.js$/, ".ts")), options.minify ?? true);
}

/** Build the plugin in `dir` into `out`: plugin.json, its scripts, its own resources. */
export async function buildPlugin(
  dir: string,
  out: string,
  options: BuildOptions = {},
): Promise<string[]> {
  const json = (await Bun.file(join(dir, "plugin.json")).json()) as PluginJson;
  await mkdir(out, { recursive: true });
  const written = ["plugin.json"];
  await Bun.write(join(out, "plugin.json"), Bun.file(join(dir, "plugin.json")));
  for (const script of scriptsOf(json)) {
    await mkdir(dirname(join(out, script)), { recursive: true });
    await Bun.write(join(out, script), await buildScript(dir, script, options));
    written.push(script);
  }
  for (const resource of localResources(json)) {
    const from = join(dir, resource.url);
    const bytes = await readFile(from);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== resource.sha256.toLowerCase())
      throw new Error(
        `${resource.url} isn't the file plugin.json pins: its SHA-256 is ${sha256}, not ${resource.sha256}.`,
      );
    if (resource.size !== undefined && bytes.length !== resource.size)
      throw new Error(
        `${resource.url} isn't the file plugin.json pins: it's ${bytes.length} bytes, not ${resource.size}.`,
      );
    await mkdir(dirname(join(out, resource.url)), { recursive: true });
    await copyFile(from, join(out, resource.url));
    written.push(resource.url);
  }
  // Its licence and notices, if it has them, travel with it.
  for (const file of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"])
    if (await Bun.file(join(dir, file)).exists()) {
      await copyFile(join(dir, file), join(out, basename(file)));
      written.push(file);
    }
  return written;
}

async function bundle(path: string, minify: boolean): Promise<string> {
  // Absolute, as Bun names what it resolves.
  const entry = resolve(path);
  // `import source from "./x.ts?worker"`, in the script itself: x.ts
  // bundled first (Bun won't bundle from inside a bundle's plugin).
  const workers = new Map<string, string>();
  for (const m of (await Bun.file(entry).text()).matchAll(
    /from\s+"(\.[^"]+)\?worker"/g,
  )) {
    const path = join(dirname(entry), m[1] as string);
    workers.set(path, await bundle(path, minify));
  }
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify,
    // A classic script can't say `import.meta`; a bundled library may
    // (wasm-bindgen's glue, for where its module is by default).
    define: { "import.meta.url": '"about:blank"' },
    plugins: [
      {
        name: "worker-source",
        setup(build) {
          build.onResolve({ filter: /\?worker$/ }, (args) => ({
            path: join(args.resolveDir, args.path.replace(/\?worker$/, "")),
            namespace: "worker-source",
          }));
          build.onLoad({ filter: /.*/, namespace: "worker-source" }, (args) => {
            const source = workers.get(args.path);
            if (source === undefined)
              throw new Error(
                `${args.path}: only the script itself may import ?worker.`,
              );
            return {
              contents: `export default ${JSON.stringify(source)};`,
              loader: "js",
            };
          });
        },
      },
    ],
    });
  } catch (error) {
    // Bun may throw its errors rather than return them.
    const errors = (error as { errors?: unknown[] }).errors;
    throw new Error(
      `Couldn't build ${entry}:\n${(errors ?? [error]).map(String).join("\n")}`,
    );
  }
  const output = result.outputs[0];
  if (!result.success || !output)
    throw new Error(`Couldn't build ${entry}:\n${result.logs.join("\n")}`);
  return output.text();
}
