// "Citations": a Vienna plugin that fades proof lines nothing cites, and
// offers to remove them; and a panel showing what the line at the caret
// cites, and what cites it. A small language server, speaking JSON-RPC
// strings over postMessage, as every Vienna plugin does
// (notes/PLUGINS.md). It reads the proof text itself (citations.ts).
//
// Its command, "Remove uncited lines", removes every line nothing cites
// from every file it sees, directly: its plugin.json asks for the "edit"
// permission, so Vienna applies its `workspace/applyEdit` (as one step,
// which Undo takes back) rather than refusing it.
//
// The panel (panel.ts) gets a PanelState whenever the line at the caret,
// or what it cites, changes; it sends back { show: position } when a line
// in it is clicked, and the worker asks Vienna to go there.

import type * as lsp from "vscode-languageserver-protocol";
import { citationsAt, type ProofLine, uncited } from "./citations";
import { i18n, speak } from "./i18n";
import type { PanelLine, PanelState } from "./panel-state";

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const texts = new Map<string, { text: string; version: number }>();

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

function lineEnd(text: string, line: number): number {
  return (text.split("\n")[line] ?? "").length;
}

function report(uri: string): void {
  const file = texts.get(uri);
  if (!file) return;
  const diagnostics: lsp.Diagnostic[] = uncited(file.text).map((line) => ({
    range: {
      start: { line: line.first, character: 0 },
      end: { line: line.last, character: lineEnd(file.text, line.last) },
    },
    severity: 4,
    tags: [1],
    message: i18n.t(
      "Nothing cites {label}.",
      { label: line.label },
      {
        comment: "A proof line no other line cites; label: its label (l3).",
      },
    ),
  }));
  send({
    method: "textDocument/publishDiagnostics",
    params: { uri, version: file.version, diagnostics },
  });
}

/** Removing a line: from its start to the start of the line after it. */
function removal(text: string, line: ProofLine): lsp.TextEdit {
  const lines = text.split("\n").length;
  const end =
    line.last + 1 < lines
      ? { line: line.last + 1, character: 0 }
      : { line: line.last, character: lineEnd(text, line.last) };
  return {
    range: { start: { line: line.first, character: 0 }, end },
    newText: "",
  };
}

/** Panels open (by id), and where the caret was last said to be. */
const panels = new Set<string>();
let caret: { uri: string; position: lsp.Position } | null = null;
let lastState = "";

/** Where a line's label starts. */
function labelStart(text: string, line: ProofLine): lsp.Position {
  const source = text.split("\n")[line.first] ?? "";
  return {
    line: line.first,
    character: source.length - source.trimStart().length,
  };
}

function panelState(): PanelState {
  const file = caret && texts.get(caret.uri);
  if (!caret || !file) return { kind: "none" };
  const found = citationsAt(file.text, caret.position.line);
  if (!found) return { kind: "none" };
  const entry = (line: ProofLine): PanelLine => ({
    label: line.label,
    at: labelStart(file.text, line),
  });
  return {
    kind: "line",
    line: entry(found.line),
    cites: found.cites.map(entry),
    citedBy: found.citedBy.map(entry),
    last: found.last,
  };
}

/** Tell the open panels about the line at the caret, if that changed. */
function updatePanels(): void {
  if (!panels.size) return;
  const state = panelState();
  const json = JSON.stringify(state);
  if (json === lastState) return;
  lastState = json;
  for (const panel of panels)
    send({
      method: "vienna/panel/message",
      params: { panel, message: state },
    });
}

let nextId = 1;

/** The command, by its title: in the person's language once initialized. */
let removeUncitedCommand = "Remove uncited lines";

/** Remove every uncited line, in every file. */
function removeUncited(): void {
  const changes: Record<string, lsp.TextEdit[]> = {};
  for (const [uri, file] of texts) {
    const edits = uncited(file.text).map((line) => removal(file.text, line));
    if (edits.length) changes[uri] = edits;
  }
  if (!Object.keys(changes).length) return;
  send({
    id: `citations-${nextId++}`,
    method: "workspace/applyEdit",
    params: { label: removeUncitedCommand, edit: { changes } },
  });
}

/** A message from the panel: a line clicked, to go to. */
function fromPanel(message: unknown): void {
  const show = (message as { show?: lsp.Position } | null)?.show;
  if (!caret || !show) return;
  send({
    id: `citations-${nextId++}`,
    method: "window/showDocument",
    params: {
      uri: caret.uri,
      selection: { start: show, end: show },
      takeFocus: true,
    },
  });
}

function codeActions(params: lsp.CodeActionParams): lsp.CodeAction[] {
  const uri = params.textDocument.uri;
  const file = texts.get(uri);
  if (!file) return [];
  const at = params.range.start.line;
  return uncited(file.text)
    .filter((line) => line.first <= at && at <= line.last)
    .map((line) => ({
      title: i18n.t(
        "Remove uncited line {label}",
        { label: line.label },
        {
          comment:
            "A quick fix: delete the proof line nothing cites; label: its label (l3).",
        },
      ),
      kind: "quickfix",
      edit: { changes: { [uri]: [removal(file.text, line)] } },
    }));
}

port.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const { id, method, params } = message;
  // An answer to a request of ours (showDocument): nothing to do.
  if (!method) return;
  switch (method) {
    case "initialize":
      speak(params?.locale);
      removeUncitedCommand = i18n.t(
        "Remove uncited lines",
        {},
        {
          comment:
            "A command (in the palette): delete every proof line nothing cites, in every file.",
        },
      );
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            codeActionProvider: true,
            executeCommandProvider: { commands: [removeUncitedCommand] },
          },
          serverInfo: { name: "citations", version: "0.3.0" },
        },
      });
      return;
    case "textDocument/didOpen": {
      const { uri, text, version } = params.textDocument;
      texts.set(uri, { text, version });
      report(uri);
      updatePanels();
      return;
    }
    case "textDocument/didChange": {
      const { uri, version } = params.textDocument;
      const changes = params.contentChanges as Array<{ text: string }>;
      const text = changes[changes.length - 1]?.text;
      if (typeof text === "string") texts.set(uri, { text, version });
      report(uri);
      updatePanels();
      return;
    }
    case "vienna/panel/didOpen":
      panels.add(params.panel);
      lastState = "";
      updatePanels();
      return;
    case "vienna/panel/didClose":
      panels.delete(params.panel);
      return;
    case "vienna/panel/message":
      fromPanel(params.message);
      return;
    case "vienna/caret":
      caret = { uri: params.textDocument.uri, position: params.position };
      updatePanels();
      return;
    case "textDocument/didClose":
      texts.delete(params.textDocument.uri);
      return;
    case "workspace/executeCommand":
      if (params?.command === removeUncitedCommand) removeUncited();
      send({ id, result: null });
      return;
    case "textDocument/codeAction":
      send({ id, result: codeActions(params) });
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    default:
      // A request this server doesn't know.
      if (id !== undefined && method)
        send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
};
