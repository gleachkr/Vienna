// Rename and formatting, as lsp-client has them, with two things more from
// LSP: rename asks the server first what it would rename (prepareRename),
// so the dialog starts with the whole name (a Typst name may have hyphens,
// which the editor's word stops at) and a name the server won't rename is
// refused before you type one; and formatting a selection formats just it
// (rangeFormatting), where the server can.

import { getIndentUnit, indentUnit } from "@codemirror/language";
import {
  formatDocument,
  LSPPlugin,
  renameSymbol as wordRename,
} from "@codemirror/lsp-client";
import type { ChangeSpec, StateEffect } from "@codemirror/state";
import { type Command, type EditorView, showDialog } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n } from "../i18n";
import { editsByUri } from "../lsp/workspace-edit";

type Prepared =
  | lsp.Range
  | { range: lsp.Range; placeholder: string }
  | { defaultBehavior: boolean }
  | null;

/** Rename the symbol at the caret: F2. */
export const renameSymbol: Command = (view) => {
  const plugin = LSPPlugin.get(view);
  if (!plugin?.client.serverCapabilities?.renameProvider) return false;
  void prepareRename(view, plugin);
  return true;
};

async function prepareRename(view: EditorView, plugin: LSPPlugin) {
  const doc = view.state.doc;
  const head = view.state.selection.main.head;
  plugin.client.sync();
  let prepared: Prepared;
  try {
    prepared = await plugin.client.request<lsp.PrepareRenameParams, Prepared>(
      "textDocument/prepareRename",
      {
        textDocument: { uri: plugin.uri },
        position: plugin.toPosition(head),
      },
    );
  } catch {
    // A server that can't say: the word at the caret, as before.
    prepared = { defaultBehavior: true };
  }
  if (LSPPlugin.get(view) !== plugin || view.state.doc !== doc) return;
  if (prepared && "defaultBehavior" in prepared) {
    wordRename(view);
    return;
  }
  if (!prepared) {
    plugin.reportError(
      i18n.t("Can't rename"),
      i18n.t("there's no name here."),
    );
    return;
  }
  const range = "range" in prepared ? prepared.range : prepared;
  const from = plugin.fromPosition(range.start, doc);
  const to = plugin.fromPosition(range.end, doc);
  const name =
    "placeholder" in prepared
      ? prepared.placeholder
      : doc.sliceString(from, to);
  // One rename at a time: F2 again starts over, where the caret is now.
  const before = renaming.get(view);
  if (before) view.dispatch({ effects: before });
  const { close, result } = showDialog(view, {
    label: view.state.phrase("New name"),
    input: { name: "name", value: name },
    focus: true,
    submitLabel: view.state.phrase("rename"),
    class: "cm-lsp-rename-panel",
  });
  renaming.set(view, close);
  // The text may be edited while the dialog is open: the name followed.
  const at = await plugin.client.withMapping(async (mapping) => {
    const form = await result;
    if (renaming.get(view) === close) renaming.delete(view);
    view.dispatch({ effects: close });
    const field = form?.elements.namedItem("name") as HTMLInputElement | null;
    if (!field || field.value === name) return null;
    const changed = mapping.getMapping(plugin.uri);
    // The name itself edited meanwhile: not that name any more.
    if (changed?.touchesRange(from, to)) return null;
    const now = changed ? changed.mapPos(from, 1) : from;
    return { position: plugin.toPosition(now), newName: field.value };
  });
  if (at && LSPPlugin.get(view) === plugin)
    rename(plugin, at.position, at.newName);
}

/** The rename dialog open in each editor: its closing effect. */
const renaming = new WeakMap<EditorView, StateEffect<unknown>>();

function rename(plugin: LSPPlugin, at: lsp.Position, newName: string): void {
  plugin.client.sync();
  plugin.client.withMapping((mapping) =>
    plugin.client
      .request<lsp.RenameParams, lsp.WorkspaceEdit | null>(
        "textDocument/rename",
        { textDocument: { uri: plugin.uri }, position: at, newName },
      )
      .then(
        (edit) => {
          for (const [uri, edits] of editsByUri(edit ?? undefined)) {
            if (!edits.length || !plugin.client.workspace.getFile(uri))
              continue;
            plugin.client.workspace.updateFile(uri, {
              changes: edits.map((e) => ({
                from: mapping.mapPosition(uri, e.range.start),
                to: mapping.mapPosition(uri, e.range.end),
                insert: e.newText,
              })),
              userEvent: "rename",
            });
          }
        },
        (error) => plugin.reportError("Rename request failed", error),
      ),
  );
}

/**
 * Format the selection, where the server formats a range; else, or with
 * nothing selected, the whole file: Shift-Alt-F.
 */
export const format: Command = (view) => {
  const plugin = LSPPlugin.get(view);
  const selection = view.state.selection.main;
  if (
    !plugin ||
    selection.empty ||
    !plugin.client.serverCapabilities?.documentRangeFormattingProvider
  )
    return formatDocument(view);
  plugin.client.sync();
  const doc = view.state.doc;
  plugin.client.withMapping((mapping) =>
    plugin.client
      .request<lsp.DocumentRangeFormattingParams, lsp.TextEdit[] | null>(
        "textDocument/rangeFormatting",
        {
          textDocument: { uri: plugin.uri },
          range: {
            start: plugin.toPosition(selection.from, doc),
            end: plugin.toPosition(selection.to, doc),
          },
          options: {
            tabSize: getIndentUnit(view.state),
            insertSpaces: !view.state.facet(indentUnit).includes("\t"),
          },
        },
      )
      .then(
        (edits) => {
          if (!edits?.length) return;
          const changed = mapping.getMapping(plugin.uri);
          const changes: ChangeSpec[] = [];
          for (const edit of edits) {
            // In the text as it was asked about, then as it is now.
            let from = plugin.fromPosition(edit.range.start, doc);
            let to = plugin.fromPosition(edit.range.end, doc);
            if (changed) {
              // Typed into meanwhile: left as it is.
              if (changed.touchesRange(from, to)) return;
              from = changed.mapPos(from, 1);
              to = changed.mapPos(to, -1);
            }
            changes.push({ from, to, insert: edit.newText });
          }
          view.dispatch({ changes, userEvent: "format" });
        },
        (error) => plugin.reportError("Formatting request failed", error),
      ),
  );
  return true;
};
