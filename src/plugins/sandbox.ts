// Where a plugin runs: a worker started inside a sandboxed frame, so both
// have an opaque origin and can't reach Vienna's storage, tokens or page.
// The frame's content security policy, written here, lets the worker reach
// exactly the hosts its plugin.json declares, and no others. Vienna
// fetches the plugin's code itself and posts it in; the frame starts the
// worker from a blob: URL.
//
// Over the channel to the frame (strings are JSON-RPC, as LSP sends them):
//
//   Vienna -> frame: { code, port, resources } once, then on `port`:
//                    { message }
//   frame -> Vienna, on `port`: { message } | { error }
//
// The worker's script is PRELUDE, then the plugin's code. The prelude gives
// it `vienna.resource(url)`: its pinned resources (resources.ts), by the URL
// its plugin.json gives, as ArrayBuffers; and `vienna.resources()`, all of
// them, a Map by URL in plugin.json's order. They come as the worker's first
// message, which the prelude takes before the plugin's own listener sees
// anything. WebAssembly may be compiled ('wasm-unsafe-eval'): it can do no
// more than the script that loads it, and a compiler may well be one.

import type { Transport } from "@codemirror/lsp-client";
import { i18n } from "../i18n";

/** The `connect-src` sources for a plugin's declared hosts. */
export function connectSources(network: readonly string[]): string {
  if (!network.length) return "'none'";
  if (network.includes("*")) return "*";
  return network.map((host) => `https://${host}`).join(" ");
}

function frameDocument(network: readonly string[]): string {
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'",
    "worker-src blob:",
    `connect-src ${connectSources(network)}`,
  ].join("; ");
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<script>
addEventListener("message", function start(event) {
  // Only Vienna's message starts it: another frame could post first.
  if (event.source !== parent) return;
  const { code, port, resources } = event.data || {};
  if (typeof code !== "string" || !port) return;
  removeEventListener("message", start);
  try {
    const url = URL.createObjectURL(new Blob([${JSON.stringify(PRELUDE)}, code], { type: "text/javascript" }));
    const worker = new Worker(url);
    const given = resources instanceof Map ? resources : new Map();
    worker.postMessage({ viennaResources: given }, [...given.values()]);
    worker.onmessage = (e) => port.postMessage({ message: e.data });
    worker.onerror = (e) => port.postMessage({ error: e.message || "the plugin failed" });
    port.onmessage = (e) => worker.postMessage(e.data.message);
  } catch (error) {
    port.postMessage({ error: String(error) });
  }
});
</script>`;
}

/** Run in the worker before the plugin's code: `vienna.resource(url)`. */
const PRELUDE = `(() => {
  let give;
  const ready = new Promise((resolve) => { give = resolve; });
  self.addEventListener("message", (event) => {
    const data = event.data;
    if (data && typeof data === "object" && "viennaResources" in data) {
      event.stopImmediatePropagation();
      give(data.viennaResources);
    }
  });
  self.vienna = Object.freeze({
    async resource(url) {
      const all = await ready;
      const bytes = all.get(url);
      if (!bytes) throw new Error("No resource " + url + " in plugin.json.");
      return bytes;
    },
    async resources() {
      return await ready;
    },
  });
})();
`;

export interface SandboxedPlugin extends Transport {
  /** Called when the plugin fails: its worker throws, or won't start. */
  onFailure?: (message: string) => void;
  stop(): void;
}

/** Start `code` as a plugin's worker, sandboxed, and talk to it. */
export async function startSandboxed(
  code: string,
  network: readonly string[],
  title: string,
  resources: ReadonlyMap<string, ArrayBuffer> = new Map(),
): Promise<SandboxedPlugin> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "plugin-frame";
  frame.title = i18n.t(
    "{title} (plugin)",
    { title },
    {
      comment: "A plugin's name: the title of the hidden frame it runs in.",
    },
  );
  frame.hidden = true;
  frame.srcdoc = frameDocument(network);
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener("load", () => resolve(), { once: true }),
  );
  document.body.append(frame);
  await loaded;

  const channel = new MessageChannel();
  const handlers = new Set<(message: string) => void>();
  const plugin: SandboxedPlugin = {
    send(message) {
      channel.port1.postMessage({ message });
    },
    subscribe(handler) {
      handlers.add(handler);
    },
    unsubscribe(handler) {
      handlers.delete(handler);
    },
    stop() {
      channel.port1.close();
      frame.remove();
    },
  };
  channel.port1.onmessage = (event: MessageEvent) => {
    const data = event.data as { message?: unknown; error?: unknown };
    if (typeof data?.message === "string") {
      for (const handler of handlers) handler(data.message);
    } else if (data?.error !== undefined) {
      plugin.onFailure?.(String(data.error));
    }
  };
  // The frame's origin is opaque: "*" is the only target that reaches it.
  frame.contentWindow?.postMessage(
    { code, port: channel.port2, resources: new Map(resources) },
    "*",
    [channel.port2, ...resources.values()],
  );
  return plugin;
}
