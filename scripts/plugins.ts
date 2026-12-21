// Vienna's own plugins (plugins/<name>/), built as any plugin may be, by
// @aufbau/vienna-plugin's builder (packages/plugin): each a plugin.json,
// and a script for each file it names, x.js bundled from x.ts into one
// classic script. They ship with the site, not the app:
// the build writes them to dist/plugins/, and a repository names one by
// URL (https://grahamlk.me/Vienna/plugins/<name>/), as it would anyone
// else's. The dev server builds them on request.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPlugin,
  buildScript as built,
  builtPluginJson,
  scriptsOf as scriptsIn,
} from "@aufbau/vienna-plugin/build";

const ROOT = join(import.meta.dir, "..", "plugins");

/** The plugins in plugins/, by folder name. */
export async function pluginNames(): Promise<string[]> {
  const entries = await readdir(ROOT, { withFileTypes: true }).catch(
    () => [],
  );
  // A folder without a plugin.json (lib/, shared code) isn't one.
  const names = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const plugins = await Promise.all(
    names.map((name) => Bun.file(join(ROOT, name, "plugin.json")).exists()),
  );
  return names.filter((_, i) => plugins[i]).sort();
}

/** The scripts a plugin's plugin.json names: its worker, panels, views. */
export async function scriptsOf(name: string): Promise<string[]> {
  return scriptsIn(await Bun.file(join(ROOT, name, "plugin.json")).json());
}

/** One of a plugin's scripts (`worker.js`, say), bundled from its .ts. */
export function buildScript(
  name: string,
  script: string,
  minify = true,
): Promise<string> {
  return built(join(ROOT, name), script, { minify });
}

/** Write every plugin into `dir`/plugins/<name>/. */
export async function buildPlugins(dir: string): Promise<string[]> {
  const names = await pluginNames();
  for (const name of names)
    await buildPlugin(join(ROOT, name), join(dir, "plugins", name));
  return names;
}

/** For the dev server: a plugin's file, built now, or null. */
export async function servePlugin(
  pathname: string,
): Promise<Response | null> {
  const match =
    /^\/plugins\/([a-z0-9-]+)\/(plugin\.json|[a-z0-9-]+\.js)?$/.exec(
      pathname,
    );
  if (!match) return null;
  const [, name = "", file = "plugin.json"] = match;
  if (!(await pluginNames()).includes(name)) return null;
  if (file !== "plugin.json" && !(await scriptsOf(name)).includes(file))
    return null;
  // Any page may load them, as from GitHub Pages.
  const headers = { "access-control-allow-origin": "*" };
  // As the build writes it: with its translations.
  if (file === "plugin.json")
    return new Response(await builtPluginJson(join(ROOT, name)), {
      headers: { ...headers, "content-type": "application/json" },
    });
  return new Response(await buildScript(name, file, false), {
    headers: { ...headers, "content-type": "text/javascript" },
  });
}
