import { expect, test } from "bun:test";
import type * as lsp from "vscode-languageserver-protocol";
import {
  type Registered,
  register,
  unregister,
} from "../src/plugins/registration";

test("a registration turns a feature on, and its unregistration off", () => {
  const capabilities: lsp.ServerCapabilities = { textDocumentSync: 1 };
  const registered: Registered = new Map();
  const problem = register(capabilities, registered, {
    registrations: [
      { id: "h", method: "textDocument/hover" },
      {
        id: "s",
        method: "textDocument/signatureHelp",
        registerOptions: { documentSelector: null, triggerCharacters: ["("] },
      },
    ],
  });
  expect(problem).toBeNull();
  expect(capabilities.hoverProvider).toBe(true);
  expect(capabilities.signatureHelpProvider).toEqual({
    triggerCharacters: ["("],
  });
  unregister(capabilities, registered, {
    unregisterations: [{ id: "h", method: "textDocument/hover" }],
  });
  expect(capabilities.hoverProvider).toBeUndefined();
  expect(capabilities.signatureHelpProvider).toBeDefined();
  expect(capabilities.textDocumentSync).toBe(1);
});

test("a feature Vienna can't take is refused, and nothing registered", () => {
  const capabilities: lsp.ServerCapabilities = {};
  const registered: Registered = new Map();
  const problem = register(capabilities, registered, {
    registrations: [
      { id: "h", method: "textDocument/hover" },
      { id: "x", method: "workspace/didChangeWatchedFiles" },
    ],
  });
  expect(problem).toContain("workspace/didChangeWatchedFiles");
  expect(capabilities).toEqual({});
  expect(registered.size).toBe(0);
});

test("an unknown id unregisters nothing", () => {
  const capabilities: lsp.ServerCapabilities = { hoverProvider: true };
  unregister(capabilities, new Map(), {
    unregisterations: [{ id: "h", method: "textDocument/hover" }],
  });
  expect(capabilities.hoverProvider).toBe(true);
});

test("an unregistration puts back what the plugin offered before", () => {
  const capabilities: lsp.ServerCapabilities = {
    completionProvider: { triggerCharacters: ['"'] },
  };
  const registered: Registered = new Map();
  register(capabilities, registered, {
    registrations: [
      {
        id: "c",
        method: "textDocument/completion",
        registerOptions: { triggerCharacters: ['"', "."] },
      },
    ],
  });
  expect(capabilities.completionProvider?.triggerCharacters).toEqual([
    '"',
    ".",
  ]);
  unregister(capabilities, registered, {
    unregisterations: [{ id: "c", method: "textDocument/completion" }],
  });
  expect(capabilities.completionProvider).toEqual({
    triggerCharacters: ['"'],
  });
});

test("a workspace feature registers as a document one does", () => {
  const capabilities: lsp.ServerCapabilities = {};
  const problem = register(capabilities, new Map(), {
    registrations: [
      { id: "w", method: "workspace/symbol" },
      { id: "f", method: "textDocument/foldingRange" },
    ],
  });
  expect(problem).toBeNull();
  expect(capabilities.workspaceSymbolProvider).toBe(true);
  expect(capabilities.foldingRangeProvider).toBe(true);
});
