// Production build: bundle the app from index.html into dist/ and copy the
// language server next to it. The output is a static site.
import { rm } from "node:fs/promises";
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
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await copyVendor("dist");
console.log(`Built ${result.outputs.length} files into dist/`);
