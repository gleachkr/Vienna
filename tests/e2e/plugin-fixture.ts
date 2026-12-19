// A plugin as a fixture repository serves it: its scripts built, and its
// pinned resources (a compiler, a renderer, fonts, a TeX bundle) beside
// them, plugin.json naming them there by the same hashes. The resources come from the CDN the plugin names, once, into
// tests/e2e/.cache (by hash), so later runs need no network. So does a
// font for the repository to carry.

import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { buildScript, scriptsOf } from "@aufbau/vienna-plugin/build";

const CACHE = resolve(import.meta.dir, ".cache");

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** A pinned file, from the cache or else its URL, checked. */
export async function pinned(url: string, sha: string): Promise<ArrayBuffer> {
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

/** Build the plugin in `source` into `dir`, its resources beside it. */
export async function pluginWithResources(
  source: string,
  dir: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const descriptor = await Bun.file(join(source, "plugin.json")).json();
  for (const script of scriptsOf(descriptor))
    await Bun.write(join(dir, script), await buildScript(source, script));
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
