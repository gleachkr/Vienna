// The editor's configuration for one file. Every file's EditorState is
// created with these extensions; the LSP plugin in them ties the state to its
// file's URI. Every file has the editor's one server (Aufbau's and the
// plugins', lsp/proxy.ts) and CodeMirror's features that ask it: hover,
// signature help, completion, go to definition, references, rename,
// formatting, suggestions, highlights, growing the selection, links,
// folding. A theory or proof file also has Aufbau's own editing aids.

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
  signatureHelp,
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
import { i18n } from "../i18n";
import { steadyMessages } from "../lsp/diagnostics";
import type { Notation } from "../notation";
import { changeMarkers } from "./changes";
import { codeActions } from "./code-actions";
import {
  type CompletionSources,
  placeCompletionInfo,
  serverCompletions,
} from "./completion";
import { folding } from "./folding";
import { aufbauLanguage } from "./language";
import { links } from "./links";
import {
  notationCompletion,
  noteColumn,
  steadyCompletionColumns,
} from "./notation";
import { occurrences } from "./occurrences";
import { selectionRanges } from "./selection-ranges";
import { semanticTokens, type TokenSource } from "./semantic-tokens";
import { format, renameSymbol } from "./server-edits";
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
  // What a diagnostic tags unnecessary (a plugin's uncited line, say) is
  // faded rather than underlined, as most editors draw it.
  ".cm-lintRange.cm-unnecessary": {
    textDecoration: "none",
    opacity: "0.5",
  },
  ".cm-lintRange.cm-deprecated": { textDecoration: "line-through" },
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
  // A plugin's documentation may run long (a Typst function's, with its
  // examples): it scrolls, its headings no larger than its text.
  ".cm-tooltip-hover": {
    padding: "6px 10px",
    maxHeight: "min(360px, 50vh)",
    overflowY: "auto",
  },
  ".cm-lsp-documentation :is(h1, h2, h3, h4, h5, h6)": {
    fontSize: "1em",
    margin: "8px 0 2px",
  },
  ".cm-lsp-documentation a": { color: "inherit" },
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
  ".cm-panels-top": { borderBottom: "1px solid var(--rule)" },
  ".cm-searchMatch": {
    backgroundColor: "var(--gold-wash)",
    outline: "none",
    borderRadius: "1px",
  },
  // The match the caret is on: the wash, ruled underneath in gold.
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--selection)",
    boxShadow: "inset 0 -1.5px 0 var(--gold)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--active-line)" },
  ".cm-vienna-occurrence": { backgroundColor: "var(--occurrence)" },
  // A bracket and its partner, boxed; one with no partner, in red.
  "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": {
    backgroundColor: "transparent",
    outline: "1px solid color-mix(in srgb, var(--gold) 70%, transparent)",
    borderRadius: "1px",
  },
  "&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "transparent",
    color: "var(--bad)",
  },

  // CodeMirror's panels (search, go to line, rename, problems), in the
  // workbench's style. Its own rules for these are as specific as these
  // and come first, so these win.
  ".cm-panels .cm-textfield": {
    font: "inherit",
    fontFamily: "var(--mono)",
    fontSize: "13px",
    color: "var(--ink)",
    backgroundColor: "var(--paper)",
    border: "1.5px solid var(--rule)",
    borderRadius: "0",
    padding: "3px 6px",
    margin: "0",
    lineHeight: "1.3",
    outline: "none",
  },
  ".cm-panels .cm-textfield:focus": { borderColor: "var(--ink)" },
  ".cm-panels .cm-textfield::placeholder": { color: "var(--muted)" },
  ".cm-panels .cm-button": {
    font: "inherit",
    fontSize: "13px",
    color: "var(--ink)",
    backgroundColor: "transparent",
    backgroundImage: "none",
    border: "1.5px solid var(--rule)",
    borderRadius: "0",
    padding: "3px 10px",
    margin: "0",
    lineHeight: "1.3",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  ".cm-panels .cm-button:hover": {
    borderColor: "var(--ink)",
    backgroundImage: "none",
  },
  ".cm-panels .cm-button:active": {
    backgroundColor: "var(--select)",
    backgroundImage: "none",
  },
  // A dialog's one action (Go, Rename) in ink.
  ".cm-panels .cm-dialog .cm-button[type=submit]": {
    color: "var(--paper)",
    backgroundColor: "var(--ink)",
    borderColor: "var(--ink)",
  },
  ".cm-panels .cm-dialog-close, .cm-panel.cm-search [name=close], .cm-panel.cm-panel-lint [name=close]":
    {
      font: "inherit",
      fontSize: "16px",
      lineHeight: "1",
      color: "var(--muted)",
      background: "none",
      border: "none",
      padding: "2px 4px",
      cursor: "pointer",
    },
  ".cm-panels .cm-dialog-close:hover, .cm-panel.cm-search [name=close]:hover, .cm-panel.cm-panel-lint [name=close]:hover":
    { color: "var(--ink)" },

  // Find and replace: the two fields, then their buttons, in columns.
  ".cm-panel.cm-search": {
    display: "grid",
    gridTemplateColumns: "minmax(10em, 22em) repeat(6, auto) 1fr",
    alignItems: "center",
    justifyItems: "start",
    gap: "6px",
    padding: "8px 40px 8px 12px",
    fontFamily: "var(--ui)",
    fontSize: "13.5px",
  },
  ".cm-panel.cm-search br": { display: "none" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label":
    { margin: "0" },
  ".cm-panel.cm-search .cm-textfield": {
    width: "100%",
    boxSizing: "border-box",
  },
  ".cm-panel.cm-search .cm-button": { justifySelf: "stretch" },
  ".cm-panel.cm-search .cm-textfield[name=replace]": { gridColumn: "1" },
  ".cm-panel.cm-search label": {
    display: "flex",
    alignItems: "center",
    gap: "5px",
    fontSize: "13px",
    color: "var(--muted)",
    whiteSpace: "nowrap",
    cursor: "pointer",
  },
  ".cm-panel.cm-search label:first-of-type": { marginLeft: "10px" },
  ".cm-panel.cm-search label:hover": { color: "var(--ink)" },
  ".cm-panel.cm-search input[type=checkbox]": {
    margin: "0",
    accentColor: "var(--ink)",
  },
  ".cm-panel.cm-search [name=close]": {
    position: "absolute",
    top: "10px",
    right: "10px",
  },
  // On a phone: each field across the panel, its buttons below it.
  "@media (max-width: 640px)": {
    ".cm-panel.cm-search": {
      display: "flex",
      flexWrap: "wrap",
      padding: "8px 36px 8px 12px",
    },
    ".cm-panel.cm-search .cm-textfield": { flexBasis: "100%" },
    ".cm-panel.cm-search label:first-of-type": { marginLeft: "4px" },
  },

  // Go to line and rename.
  ".cm-panels .cm-dialog": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 12px",
    fontFamily: "var(--ui)",
    fontSize: "13.5px",
  },
  ".cm-panels .cm-dialog form": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  ".cm-panels .cm-dialog label": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    color: "var(--muted)",
    fontSize: "13.5px",
    whiteSpace: "pre",
  },
  ".cm-panels .cm-dialog .cm-dialog-close": { position: "static" },
  ".cm-panels .cm-dialog input[name=line]": { width: "9ch" },

  // Problems (Ctrl Shift M): each one's first line in ink, the rest of
  // its message muted, as in the hover.
  ".cm-panel.cm-panel-lint": {
    fontFamily: "var(--ui)",
    fontSize: "13.5px",
  },
  ".cm-panel.cm-panel-lint ul": {
    maxHeight: "min(16em, 30vh)",
    outline: "none",
  },
  ".cm-panel.cm-panel-lint ul li.cm-diagnostic": {
    color: "var(--muted)",
    padding: "6px 40px 6px 12px",
    borderBottom: "1px solid var(--rule)",
    cursor: "pointer",
  },
  ".cm-panel.cm-panel-lint ul li.cm-diagnostic::first-line": {
    color: "var(--ink)",
  },
  ".cm-panel.cm-panel-lint ul [aria-selected]": {
    backgroundColor: "var(--select)",
    color: "var(--muted)",
  },
  ".cm-panel.cm-panel-lint ul:focus [aria-selected]": {
    backgroundColor: "var(--gold-wash)",
    color: "var(--muted)",
  },
  ".cm-panel.cm-panel-lint [name=close]": {
    position: "absolute",
    top: "6px",
    right: "10px",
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
    /** Close every open goal in reach in the proof at the caret. */
    closeInReach: (view: EditorView) => boolean;
    /** Undo or redo an edit made across files, if that's what's next. */
    linkedHistory: (view: EditorView, direction: "undo" | "redo") => boolean;
    /** Show a project file, by its URI (a link's target). */
    open: (uri: string) => boolean;
  };
  onDocChanged: (view: EditorView) => void;
  onCaretMoved: (view: EditorView) => void;
  /**
   * False for a file of a type a plugin declares (plugin.json `languages`):
   * plain text, without Aufbau's language and editing aids.
   */
  proof?: boolean;
  /** The file's semantic tokens, from the server. */
  tokens?: TokenSource;
  /** Whose each completion was, for the note column (lsp/proxy.ts). */
  completionSources?: CompletionSources;
}

/** CodeMirror's labels, in sentence case as elsewhere in Vienna. */
const phrases = () =>
  EditorState.phrases.of({
    rename: i18n.t(
      "Rename",
      {},
      { comment: "Button: rename a name everywhere it's used." },
    ),
    close: i18n.t(
      "Close",
      {},
      {
        comment:
          "Button: close a panel in the editor (search, go to line, rename).",
      },
    ),
    next: i18n.t(
      "Next",
      {},
      { comment: "Search panel button: the next match." },
    ),
    previous: i18n.t(
      "Previous",
      {},
      { comment: "Search panel button: the previous match." },
    ),
    all: i18n.t(
      "All",
      {},
      { comment: "Search panel button: select all matches." },
    ),
    "match case": i18n.t(
      "Match case",
      {},
      { comment: "Search panel option." },
    ),
    regexp: i18n.t(
      "Regexp",
      {},
      { comment: "Search panel option: search by regular expression." },
    ),
    "by word": i18n.t(
      "Whole word",
      {},
      { comment: "Search panel option: match whole words only." },
    ),
    replace: i18n.t(
      "Replace",
      {},
      { comment: "Search panel button: replace this match." },
    ),
    "replace all": i18n.t(
      "Replace all",
      {},
      { comment: "Search panel button." },
    ),
    go: i18n.t(
      "Go",
      {},
      { comment: "Go-to-line panel button: go to the line." },
    ),
  });

/** Undo and redo, ahead of the ordinary keys: an edit made across files. */
function linkedHistoryKeys(options: FileExtensionsOptions): Extension {
  return Prec.high(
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
  );
}

/**
 * Aufbau's own editing aids, for a theory or proof file: its language,
 * notation input, its own suggestions, unknowns, several cursors, closing
 * goals, going to a proof.
 */
function aufbauAids(options: FileExtensionsOptions): Extension {
  return [
    aufbauLanguage(),
    // Several cursors at once: Alt-click adds one (Ctrl-click goes to a
    // definition), and Ctrl-D on a named unknown selects it throughout its
    // proof (see unknowns.ts).
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    unknownKeymap,
    keymap.of([
      // Aufbau's "implementation" of a theorem is its proof block.
      { key: "Mod-F12", run: jumpToImplementation, preventDefault: true },
      { key: "Alt-Shift-Enter", run: options.commands.closeInReach },
    ]),
  ];
}

export function fileExtensions(options: FileExtensionsOptions): Extension {
  const proof = options.proof !== false;
  const server = serverCompletions(options.completionSources ?? (() => null));
  return [
    lineNumbers(),
    // Its gutter beside the line numbers, where there's something to fold.
    folding(),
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
      positionInfo: placeCompletionInfo,
      // In a proof, `\name` and operators too (notation.ts).
      override: [
        proof ? notationCompletion(options.notations, server) : server,
      ],
    }),
    steadyCompletionColumns,
    // Every file's: the servers' (any plugin's too) suggestions and
    // highlights.
    codeActions(proof),
    occurrences(),
    selectionRanges(),
    proof ? aufbauAids(options) : [],
    EditorState.tabSize.of(2),
    phrases(),
    EditorView.contentAttributes.of({
      spellcheck: "false",
      "aria-label": i18n.t(
        "Editor",
        {},
        { comment: "The text editor's accessible name." },
      ),
    }),
    options.client.plugin(options.uri, options.languageId),
    hoverTooltips({ hoverTime: 350 }),
    signatureHelp(),
    // Ahead of going to a definition: a Ctrl-click on a link opens it.
    links(options.commands.open),
    clickToDefinition,
    centerJumps,
    // Ahead of the ordinary history keys: an edit made across several files
    // (a rename) undoes in all of them.
    linkedHistoryKeys(options),
    keymap.of([
      ...jumpToDefinitionKeymap,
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
      { key: "F2", run: renameSymbol, preventDefault: true },
      { key: "Shift-Alt-f", run: format, preventDefault: true },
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
    options.tokens ? semanticTokens(options.tokens) : [],
    theme,
    // Last, as CodeMirror puts it: problems' marks go around the tokens'.
    steadyMessages,
  ];
}
