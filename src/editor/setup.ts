// The editor's configuration for one file. Every file's EditorState is
// created with these extensions; the LSP plugin in them ties the state to its
// file's URI.

import { autocompletion, completionKeymap } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import {
  hoverTooltips,
  jumpToDefinition,
  jumpToDefinitionKeymap,
  jumpToImplementation,
  type LSPClient,
  renameKeymap,
} from "@codemirror/lsp-client";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension, Prec } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import type { Notation } from "../notation";
import { changeMarkers } from "./changes";
import { codeActions } from "./code-actions";
import { aufbauLanguage } from "./language";
import {
  notationCompletion,
  noteColumn,
  steadyCompletionColumns,
} from "./notation";
import { occurrences } from "./occurrences";
import { unknownKeymap } from "./unknowns";

/**
 * A jump to a definition lands mid-screen rather than at the edge, so the
 * definition's context is visible.
 */
const centerJumps = EditorState.transactionExtender.of((tr) =>
  tr.isUserEvent("select.definition") && tr.selection
    ? {
        effects: EditorView.scrollIntoView(tr.selection.main.head, {
          y: "center",
        }),
      }
    : null,
);

/** Ctrl-click (Cmd-click) jumps to a definition, as in most editors. */
const clickToDefinition = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos == null) return false;
    view.dispatch({ selection: { anchor: pos } });
    jumpToDefinition(view);
    event.preventDefault();
    return true;
  },
});

const theme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--ink)",
    backgroundColor: "var(--paper)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    fontSize: "13.5px",
    lineHeight: "1.75",
    fontVariantLigatures: "contextual",
  },
  ".cm-content": { padding: "12px 0 40vh", caretColor: "var(--ink)" },
  ".cm-gutters": {
    backgroundColor: "var(--paper)",
    color: "var(--line-number)",
    border: "none",
    paddingLeft: "8px",
  },
  // A fixed width, so the text doesn't shift when markers come and go (a
  // code action's preview hides them).
  ".cm-changeGutter": { marginRight: "10px", width: "4px", minWidth: "4px" },
  ".cm-changeGutter .cm-gutterElement": {
    width: "4px",
    padding: "0",
    position: "relative",
  },
  ".cm-change-added, .cm-change-changed": {
    position: "absolute",
    top: "0",
    bottom: "0",
    left: "1px",
    width: "2px",
  },
  ".cm-change-added": {
    backgroundColor: "color-mix(in srgb, var(--ok) 55%, transparent)",
  },
  ".cm-change-changed": {
    backgroundColor: "color-mix(in srgb, var(--gold) 55%, transparent)",
  },
  ".cm-change-deleted-above::before, .cm-change-deleted-below::after": {
    content: '""',
    position: "absolute",
    left: "1px",
    borderLeft: "4px solid color-mix(in srgb, var(--bad) 60%, transparent)",
    borderTop: "3px solid transparent",
    borderBottom: "3px solid transparent",
  },
  ".cm-change-deleted-above::before": { top: "-3px" },
  ".cm-change-deleted-below::after": { bottom: "-3px" },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 8px 0 4px",
    minWidth: "32px",
  },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--muted)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    {
      backgroundColor: "var(--selection) !important",
    },
  ".cm-cursor": { borderLeftColor: "var(--ink)", borderLeftWidth: "1.5px" },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--bad)",
    textUnderlineOffset: "3px",
    textDecorationSkipInk: "none",
  },
  ".cm-lintRange-warning": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--gold)",
    textUnderlineOffset: "3px",
    textDecorationSkipInk: "none",
  },
  ".cm-lintRange-info, .cm-lintRange-hint": {
    backgroundImage: "none",
    textDecoration: "underline dotted var(--muted)",
    textUnderlineOffset: "3px",
  },
  ".cm-lintRange-active": { backgroundColor: "var(--active-line)" },
  ".cm-tooltip": {
    backgroundColor: "var(--paper)",
    color: "var(--ink)",
    border: "1.5px solid var(--ink)",
    borderRadius: "0",
    fontFamily: "var(--ui)",
    fontSize: "13.5px",
    maxWidth: "min(560px, 90vw)",
  },
  ".cm-tooltip code, .cm-tooltip pre": {
    fontFamily: "var(--mono)",
    fontSize: "12.5px",
  },
  ".cm-tooltip pre": { whiteSpace: "pre-wrap", margin: "4px 0" },
  // The server's Markdown wraps its source lines; render its paragraphs as
  // paragraphs (CodeMirror's info panel keeps line breaks, pre-line).
  ".cm-lsp-documentation": { whiteSpace: "normal" },
  ".cm-tooltip-hover": { padding: "6px 10px" },
  ".cm-tooltip-lint": { padding: "0" },
  ".cm-diagnostic": {
    padding: "6px 10px",
    borderLeft: "none",
    whiteSpace: "pre-wrap",
  },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--bad)" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid var(--gold)" },
  ".cm-diagnostic-info, .cm-diagnostic-hint": {
    borderLeft: "3px solid var(--rule)",
  },
  // No ligatures in the list, so an ASCII spelling like -> reads as typed.
  // Each row spans the list's columns and shares them (see the list below).
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    fontVariantLigatures: "none",
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    padding: "1px 8px",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] .cm-completionDetail":
    { color: "var(--paper)", opacity: "0.7" },
  // The list is a grid whose rows share its columns (subgrid), so labels,
  // details and notes line up down the list, across sections. Tall enough
  // that a section's suggestions aren't hidden below a few rows.
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--mono)",
    fontSize: "13px",
    display: "grid",
    // On the list, not the rows: the list sizes its columns with it.
    columnGap: "1.25em",
    // Each column is as wide as its longest entry in the whole list, not
    // just the rows drawn (see steadyCompletionColumns), so the width holds
    // while scrolling. The last takes any spare width, so a highlighted row
    // reaches the list's right edge.
    // The rows' side padding counts toward the first and last columns.
    gridTemplateColumns:
      "minmax(calc(var(--label-ch, 0) * 1ch + 8px), max-content) minmax(calc(var(--detail-ch, 0) * 1ch), max-content) minmax(calc(var(--note-ch, 0) * 1ch + 8px), 1fr)",
    alignContent: "start",
    maxHeight: "min(26em, 45vh)",
    // Room for the scrollbar in the list's width, rather than over its
    // last column.
    scrollbarGutter: "stable",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--ink)",
    color: "var(--paper)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section": {
    display: "block",
    gridColumn: "1 / -1",
    padding: "4px 8px 2px",
    fontFamily: "var(--ui)",
    fontSize: "11px",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "var(--muted)",
    borderBottom: "1px solid var(--rule)",
  },
  ".cm-completionDetail": {
    color: "var(--muted)",
    fontStyle: "normal",
    marginLeft: "0",
  },
  ".cm-completionNote": {
    color: "var(--muted)",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] .cm-completionNote":
    { color: "var(--paper)", opacity: "0.7" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--ink)" },
  ".cm-panels-bottom": { borderTop: "1px solid var(--rule)" },
  ".cm-searchMatch": { backgroundColor: "var(--gold-wash)", outline: "none" },
  ".cm-selectionMatch": { backgroundColor: "var(--active-line)" },
  ".cm-vienna-occurrence": { backgroundColor: "var(--occurrence)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--rule)" },
  // The rename box: CodeMirror's dialog, in the workbench's style.
  // Doubled class: CodeMirror's own .cm-dialog padding would win a tie.
  ".cm-lsp-rename-panel.cm-dialog": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 12px",
    fontFamily: "var(--ui)",
    fontSize: "13.5px",
  },
  ".cm-lsp-rename-panel form": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  ".cm-lsp-rename-panel.cm-dialog label": {
    display: "flex",
    alignItems: "center",
    color: "var(--muted)",
    fontSize: "13.5px",
  },
  ".cm-lsp-rename-panel input": {
    font: "inherit",
    fontFamily: "var(--mono)",
    fontSize: "13px",
    color: "var(--ink)",
    background: "var(--paper)",
    border: "1.5px solid var(--ink)",
    borderRadius: "0",
    padding: "3px 6px",
    marginLeft: "8px",
    lineHeight: "1.3",
  },
  ".cm-lsp-rename-panel .cm-button": {
    font: "inherit",
    color: "var(--paper)",
    background: "var(--ink)",
    backgroundImage: "none",
    border: "1.5px solid var(--ink)",
    borderRadius: "0",
    padding: "3px 12px",
    lineHeight: "1.3",
    cursor: "pointer",
  },
  ".cm-lsp-rename-panel .cm-dialog-close": {
    position: "static",
    font: "inherit",
    fontSize: "16px",
    lineHeight: "1",
    color: "var(--muted)",
    background: "none",
    border: "none",
    padding: "0 4px",
    cursor: "pointer",
  },
  // The highlighted suggestion, previewed in place: lines as CodeMirror
  // pads them (.cm-line), the ones it would change on a gold wash.
  ".cm-vienna-preview-line": {
    padding: "0 2px 0 6px",
    whiteSpace: "pre",
  },
  ".cm-vienna-preview-changed": {
    backgroundColor: "var(--gold-wash)",
  },
  ".cm-vienna-searching": {
    marginLeft: "1.5ch",
    color: "var(--muted)",
    fontStyle: "italic",
  },
  ".cm-vienna-bulb": {
    border: "none",
    background: "none",
    color: "var(--gold)",
    cursor: "pointer",
    font: "inherit",
    fontSize: "11px",
    padding: "0 4px",
    marginLeft: "1ch",
    verticalAlign: "1px",
  },
});

export interface FileExtensionsOptions {
  client: LSPClient;
  uri: string;
  languageId: string;
  /** The repository's version, for change markers. */
  base: string;
  /** The project's declared notation, for `\name` input. */
  notations: () => readonly Notation[];
  /** Commands the workbench provides, bound to keys here. */
  commands: {
    references: (view: EditorView) => boolean;
    outline: () => boolean;
    /** Undo or redo an edit made across files, if that's what's next. */
    linkedHistory: (view: EditorView, direction: "undo" | "redo") => boolean;
  };
  onDocChanged: (view: EditorView) => void;
  onCaretMoved: (view: EditorView) => void;
}

export function fileExtensions(options: FileExtensionsOptions): Extension {
  return [
    lineNumbers(),
    changeMarkers(options.base),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    history(),
    bracketMatching(),
    highlightSelectionMatches(),
    autocompletion({
      icons: false,
      addToOptions: [noteColumn],
      override: [notationCompletion(options.notations)],
    }),
    steadyCompletionColumns,
    aufbauLanguage(),
    EditorState.tabSize.of(2),
    EditorState.phrases.of({ rename: "Rename", close: "Close" }),
    EditorView.contentAttributes.of({
      spellcheck: "false",
      "aria-label": "Editor",
    }),
    options.client.plugin(options.uri, options.languageId),
    hoverTooltips({ hoverTime: 350 }),
    codeActions(),
    occurrences(),
    // Several cursors at once: Alt-click adds one (Ctrl-click goes to a
    // definition), and Ctrl-D on a named unknown selects it throughout its
    // proof (see unknowns.ts).
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    unknownKeymap,
    clickToDefinition,
    centerJumps,
    // Ahead of the ordinary history keys: an edit made across several files
    // (a rename) undoes in all of them.
    Prec.high(
      keymap.of([
        {
          key: "Mod-z",
          run: (v) => options.commands.linkedHistory(v, "undo"),
        },
        {
          key: "Mod-y",
          run: (v) => options.commands.linkedHistory(v, "redo"),
        },
        {
          key: "Mod-Shift-z",
          run: (v) => options.commands.linkedHistory(v, "redo"),
        },
      ]),
    ),
    keymap.of([
      ...jumpToDefinitionKeymap,
      // Aufbau's "implementation" of a theorem is its proof block.
      { key: "Mod-F12", run: jumpToImplementation, preventDefault: true },
      {
        key: "Shift-F12",
        run: (view) => options.commands.references(view),
        preventDefault: true,
      },
      {
        key: "Mod-Shift-o",
        run: () => options.commands.outline(),
        preventDefault: true,
      },
      ...renameKeymap,
      ...completionKeymap,
      ...lintKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onDocChanged(update.view);
      if (update.selectionSet) options.onCaretMoved(update.view);
    }),
    theme,
  ];
}
