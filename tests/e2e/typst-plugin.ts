// The Typst and LaTeX plugins as a fixture repository serves them: their
// scripts built, and their pinned resources (a compiler, a renderer, fonts,
// a TeX bundle) beside them, plugin.json naming them there by the same
// hashes. The resources come from the CDN the plugin names, once, into
// tests/e2e/.cache (by hash), so later runs need no network. So does a
// font for the repository to carry.

import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { buildScript, scriptsOf } from "../../scripts/plugins";

const CACHE = resolve(import.meta.dir, ".cache");
const PLUGINS = resolve(import.meta.dir, "../../plugins");

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** A pinned file, from the cache or else its URL, checked. */
async function pinned(url: string, sha: string): Promise<ArrayBuffer> {
  const kept = Bun.file(join(CACHE, sha));
  if (await kept.exists()) return kept.arrayBuffer();
  console.log(`Fetching ${url} for a plugin's scenario (once)…`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  const bytes = await response.arrayBuffer();
  if ((await sha256(bytes)) !== sha)
    throw new Error(`${url} isn't the file its plugin pins.`);
  await mkdir(CACHE, { recursive: true });
  await Bun.write(join(CACHE, sha), bytes);
  return bytes;
}

/** Write plugins/`name` into `dir`, its resources beside it. */
async function pluginWithResources(name: string, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const descriptor = await Bun.file(
    join(PLUGINS, name, "plugin.json"),
  ).json();
  for (const script of await scriptsOf(name))
    await Bun.write(join(dir, script), await buildScript(name, script));
  const resources = [];
  for (const { url, sha256: sha, size } of descriptor.resources as Array<{
    url: string;
    sha256: string;
    size?: number;
  }>) {
    const name = basename(new URL(url).pathname);
    await Bun.write(join(dir, name), await pinned(url, sha));
    resources.push({ url: name, sha256: sha, size });
  }
  await Bun.write(
    join(dir, "plugin.json"),
    JSON.stringify({ ...descriptor, resources }, null, 2),
  );
}

export const typstPlugin = (dir: string) => pluginWithResources("typst", dir);
export const latexPlugin = (dir: string) => pluginWithResources("latex", dir);

/**
 * A font the plugin doesn't pin (New Computer Modern), for the repository
 * itself to carry: the plugin loads a repository's fonts too.
 */
export async function repositoryFont(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "NewCM10-Regular.otf"),
    await pinned(
      "https://cdn.jsdelivr.net/gh/typst/typst-assets@v0.14.2/files/fonts/NewCM10-Regular.otf",
      "79feac95755b8df2f0be45f55bdaf6c2b3b08f58b1f67518401cf235423e0b84",
    ),
  );
}
