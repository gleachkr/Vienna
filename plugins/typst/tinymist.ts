// Tinymist, Typst's language server, run inside the Typst plugin's worker
// (an experimental setting): its WebAssembly build, pinned as a resource
// (for now the one shiki-tinymist ships; later one built from Tinymist's
// own repository), its glue bundled. The plugin is its client: it passes
// on the .typ files' sync and the requests it answers, and gives it the
// files it reads.
//
// The server reads through its client: a file it lacks it names in a
// `tinymist/fs/watch` request, and the client answers with the content
// (`tinymist/fsChange`, base64, or the reason there's none), and again
// when the content changes. Packages it asks for by `resolveFn`, which
// names a folder, whose files it then reads the same way.
//
// It runs its work as events (`sendEvent`) the client hands back to it
// (`on_event`); never from inside a call to it, which isn't reentrant.

import type * as lsp from "vscode-languageserver-protocol";
import initTinymist, {
  TinymistLanguageServer,
} from "../../node_modules/shiki-tinymist/dist/tinymist/tinymist.js";

/** What the server asks of the plugin. */
export interface TinymistHost {
  /** A file's bytes, by URI, or why it can't be had. */
  read(uri: string): Promise<Uint8Array | { error: string }>;
  /** A package's folder (as the compiler's registry answers), or none. */
  resolvePackage(
    spec: { namespace: string; name: string; version: string },
    context: unknown,
  ): string | undefined;
  /** It published diagnostics for a file. */
  publish(uri: string, diagnostics: lsp.Diagnostic[]): void;
}

/** A request or notification from the server. */
interface ServerMessage {
  id?: unknown;
  method: string;
  params?: {
    items?: unknown[];
    inserts?: string[];
    removes?: string[];
    uri?: string;
    diagnostics?: lsp.Diagnostic[];
  };
}

/** Bytes as base64, in pieces (a long argument list overflows). */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The WebAssembly, loaded once for every server: wasm-bindgen's glue
 * keeps one instance, and a second load under way at once would replace
 * it under the first server (whose `free()` would then run on the other's
 * memory). A load that failed is tried again by the next start.
 */
let loaded: Promise<unknown> | null = null;

function load(wasm: ArrayBuffer): Promise<unknown> {
  loaded ??= initTinymist({ module_or_path: wasm }).catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

export class Tinymist {
  private server!: TinymistLanguageServer;
  private events: unknown[] = [];
  private draining = false;
  private disposed = false;
  /** The files it reads through us, to give again when they change. */
  readonly watched = new Set<string>();
  /** What it offers, as it said when it started. */
  capabilities: { completionProvider?: { triggerCharacters?: string[] } } =
    {};

  private constructor(private host: TinymistHost) {}

  static async start(
    wasm: ArrayBuffer,
    rootUri: string,
    host: TinymistHost,
  ): Promise<Tinymist> {
    await load(wasm);
    const tinymist = new Tinymist(host);
    tinymist.server = new TinymistLanguageServer({
      sendEvent: (event: unknown) => {
        tinymist.events.push(event);
        tinymist.soon();
      },
      sendRequest: (request: ServerMessage) =>
        queueMicrotask(() => void tinymist.answer(request).catch(() => {})),
      sendNotification: (note: ServerMessage) => {
        if (
          note.method === "textDocument/publishDiagnostics" &&
          !tinymist.disposed
        )
          queueMicrotask(() =>
            host.publish(
              note.params?.uri ?? "",
              note.params?.diagnostics ?? [],
            ),
          );
      },
      resolveFn: function (
        this: unknown,
        spec: { namespace: string; name: string; version: string },
      ) {
        return host.resolvePackage(spec, this);
      },
    });
    const started = (await tinymist.request("initialize", {
      processId: null,
      rootUri,
      capabilities: {
        textDocument: {
          completion: { completionItem: { snippetSupport: false } },
          // Vienna renders it (sanitized).
          hover: { contentFormat: ["markdown", "plaintext"] },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          signatureHelp: {
            signatureInformation: {
              documentationFormat: ["markdown", "plaintext"],
              parameterInformation: { labelOffsetSupport: true },
            },
          },
        },
      },
      initializationOptions: {},
    })) as { capabilities?: Tinymist["capabilities"] } | null;
    tinymist.capabilities = started?.capabilities ?? {};
    tinymist.notify("initialized", {});
    return tinymist;
  }

  /** Stopped for good (the setting turned off): its memory freed. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.events = [];
    this.server.free();
  }

  /** Its events, run outside any call into it. */
  private soon(): void {
    if (this.draining || this.disposed) return;
    this.draining = true;
    queueMicrotask(() => {
      this.draining = false;
      while (this.events.length && !this.disposed)
        this.server.on_event(this.events.shift() as number);
    });
  }

  private live(): void {
    if (this.disposed) throw new Error("Tinymist was stopped.");
  }

  /** A request of ours. */
  async request(method: string, params: unknown): Promise<unknown> {
    this.live();
    const answer = await Promise.resolve(
      this.server.on_request(method, params),
    );
    this.live();
    this.soon();
    const error = answer as { code?: unknown; message?: unknown } | null;
    if (typeof error?.code === "number" && typeof error.message === "string")
      throw new Error(error.message);
    return answer;
  }

  notify(method: string, params: unknown): void {
    if (this.disposed) return;
    this.server.on_notification(method, params);
    this.soon();
  }

  /** A request of its: the files it reads, given; anything else, nothing. */
  private async answer(request: ServerMessage): Promise<void> {
    if (this.disposed) return;
    let result: unknown = null;
    if (request.method === "workspace/configuration")
      result = (request.params?.items ?? []).map(() => null);
    this.server.on_response({ id: request.id, result });
    this.soon();
    if (request.method !== "tinymist/fs/watch") return;
    const { inserts = [], removes = [] } = request.params ?? {};
    for (const uri of removes as string[]) this.watched.delete(uri);
    for (const uri of inserts as string[]) this.watched.add(uri);
    await this.give(inserts);
  }

  /** Files' contents as they are now, to the server. */
  async give(uris: readonly string[]): Promise<void> {
    if (!uris.length) return;
    const inserts = await Promise.all(
      uris.map(async (uri) => {
        const read = await this.host.read(uri);
        return {
          uri,
          content:
            read instanceof Uint8Array
              ? { type: "ok", content: toBase64(read) }
              : { type: "err", error: read.error },
        };
      }),
    );
    await this.request("tinymist/fsChange", {
      inserts,
      removes: [],
      isSync: false,
    });
  }

  /** Give again whichever of these files it reads. */
  refresh(uris: Iterable<string>): void {
    this.give([...uris].filter((uri) => this.watched.has(uri))).catch(
      () => {},
    );
  }
}
