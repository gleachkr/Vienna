// "Blueprint": a Vienna plugin drawing the project's theorems as a graph,
// each joined to the theorems its proof cites, and coloured by how far it
// has got: proved, open, failing, or not yet proved at all. A small
// language server, as every Vienna plugin is (notes/PLUGINS.md); it sees
// the project's .mm0 and .auf files and reads the graph from them
// (graph.ts), and asks for Aufbau's diagnostics on every file
// (`vienna/diagnostics`, "project"), which is what it colours by.
//
// The view (view.ts) lays the graph out and draws it; it asks the worker
// to show a theorem in the editor. The plugin's settings (how edges are
// drawn, whether lemmas fold) come as LSP has them come, `workspace/configuration` and
// `workspace/didChangeConfiguration`, and go on to the view.

import {
  type Blueprint,
  blueprint,
  nodeAt,
  type Report,
  reportOf,
} from "@aufbau/vienna-project/blueprint";
import type * as lsp from "vscode-languageserver-protocol";
import {
  type BlueprintSettings,
  DEFAULT_SETTINGS,
  type FromView,
  type ToView,
} from "./messages";

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

const texts = new Map<string, { text: string; version: number }>();
const reports = new Map<string, Report>();
let root = "file:///";
const views = new Set<string>();
let caret: { uri: string; position: lsp.Position } | null = null;
let print: Blueprint | null = null;
let lastGraph = "";
let lastCurrent: string | null | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
let settings: BlueprintSettings = DEFAULT_SETTINGS;
/** Answers awaited to our requests, by id. */
const waiting = new Map<string, (result: unknown) => void>();

function request(method: string, params: unknown): Promise<unknown> {
  const id = `blueprint-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

/** The settings as Vienna has them, checked; then to the view. */
function setSettings(raw: unknown): void {
  const given = (raw ?? {}) as Partial<BlueprintSettings>;
  settings = {
    routing: given.routing === "splines" ? "splines" : "orthogonal",
    fold:
      given.fold === "any" || given.fold === "none" ? given.fold : "lemmas",
  };
  post({ kind: "settings", settings });
}

function post(message: ToView): void {
  for (const view of views)
    send({ method: "vienna/view/message", params: { view, message } });
}

/** Read the blueprint again, a moment after the last change. */
function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(update, 150);
}

function update(): void {
  if (!views.size) {
    print = null;
    return;
  }
  const textOf = new Map([...texts].map(([uri, f]) => [uri, f.text]));
  print = blueprint(textOf, reports, root);
  const graph = JSON.stringify(print);
  if (graph !== lastGraph) {
    lastGraph = graph;
    post({ kind: "graph", nodes: print.nodes, paths: print.paths });
  }
  updateCurrent();
}

function updateCurrent(): void {
  if (!print) return;
  const id =
    caret && texts.has(caret.uri)
      ? nodeAt(
          print,
          new Map([[caret.uri, texts.get(caret.uri)?.text ?? ""]]),
          caret.uri,
          caret.position.line,
        )
      : null;
  if (id === lastCurrent) return;
  lastCurrent = id;
  post({ kind: "current", id });
}

function fromView(message: FromView): void {
  const node = print?.nodes.find((n) => n.id === message.show);
  if (!node) return;
  const place =
    message.part === "proof" ? (node.proof ?? node.stated) : node.stated;
  const at = { line: place.line, character: 0 };
  void request("window/showDocument", {
    uri: place.uri,
    selection: { start: at, end: at },
    takeFocus: message.focus ?? true,
  });
}

port.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const { id, method, params } = message;
  if (!method) {
    // An answer to a request of ours.
    const then = waiting.get(id);
    waiting.delete(id);
    then?.(message.result);
    return;
  }
  switch (method) {
    case "initialize":
      if (typeof params?.rootUri === "string") root = params.rootUri;
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            experimental: { vienna: { diagnostics: "project" } },
          },
          serverInfo: { name: "blueprint", version: "0.2.0" },
        },
      });
      return;
    case "initialized":
      void request("workspace/configuration", { items: [{}] }).then(
        (result) => setSettings(Array.isArray(result) ? result[0] : null),
      );
      return;
    case "workspace/didChangeConfiguration":
      setSettings(params?.settings);
      return;
    case "textDocument/didOpen": {
      const { uri, text, version } = params.textDocument;
      texts.set(uri, { text, version });
      schedule();
      return;
    }
    case "textDocument/didChange": {
      const { uri, version } = params.textDocument;
      const changes = params.contentChanges as Array<{ text: string }>;
      const text = changes[changes.length - 1]?.text;
      if (typeof text === "string") texts.set(uri, { text, version });
      schedule();
      return;
    }
    case "textDocument/didClose":
      texts.delete(params.textDocument.uri);
      reports.delete(params.textDocument.uri);
      schedule();
      return;
    case "vienna/diagnostics": {
      const { uri, version } = params.textDocument;
      const file = texts.get(uri);
      // About a text this plugin no longer has: keep the report it has.
      if (!file || version !== file.version) return;
      reports.set(uri, reportOf(file.text, uri, params.diagnostics));
      schedule();
      return;
    }
    case "vienna/view/didOpen":
      views.add(params.view);
      lastGraph = "";
      lastCurrent = undefined;
      post({ kind: "settings", settings });
      update();
      return;
    case "vienna/view/didClose":
      views.delete(params.view);
      return;
    case "vienna/view/message":
      fromView(params.message as FromView);
      return;
    case "vienna/caret":
      caret = { uri: params.textDocument.uri, position: params.position };
      updateCurrent();
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    default:
      if (id !== undefined && method)
        send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
};
