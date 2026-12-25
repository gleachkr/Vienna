// A plugin may offer a feature after it starts, or stop offering it (the
// Typst plugin's, while Tinymist runs): `client/registerCapability` and
// `client/unregisterCapability`, LSP's dynamic registration. CodeMirror's
// client reads only the capabilities a server gave when it started, so a
// registration is written into those, and an unregistration taken out.

import type * as lsp from "vscode-languageserver-protocol";

/** The features a plugin may register later, by request method. */
export const REGISTERABLE: Record<string, keyof lsp.ServerCapabilities> = {
  "textDocument/completion": "completionProvider",
  "textDocument/hover": "hoverProvider",
  "textDocument/definition": "definitionProvider",
  "textDocument/references": "referencesProvider",
  "textDocument/rename": "renameProvider",
  "textDocument/formatting": "documentFormattingProvider",
  "textDocument/rangeFormatting": "documentRangeFormattingProvider",
  "textDocument/codeAction": "codeActionProvider",
  "textDocument/documentHighlight": "documentHighlightProvider",
  "textDocument/selectionRange": "selectionRangeProvider",
  "textDocument/documentLink": "documentLinkProvider",
  "textDocument/foldingRange": "foldingRangeProvider",
  "workspace/symbol": "workspaceSymbolProvider",
  "textDocument/documentSymbol": "documentSymbolProvider",
  "textDocument/signatureHelp": "signatureHelpProvider",
  "workspace/executeCommand": "executeCommandProvider",
};

/**
 * What each registration (by id) set, and what was there before, to put
 * back when it's unregistered (completion with more trigger characters,
 * say, back to the plugin's own).
 */
export type Registered = Map<
  string,
  { key: keyof lsp.ServerCapabilities; before: unknown }
>;

/**
 * Turn on the features registered, in `capabilities`; an error message if
 * one isn't a feature a plugin may register (and none is turned on).
 */
export function register(
  capabilities: lsp.ServerCapabilities,
  registered: Registered,
  params: unknown,
): string | null {
  const list = (params as lsp.RegistrationParams | null)?.registrations;
  if (!Array.isArray(list)) return "No registrations.";
  const unknown = list.find((r) => !REGISTERABLE[r?.method]);
  if (unknown) return `Vienna can't register ${String(unknown?.method)}.`;
  for (const { id, method, registerOptions } of list) {
    const key = REGISTERABLE[method] as keyof lsp.ServerCapabilities;
    // Its options, less the document selector (the plugin's files are
    // all it sees), else simply on.
    const { documentSelector: _, ...options } = (registerOptions ??
      {}) as Record<string, unknown>;
    const all = capabilities as Record<string, unknown>;
    registered.set(String(id), { key, before: all[key] });
    all[key] = Object.keys(options).length ? options : true;
  }
  return null;
}

/** Undo the registrations with these ids. */
export function unregister(
  capabilities: lsp.ServerCapabilities,
  registered: Registered,
  params: unknown,
): void {
  // The protocol's own misspelling.
  const list = (params as lsp.UnregistrationParams | null)?.unregisterations;
  for (const { id } of Array.isArray(list) ? list : []) {
    const was = registered.get(String(id));
    if (!was) continue;
    registered.delete(String(id));
    const all = capabilities as Record<string, unknown>;
    if (was.before === undefined) delete all[was.key];
    else all[was.key] = was.before;
  }
}
