#!/usr/bin/env bun
// vienna-plugin build [dir] [out] [--no-minify]: the plugin in `dir` (by
// default here) as Vienna fetches it, into `out` (by default dist/).

import { buildPlugin } from "./build";

const args = process.argv.slice(2);
const [command, ...rest] = args;
const minify = !rest.includes("--no-minify");
const [dir = ".", out = "dist"] = rest.filter((a) => !a.startsWith("--"));
if (command !== "build") {
  console.error("vienna-plugin build [dir] [out] [--no-minify]");
  process.exit(2);
}
try {
  const written = await buildPlugin(dir, out, { minify });
  console.log(`Built ${written.length} files into ${out}: ${written.join(", ")}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
