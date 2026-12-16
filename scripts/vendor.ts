// Copies the Aufbau packages the page runs in workers, unbundled, under
// `<out>/vendor/`:
//
// - the language server's worker, loader and WebAssembly, into
//   `aufbau-lsp/<version>/` (see src/lsp/vendor-path.ts). The worker loads
//   `./index.js`, `./host.js` and `./lsp.wasm` relative to itself, so the
//   package ships as-is rather than through the bundler.
// - the kernel check's worker (src/kernel/worker.js), with the compiler
//   and the verifier beside it in `compiler/` and `verifier/`, into
//   `aufbau-kernel/<version>/` (see src/kernel/vendor-path.ts).
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { KERNEL_VENDOR_PATH } from "../src/kernel/vendor-path";
import { LSP_VENDOR_PATH } from "../src/lsp/vendor-path";

const LSP_FILES = ["index.js", "host.js", "worker.js", "lsp.wasm"];
const COMPILER_FILES = ["index.js", "host.js", "compiler.wasm"];
const VERIFIER_FILES = ["index.js", "host.js", "verifier.wasm"];

async function copyPackage(
  name: string,
  files: readonly string[],
  target: string,
): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const file of files) {
    await cp(join("node_modules", "@aufbau", name, file), join(target, file));
  }
}

export async function copyVendor(outDir: string): Promise<void> {
  await copyPackage("lsp", LSP_FILES, join(outDir, LSP_VENDOR_PATH));
  const kernel = join(outDir, KERNEL_VENDOR_PATH);
  await copyPackage("compiler", COMPILER_FILES, join(kernel, "compiler"));
  await copyPackage("verifier", VERIFIER_FILES, join(kernel, "verifier"));
  await cp(join("src", "kernel", "worker.js"), join(kernel, "worker.js"));
}
