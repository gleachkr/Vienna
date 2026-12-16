// The kernel check, in a Web Worker: compile a theory and its proofs with
// @aufbau/compiler, then check the MMB against the theory, joined with its
// imports, with @aufbau/verifier. Served unbundled, beside the two packages
// (see scripts/vendor.ts), so the page's bundle never carries their
// WebAssembly; loaded only when first asked.
//
//   page -> worker: { id, files: [{ path, text }], root, proof }
//   worker -> page: { id, compiled, diagnostics, mmb?, verdict? }
//                 | { id, error }
//
// `compiled` is the compiler's verdict, and `diagnostics` its problems;
// once compiled, `mmb` holds the MMB and `verdict` the verifier's answer.

import { loadCompiler } from "./compiler/index.js";
import { loadVerifier } from "./verifier/index.js";

const ready = Promise.all([loadCompiler(), loadVerifier()]);

self.addEventListener("message", async (event) => {
  const { id, files, root, proof } = event.data;
  try {
    const [compiler, verifier] = await ready;
    const started = performance.now();
    const result = compiler.compileFiles({ files, root, proof });
    const compileMs = performance.now() - started;
    if (!result.ok || !result.mmbBytes || result.joinedMm0 === undefined) {
      self.postMessage({
        id,
        compiled: false,
        diagnostics: result.diagnostics ?? [],
        compileMs,
      });
      return;
    }
    const verdict = verifier.verifyPair(result.joinedMm0, result.mmbBytes);
    const mmb = result.mmbBytes;
    self.postMessage(
      {
        id,
        compiled: true,
        diagnostics: result.diagnostics ?? [],
        mmb,
        compileMs,
        verdict: {
          ok: verdict.ok,
          phase: verdict.phase,
          message: verdict.message,
          ms: verdict.durationMs,
        },
      },
      [mmb.buffer],
    );
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
