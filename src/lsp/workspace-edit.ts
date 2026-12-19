// A WorkspaceEdit's text edits, by the file they change: its `changes`,
// and the text-document edits among its `documentChanges` (creating,
// renaming and deleting files aren't supported).

import type * as lsp from "vscode-languageserver-protocol";

export function editsByUri(
  edit: lsp.WorkspaceEdit | undefined,
): Map<string, lsp.TextEdit[]> {
  const perUri = new Map<string, lsp.TextEdit[]>();
  if (!edit) return perUri;
  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes))
      perUri.set(uri, edits);
  }
  for (const change of edit.documentChanges ?? []) {
    if ("textDocument" in change) {
      perUri.set(change.textDocument.uri, [
        ...(perUri.get(change.textDocument.uri) ?? []),
        ...(change.edits as lsp.TextEdit[]),
      ]);
    }
  }
  return perUri;
}
