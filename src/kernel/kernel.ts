// The kernel check: compile a theory with its proofs into an MMB, and have
// the verifier, a small checker apart from the compiler, check the MMB
// against the theory. It runs in its own worker (worker.js), since
// compiling a large theory takes a while. The worker starts when asked and
// stops once it has nothing left to do: compiling Lean0's theories takes
// the compiler's memory past 1.5 GB, which WebAssembly never gives back,
// and starting again costs well under a second.

import { i18n } from "../i18n";
import { fileName, tenths } from "../text";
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
    ? i18n.t(
        "{time} ms",
        { time: Math.max(1, Math.round(ms)) },
        { comment: "Milliseconds." },
      )
    : i18n.t(
        "{time} s",
        { time: tenths(ms / 1000) },
        { comment: "Seconds." },
      );

const size = (bytes: number) =>
  bytes < 1024
    ? i18n.t("{count, plural, one {{size} byte} other {{size} bytes}}", {
        count: bytes,
        size: bytes,
      })
    : bytes < 1024 * 1024
      ? i18n.t(
          "{size} KB",
          { size: Math.round(bytes / 1024) },
          { comment: "Kilobytes." },
        )
      : i18n.t(
          "{size} MB",
          { size: tenths(bytes / 1024 / 1024) },
          { comment: "Megabytes." },
        );

/** One line saying how a kernel check of `root` went. */
export function describe(root: string, result: KernelResult): string {
  const theory = fileName(root);
  if (!result.compiled) {
    const goals = result.diagnostics.filter((d) => d.error === "OpenGoal");
    const errors = result.diagnostics.filter(
      (d) => d.severity === "error" && d.error !== "OpenGoal",
    );
    const failed =
      errors.length && goals.length
        ? i18n.t(
            "{theory} didn't compile ({errors, plural, one {# error} other {# errors}}, {goals, plural, one {# open goal} other {# open goals}})",
            { theory, errors: errors.length, goals: goals.length },
          )
        : errors.length
          ? i18n.t(
              "{theory} didn't compile ({errors, plural, one {# error} other {# errors}})",
              { theory, errors: errors.length },
            )
          : goals.length
            ? i18n.t(
                "{theory} didn't compile ({goals, plural, one {# open goal} other {# open goals}})",
                { theory, goals: goals.length },
              )
            : i18n.t("{theory} didn't compile", { theory });
    // Open goals need no example: the count says it all.
    const first =
      errors[0] ?? result.diagnostics.find((d) => d.error !== "OpenGoal");
    const where = first?.file ? `${fileName(first.file)}: ` : "";
    const what = first?.message?.split("\n")[0] ?? "";
    return what
      ? i18n.t(
          "{failed}. First: {problem}",
          { failed, problem: `${where}${what}` },
          {
            comment:
              "{failed} says a theory didn't compile; {problem} is the first error, from the checker.",
          },
        )
      : failed;
  }
  const { verdict } = result;
  if (!verdict.ok)
    return i18n.t(
      "The kernel rejected {theory}: {reason} ({phase})",
      { theory, reason: verdict.message, phase: verdict.phase },
      { comment: "{reason} and {phase} are the kernel's own words." },
    );
  return i18n.t(
    "The kernel verified {theory}: {size}, compiled in {compile}, checked in {check}",
    {
      theory,
      size: size(result.mmb.length),
      compile: seconds(result.compileMs),
      check: seconds(verdict.ms),
    },
    {
      comment:
        "{size} is the compiled file's size; {compile} and {check} are times.",
    },
  );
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
      fail(new Error(event.message || i18n.t("The kernel failed to start."))),
    );
    worker.addEventListener("messageerror", () =>
      fail(new Error(i18n.t("The kernel's answer couldn't be read."))),
    );
    this.worker = worker;
    return worker;
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
