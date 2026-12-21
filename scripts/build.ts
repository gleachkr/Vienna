// Production build: bundle the app from index.html into dist/ and copy the
// language server next to it, and Vienna's own plugins under plugins/. The
// output is a static site.
import { rm } from "node:fs/promises";
import { buildPlugins } from "./plugins";
import { copyVendor } from "./vendor";

await rm("dist", { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  minify: true,
  sourcemap: "linked",
  publicPath: "./",
  // Loaded only when needed: isomorphic-git, for plain git servers.
  splitting: true,
  // Lingui's catalogs come compiled; so its message compiler stays out.
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await copyVendor("dist");
// Its licence, and the notices of what it bundles, beside it.
for (const file of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"])
  await Bun.write(`dist/${file}`, Bun.file(file));
const plugins = await buildPlugins("dist");
console.log(
  `Built ${result.outputs.length} files into dist/, and ${plugins.length} plugin${plugins.length === 1 ? "" : "s"}`,
);
