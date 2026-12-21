// A transport to the Aufbau language server running in a Web Worker. This
// speaks the same small protocol as `@aufbau/lsp`'s worker.js:
//
//   page -> worker: { type: "send", message } | { type: "reset" }
//                 | { type: "files", files }
//   worker -> page: { type: "ready" } | { type: "message", message }
//                 | { type: "error", error }
//
// The server asks for a progress token (`window/workDoneProgress/create`)
// before reporting a long check; the transport grants it here, since
// @codemirror/lsp-client answers requests it doesn't know with an error.
//
// The worker and its WebAssembly are served unbundled from vendor/, so the
// app's bundle never has to carry the 20 MB server.

import type { Transport } from "@codemirror/lsp-client";
import { i18n } from "../i18n";
import { LSP_VENDOR_PATH } from "./vendor-path";

/** A file the server reads as from a disk: one no open document stands for. */
export interface ServerFile {
  /** The URI's path: `file:///lib/a.mm0` is `/lib/a.mm0`. */
  path: string;
  /** Null removes the file. */
  text: string | null;
  /** Raised whenever `text` changes. */
  version: number;
}

export interface WorkerTransport extends Transport {
  /** Resolves when the server's WebAssembly is instantiated. */
  ready: Promise<void>;
  /** Give the server files to read for imports and includes. */
  setFiles(files: ServerFile[]): void;
  /** Called if the server fails after starting. */
  onFailure?: (error: Error) => void;
  terminate(): void;
}

/** The server's request for a progress token, which needs only an answer. */
function progressRequest(message: string): number | string | null {
  if (!message.includes("window/workDoneProgress/create")) return null;
  try {
    const parsed = JSON.parse(message);
    return parsed.method === "window/workDoneProgress/create" &&
      parsed.id !== undefined
      ? parsed.id
      : null;
  } catch {
    return null;
  }
}

export function startLanguageServer(
  workerUrl = new URL(`${LSP_VENDOR_PATH}worker.js`, document.baseURI),
): WorkerTransport {
  const worker = new Worker(workerUrl, { type: "module" });
  // The engine's diagnostics in the person's language, where it has it
  // ("en", "de"); any other it ignores, staying English.
  worker.postMessage({ type: "locale", locale: i18n.locale });
  const handlers = new Set<(message: string) => void>();
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  worker.addEventListener("message", (event: MessageEvent) => {
    const data = event.data;
    if (!data) return;
    if (data.type === "message") {
      const id = progressRequest(data.message);
      if (id !== null) {
        const answer = { jsonrpc: "2.0", id, result: null };
        worker.postMessage({ type: "send", message: JSON.stringify(answer) });
        return;
      }
      for (const handler of handlers) handler(data.message);
    } else if (data.type === "ready") {
      resolveReady();
    } else if (data.type === "error") {
      fail(new Error(String(data.error)));
    }
  });
  let started = false;
  void ready.then(() => {
    started = true;
  });
  const fail = (error: Error) => {
    if (started) transport.onFailure?.(error);
    else rejectReady(error);
  };
  worker.addEventListener("error", (event) => {
    fail(new Error(event.message || i18n.t("The language server failed.")));
  });
  worker.addEventListener("messageerror", () => {
    fail(
      new Error(
        i18n.t("A message from the language server couldn't be read."),
      ),
    );
  });

  const transport: WorkerTransport = {
    ready,
    send(message) {
      worker.postMessage({ type: "send", message });
    },
    setFiles(files) {
      if (files.length) worker.postMessage({ type: "files", files });
    },
    subscribe(handler) {
      handlers.add(handler);
    },
    unsubscribe(handler) {
      handlers.delete(handler);
    },
    terminate() {
      worker.terminate();
    },
  };
  return transport;
}
