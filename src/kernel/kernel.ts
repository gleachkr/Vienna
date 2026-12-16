// The kernel check: compile a theory with its proofs into an MMB, and have
// the verifier, a small checker apart from the compiler, check the MMB
// against the theory. It runs in its own worker (worker.js), since
// compiling a large theory takes a while. The worker starts when asked and
// stops once it has nothing left to do: compiling Lean0's theories takes
// the compiler's memory past 1.5 GB, which WebAssembly never gives back,
// and starting again costs well under a second.

import { fileName, plural } from "../text";
import { KERNEL_VENDOR_PATH } from "./vendor-path";

export interface KernelDiagnostic {
  severity?: string;
  message?: string;
  /** The file it lies in, a path of the file table. */
  file?: string;
  /** The error's name: `OpenGoal` for an open goal. */
  error?: string;
}

export interface Verdict {
  ok: boolean;
  phase: string;
  message: string;
  ms: number;
}

export type KernelResult =
  | { compiled: false; diagnostics: KernelDiagnostic[]; compileMs: number }
  | {
      compiled: true;
      diagnostics: KernelDiagnostic[];
      mmb: Uint8Array;
      verdict: Verdict;
      compileMs: number;
    };

export interface KernelRequest {
  files: Array<{ path: string; text: string }>;
  root: string;
  proof: string | null;
}

/** What to compile for a file: its theory, and the theory's proof file. */
export interface KernelTarget {
  /** The theory's path in the project. */
  root: string;
  proof: string | null;
}

/**
 * The theory a file belongs to: a `.mm0` itself, a `.auf` its `.mm0`
 * sibling. A proof file without a theory of its own (one that others
 * include) has none.
 */
export function kernelTarget(
  path: string,
  exists: (path: string) => boolean,
): KernelTarget | null {
  const stem = path.replace(/\.(mm0|auf)$/, "");
  if (stem === path) return null;
  const root = `${stem}.mm0`;
  const proof = `${stem}.auf`;
  if (!exists(root)) return null;
  return { root, proof: exists(proof) ? proof : null };
}

const seconds = (ms: number) =>
  ms < 100
    ? `${Math.max(1, Math.round(ms))} ms`
    : `${(ms / 1000).toFixed(1)} s`;

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** One line saying how a kernel check of `root` went. */
export function describe(root: string, result: KernelResult): string {
  const theory = fileName(root);
  if (!result.compiled) {
    const goals = result.diagnostics.filter((d) => d.error === "OpenGoal");
    const errors = result.diagnostics.filter(
      (d) => d.severity === "error" && d.error !== "OpenGoal",
    );
    const counts = [
      errors.length ? plural(errors.length, "error") : "",
      goals.length ? plural(goals.length, "open goal") : "",
    ].filter(Boolean);
    // Open goals need no example: the count says it all.
    const first =
      errors[0] ?? result.diagnostics.find((d) => d.error !== "OpenGoal");
    const where = first?.file ? `${fileName(first.file)}: ` : "";
    const what = first?.message?.split("\n")[0] ?? "";
    return `${theory} didn't compile${counts.length ? ` (${counts.join(", ")})` : ""}${what ? `. First: ${where}${what}` : ""}`;
  }
  const { verdict } = result;
  if (!verdict.ok)
    return `The kernel rejected ${theory}: ${verdict.message} (${verdict.phase})`;
  return `The kernel verified ${theory}: ${size(result.mmb.length)}, compiled in ${seconds(result.compileMs)}, checked in ${seconds(verdict.ms)}`;
}

type Pending = {
  resolve: (result: KernelResult) => void;
  reject: (error: Error) => void;
};

/** The kernel's worker, started on first use. */
export class Kernel {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(
    private readonly workerUrl = new URL(
      `${KERNEL_VENDOR_PATH}worker.js`,
      document.baseURI,
    ),
  ) {}

  run(request: KernelRequest): Promise<KernelResult> {
    const worker = this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...request });
    });
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerUrl, { type: "module" });
    worker.addEventListener("message", (event: MessageEvent) => {
      const { id, error, ...result } = event.data ?? {};
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (!this.pending.size) this.stop();
      if (error !== undefined) pending.reject(new Error(String(error)));
      else pending.resolve(result as KernelResult);
    });
    // A worker that fails to load, or crashes, or answers unreadably:
    // everything waiting fails, and the next request starts a new one.
    const fail = (error: Error) => {
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
      this.stop();
    };
    worker.addEventListener("error", (event) =>
      fail(new Error(event.message || "The kernel failed to start.")),
    );
    worker.addEventListener("messageerror", () =>
      fail(new Error("The kernel's answer couldn't be read.")),
    );
    this.worker = worker;
    return worker;
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
