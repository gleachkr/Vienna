// Code actions from the language server: proof suggestions at `auto?` and
// open goals today, refactorings later. When the caret pauses, ask the
// server for actions at the caret; if it has any, mark the line with a small
// bulb. Clicking the bulb, or pressing Ctrl-. (Cmd-. on a Mac) or
// Alt-Enter, opens the menu. Alt-Enter is there because on some Linux
// desktops Ctrl-. never reaches the page: the input method or GTK takes it
// for an emoji picker. Which actions exist is entirely the server's call.
// While a suggestion is highlighted in the menu, the lines it would change
// are shown as they would read after it, as virtual lines (see
// `previewField`). Adapted from Aufbau's web demo. Every file has it, for
// the plugins' suggestions (Tinymist's in a .typ file); a theory or proof
// file also has Vienna's own ("Fill in ?b") and the waits for a search.

import { LSPPlugin } from "@codemirror/lsp-client";
import {
  type EditorState,
  Facet,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type EditorView,
  keymap,
  EditorView as View,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n } from "../i18n";
import { offsetOf } from "../lsp/diagnostics";
import type { ViennaWorkspace } from "../lsp/workspace";
import { editsByUri } from "../lsp/workspace-edit";
import { matchedAt, rank } from "../ui/match";
import {
  occurrencesIn,
  selectPlaceAt,
  selectUnknown,
  UNKNOWN_IN_LINE,
} from "./unknowns";

const QUERY_DELAY_MS = 300;
/**
 * Lines that start a proof search (`by ?`, `auto?`, `exact?`,
 * `conversion?`) wait longer: a search holds the server for seconds and
 * can't be stopped, so it shouldn't start at every pause in typing.
 */
const SEARCH_DELAY_MS = 1000;
const SEARCH_LINE = /\bby\s+\?(?![\w?])|\b(?:auto|exact|conversion)\?/;
/** How long a search runs before the line says so. */
const SEARCHING_AFTER_MS = 400;

/**
 * A code action from a plugin, marked with the plugin's name: the server
 * the editor speaks to is Aufbau's and the plugins' together (lsp/proxy.ts),
 * which marks theirs.
 */
type SourcedAction = lsp.CodeAction & { viennaSource?: string };

/** A search under way for the line ending at `pos`, from one query. */
interface Searching {
  pos: number;
  generation: number;
}

const setSearching = StateEffect.define<Searching | null>();

class SearchingWidget extends WidgetType {
  override eq() {
    return true;
  }
  toDOM() {
    const note = document.createElement("span");
    note.className = "cm-vienna-searching";
    note.textContent = i18n.t(
      "searching…",
      {},
      { comment: "Shown after a line while a proof search runs." },
    );
    return note;
  }
}

// Kept by the view, not the document: when another file takes the view,
// the note goes with the file it was about, and can't land in the next.
const searchingNote = ViewPlugin.fromClass(
  class {
    searching: Searching | null = null;
    decorations = Decoration.none;
    update(update: ViewUpdate) {
      let next = this.searching;
      if (next && update.docChanged)
        next = { ...next, pos: update.changes.mapPos(next.pos) };
      for (const tr of update.transactions)
        for (const effect of tr.effects)
          if (effect.is(setSearching)) next = effect.value;
      if (next === this.searching) return;
      this.searching = next;
      this.decorations = next
        ? Decoration.set([
            Decoration.widget({
              widget: new SearchingWidget(),
              side: 1,
            }).range(next.pos),
          ])
        : Decoration.none;
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

interface Offer {
  actions: lsp.CodeAction[];
  pos: number;
}

const setOffer = StateEffect.define<Offer | null>();

class Bulb extends WidgetType {
  constructor(readonly offer: Offer) {
    super();
  }
  override eq(other: Bulb) {
    return other.offer === this.offer;
  }
  toDOM(view: EditorView) {
    const bulb = document.createElement("button");
    bulb.type = "button";
    bulb.className = "cm-vienna-bulb";
    const label =
      this.offer.actions.length === 1
        ? (this.offer.actions[0]?.title ??
          i18n.t(
            "Suggestion",
            {},
            { comment: "A suggested change to a proof." },
          ))
        : i18n.t(
            "{count, plural, one {# suggestion} other {# suggestions}}",
            { count: this.offer.actions.length },
          );
    bulb.title = label;
    bulb.setAttribute("aria-label", label);
    bulb.textContent = "◆";
    bulb.addEventListener("mousedown", (event) => {
      event.preventDefault();
      openMenu(view, bulb, this.offer.actions);
    });
    return bulb;
  }
  override ignoreEvent() {
    return true;
  }
}

const offerField = StateField.define<Offer | null>({
  create: () => null,
  update(value, tr) {
    let next = tr.docChanged ? null : value;
    for (const effect of tr.effects)
      if (effect.is(setOffer)) next = effect.value;
    return next;
  },
  provide: (field) =>
    View.decorations.from(field, (offer) =>
      offer
        ? Decoration.set([
            Decoration.widget({ widget: new Bulb(offer), side: 1 }).range(
              offer.pos,
            ),
          ])
        : Decoration.none,
    ),
});

/** Whether the file is a theory or proof file, Aufbau's. */
const aufbaus = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/** A line that starts a proof search, in Aufbau's file. */
function searching(view: EditorView, text: string): boolean {
  return view.state.facet(aufbaus) && SEARCH_LINE.test(text);
}

const timers = new WeakMap<
  EditorView,
  { timer: number; generation: number }
>();

function schedule(view: EditorView) {
  const state = timers.get(view) ?? { timer: 0, generation: 0 };
  timers.set(view, state);
  clearTimeout(state.timer);
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  state.timer = window.setTimeout(
    () => void query(view, state),
    searching(view, line.text) ? SEARCH_DELAY_MS : QUERY_DELAY_MS,
  );
}

async function query(view: EditorView, state: { generation: number }) {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return;
  // The server is shown another text for a moment (see close-goals.ts):
  // ask once it has this one back.
  if ((plugin.client.workspace as ViennaWorkspace).isProbing) {
    schedule(view);
    return;
  }
  const generation = ++state.generation;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  plugin.client.sync();
  const position = plugin.toPosition(head);
  // On a search line, say so if the answer is slow in coming.
  // Another file may have taken the view meanwhile (its plugins are new).
  const same = () => LSPPlugin.get(view) === plugin;
  const searchTimer = searching(view, line.text)
    ? window.setTimeout(() => {
        if (!same()) return;
        view.dispatch({
          effects: setSearching.of({ pos: line.to, generation }),
        });
      }, SEARCHING_AFTER_MS)
    : 0;
  let result: unknown = null;
  try {
    result = await plugin.client.request<lsp.CodeActionParams, unknown>(
      "textDocument/codeAction",
      {
        textDocument: { uri: plugin.uri },
        range: { start: position, end: position },
        context: { diagnostics: [] },
      },
    );
  } catch {
    result = null;
  }
  clearTimeout(searchTimer);
  if (!same()) return;
  if (view.plugin(searchingNote)?.searching?.generation === generation)
    view.dispatch({ effects: setSearching.of(null) });
  if (generation !== state.generation) return;
  if (
    view.state.selection.main.head !== head ||
    line.to > view.state.doc.length
  )
    return;
  const all = Array.isArray(result)
    ? (result as SourcedAction[]).filter((action) => action?.edit)
    : [];
  // Aufbau's, then the plugins' (placed among Vienna's own).
  const actions = view.state.facet(aufbaus)
    ? withLocalActions(
        view,
        all.filter((a) => !a.viennaSource),
        line.from,
        line.text,
        all.filter((a) => a.viennaSource),
      )
    : all;
  const current = view.state.field(offerField, false);
  if (actions.length)
    view.dispatch({ effects: setOffer.of({ actions, pos: line.to }) });
  else if (current) view.dispatch({ effects: setOffer.of(null) });
}

/** Vienna's own suggestion: put a cursor on each occurrence of an unknown. */
const FILL_UNKNOWN = "vienna.fillUnknown";

/**
 * The server's suggestions, plus "Fill in ?b" for each named unknown on
 * the line ("everywhere" when it occurs more than once in its proof), and
 * the plugins'. They go before "Admit with sorry!", which stays last.
 */
function withLocalActions(
  view: EditorView,
  server: lsp.CodeAction[],
  lineFrom: number,
  lineText: string,
  plugins: lsp.CodeAction[] = [],
): lsp.CodeAction[] {
  const local: lsp.CodeAction[] = [];
  const seen = new Set<string>();
  for (const match of lineText.matchAll(UNKNOWN_IN_LINE)) {
    const name = match[0];
    const at = lineFrom + (match.index ?? 0);
    if (seen.has(name)) continue;
    seen.add(name);
    const many = occurrencesIn(view.state, name, at).length > 1;
    local.push({
      title: many
        ? i18n.t(
            "Fill in {name} everywhere",
            { name },
            { comment: "{name} is an unknown in a proof, like ?b." },
          )
        : i18n.t(
            "Fill in {name}",
            { name },
            { comment: "{name} is an unknown in a proof, like ?b." },
          ),
      command: { title: "Fill in", command: FILL_UNKNOWN, arguments: [at] },
    });
  }
  local.push(...plugins);
  if (!local.length) return server;
  const admit = server.findIndex((a) => a.title.startsWith("Admit"));
  const cut = admit < 0 ? server.length : admit;
  return [...server.slice(0, cut), ...local, ...server.slice(cut)];
}

// ------------------------------------------------------------- preview

/**
 * A run of whole lines and what they would read after an action, or, when
 * the action only adds lines, the place they would go (from === to).
 */
interface Preview {
  from: number;
  to: number;
  /** Adds lines without replacing any: drawn before the line at `from`. */
  insert: boolean;
  lines: Array<{ text: string; changed: boolean }>;
}

const setPreview = StateEffect.define<Preview[] | null>();

class PreviewWidget extends WidgetType {
  constructor(readonly lines: Preview["lines"]) {
    super();
  }
  override eq(other: PreviewWidget) {
    return (
      other.lines.length === this.lines.length &&
      other.lines.every(
        (l, i) =>
          l.text === this.lines[i]?.text &&
          l.changed === this.lines[i]?.changed,
      )
    );
  }
  toDOM() {
    const block = document.createElement("div");
    block.className = "cm-vienna-preview";
    block.setAttribute(
      "aria-label",
      i18n.t("Preview of the highlighted suggestion"),
    );
    for (const line of this.lines) {
      const div = document.createElement("div");
      div.className = line.changed
        ? "cm-vienna-preview-line cm-vienna-preview-changed"
        : "cm-vienna-preview-line";
      // An empty line still takes a line's height.
      div.textContent = line.text || "\u200b";
      block.append(div);
    }
    return block;
  }
  override ignoreEvent() {
    return true;
  }
}

/**
 * The highlighted suggestion's effect, drawn over the lines it changes. A
 * block replacement, so the lines it adds have no line numbers: they are
 * not in the document until the suggestion is applied.
 */
const previewField = StateField.define<Preview[] | null>({
  create: () => null,
  update(value, tr) {
    let next = tr.docChanged ? null : value;
    for (const effect of tr.effects)
      if (effect.is(setPreview)) next = effect.value;
    return next;
  },
  provide: (field) =>
    View.decorations.from(field, (previews) =>
      previews?.length
        ? Decoration.set(
            previews.map((p) =>
              p.insert
                ? Decoration.widget({
                    widget: new PreviewWidget(p.lines),
                    block: true,
                    side: -1,
                  }).range(p.from)
                : Decoration.replace({
                    widget: new PreviewWidget(p.lines),
                    block: true,
                  }).range(p.from, p.to),
            ),
            true,
          )
        : Decoration.none,
    ),
});

/** What this action would do to the lines of this file it touches. */
function previewsFor(
  state: EditorState,
  uri: string,
  action: lsp.CodeAction,
): Preview[] {
  const doc = state.doc;
  const edits = (editsByUri(action.edit).get(uri) ?? [])
    .map((e) => ({
      from: offsetOf(doc, e.range.start),
      to: offsetOf(doc, e.range.end),
      insert: e.newText,
    }))
    .sort((a, b) => a.from - b.from);
  const previews: Preview[] = [];
  let covered = -1;
  for (const edit of edits) {
    const first = doc.lineAt(edit.from);
    const last = doc.lineAt(edit.to);
    // Edits sharing lines with one already previewed are left out; the
    // server sends one edit per action today.
    if (first.from <= covered) continue;
    covered = last.to;
    const before = doc.sliceString(first.from, last.to).split("\n");
    const after = (
      doc.sliceString(first.from, edit.from) +
      edit.insert +
      doc.sliceString(edit.to, last.to)
    ).split("\n");
    // Lines the edit leaves as they are, at either end, stay real lines
    // (with their numbers); only the lines between are previewed.
    let line = first.number;
    while (before.length && after.length && before[0] === after[0]) {
      before.shift();
      after.shift();
      line++;
    }
    while (before.length && after.length && before.at(-1) === after.at(-1)) {
      before.pop();
      after.pop();
    }
    if (!after.length && !before.length) continue;
    const lines = after.map((text) => ({
      text,
      changed: !before.includes(text),
    }));
    if (before.length) {
      previews.push({
        from: doc.line(line).from,
        to: doc.line(line + before.length - 1).to,
        insert: false,
        lines,
      });
    } else if (line <= doc.lines) {
      const at = doc.line(line).from;
      previews.push({ from: at, to: at, insert: true, lines });
    }
  }
  return previews;
}

let closeOpenMenu: (() => void) | null = null;

/**
 * The suggestions menu. Typing filters it, with no field of its own: the
 * list narrows (ranked as the palette ranks, the server's order breaking
 * ties), the letters that matched are set in bold, and Backspace takes one
 * back. The arrow keys move the highlight and Enter applies it. Focus sits
 * on the menu while it's open, so keys never reach the editor.
 */
function openMenu(
  view: EditorView,
  anchor: Element,
  actions: lsp.CodeAction[],
) {
  closeOpenMenu?.();
  const menu = document.createElement("div");
  menu.className = "vienna-menu";
  menu.tabIndex = -1;
  menu.setAttribute("role", "listbox");
  menu.setAttribute(
    "aria-label",
    i18n.t(
      "Suggestions",
      {},
      { comment: "The menu of suggested changes to a proof." },
    ),
  );

  let query = "";
  let shown = actions;
  let active = 0;
  const apply = (action: lsp.CodeAction | undefined) => {
    if (!action) return;
    close();
    applyAction(view, action);
    view.focus();
  };
  const render = () => {
    shown = rank(query, actions, (a) => a.title, Infinity);
    active = Math.min(active, Math.max(0, shown.length - 1));
    menu.replaceChildren(
      ...shown.map((action, i) => {
        const item = document.createElement("button");
        item.type = "button";
        item.tabIndex = -1;
        item.id = `vienna-menu-item-${i}`;
        item.setAttribute("role", "option");
        item.append(
          ...emphasize(action.title, matchedAt(query, action.title)),
        );
        // A plugin's suggestion says whose it is.
        const source = (action as SourcedAction).viennaSource;
        if (source) {
          const note = document.createElement("span");
          note.className = "vienna-menu-source";
          note.textContent = source;
          item.append(note);
        }
        item.addEventListener("mousemove", () => {
          if (active !== i) {
            active = i;
            highlight();
          }
        });
        // Keep focus on the menu; apply on release.
        item.addEventListener("mousedown", (e) => e.preventDefault());
        item.addEventListener("click", () => apply(action));
        return item;
      }),
    );
    if (!shown.length) {
      const none = document.createElement("p");
      none.className = "vienna-menu-none";
      none.textContent = i18n.t("No matches for “{query}”", { query });
      menu.append(none);
    }
    highlight();
  };
  const plugin = LSPPlugin.get(view);
  const anchorBottom = () => {
    // Below the preview, if there's one; else below the anchor's line. A
    // preview that replaced the line took the bulb with it, and the bulb
    // drawn when it went is another: that one, not the one taken out
    // (which measures 0, putting the menu at the top of the screen).
    const preview = view.dom.querySelector(".cm-vienna-preview");
    if (preview) return preview.getBoundingClientRect().bottom;
    const at = anchor.isConnected
      ? anchor
      : view.dom.querySelector(".cm-vienna-bulb");
    return at ? lineBottom(at) : top;
  };
  const showPreview = (action: lsp.CodeAction | undefined) => {
    const previews =
      action && plugin ? previewsFor(view.state, plugin.uri, action) : [];
    view.dispatch({
      effects: setPreview.of(previews.length ? previews : null),
    });
    // The preview can add lines; keep the menu just below it.
    view.requestMeasure({
      read: anchorBottom,
      write: (bottom) => {
        if (menu.isConnected) menu.style.top = `${bottom + 4}px`;
      },
    });
  };
  const highlight = () => {
    showPreview(shown[active]);
    menu.querySelectorAll("button").forEach((item, i) => {
      item.classList.toggle("active", i === active);
      item.setAttribute("aria-selected", String(i === active));
    });
    if (shown.length)
      menu.setAttribute(
        "aria-activedescendant",
        `vienna-menu-item-${active}`,
      );
    else menu.removeAttribute("aria-activedescendant");
    menu
      .querySelector(`#vienna-menu-item-${active}`)
      ?.scrollIntoView({ block: "nearest" });
  };
  // Measured before the first preview, which may replace the anchor's line.
  const rect = anchor.getBoundingClientRect();
  const top = lineBottom(anchor);
  render();

  document.body.appendChild(menu);
  menu.style.top = `${top + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  // Keep the menu's width as the list narrows, so it doesn't jump about.
  menu.style.width = `${menu.offsetWidth}px`;

  const onPointer = (event: MouseEvent) => {
    if (!menu.contains(event.target as Node)) close();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const typed =
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey;
    if (event.key === "Escape") {
      close();
      view.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (shown.length) {
        const step = event.key === "ArrowDown" ? 1 : shown.length - 1;
        active = (active + step) % shown.length;
        highlight();
      }
    } else if (event.key === "Enter") {
      apply(shown[active]);
    } else if (event.key === "Backspace") {
      query = query.slice(0, -1);
      active = 0;
      render();
    } else if (typed) {
      query += event.key;
      active = 0;
      render();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  function close() {
    if (view.state.field(previewField, false))
      view.dispatch({ effects: setPreview.of(null) });
    menu.remove();
    document.removeEventListener("mousedown", onPointer);
    document.removeEventListener("keydown", onKey, true);
    closeOpenMenu = null;
  }
  setTimeout(() => document.addEventListener("mousedown", onPointer), 0);
  document.addEventListener("keydown", onKey, true);
  closeOpenMenu = close;
  menu.focus();
}

/** A title as text, with the characters at these indices in bold. */
function emphasize(text: string, at: number[] | null): Node[] {
  if (!at?.length) return [document.createTextNode(text)];
  const marked = new Set(at);
  const nodes: Node[] = [];
  let run = "";
  let bold = false;
  const flush = () => {
    if (!run) return;
    if (bold) {
      const b = document.createElement("b");
      b.textContent = run;
      nodes.push(b);
    } else nodes.push(document.createTextNode(run));
    run = "";
  };
  // By UTF-16 unit, as matchedAt counts.
  for (let i = 0; i < text.length; i++) {
    if (marked.has(i) !== bold) {
      flush();
      bold = !bold;
    }
    run += text[i];
  }
  flush();
  return nodes;
}

/** Apply a code action's edits, in this file and any other it touches. */
function applyAction(view: EditorView, action: lsp.CodeAction): void {
  if (action.command?.command === FILL_UNKNOWN) {
    const [at] = (action.command.arguments ?? []) as [number];
    view.dispatch({ effects: setOffer.of(null) });
    selectUnknown(view, at);
    return;
  }
  const plugin = LSPPlugin.get(view);
  if (!plugin || !action.edit) return;
  const perUri = editsByUri(action.edit);
  // Every file, this one included, goes through the workspace, so an action
  // touching several files undoes as one step (see ViennaWorkspace).
  const workspace = plugin.client.workspace;
  for (const [uri, edits] of perUri) {
    const doc =
      uri === plugin.uri ? view.state.doc : workspace.getFile(uri)?.doc;
    if (!doc) continue;
    const changes = edits.map((e) => ({
      from: offsetOf(doc, e.range.start),
      to: offsetOf(doc, e.range.end),
      insert: e.newText,
    }));
    workspace.updateFile(uri, {
      changes,
      userEvent: "input.codeaction",
      ...(uri === plugin.uri ? { effects: setOffer.of(null) } : {}),
    });
  }
  // The server's way to put the cursor on the first open goal an action
  // leaves behind. Its `?` is selected, as by Tab, so typing replaces it.
  const command = action.command;
  if (command?.command === "aufbau.showOpenGoal") {
    const [uri, range] = (command.arguments ?? []) as [
      string,
      lsp.Range | undefined,
    ];
    if (uri === plugin.uri && range?.start) {
      const at = offsetOf(view.state.doc, range.start);
      if (!selectPlaceAt(view, at))
        view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    }
  }
}

/**
 * The bottom of the line an element (the bulb) is in, or of the element
 * itself outside one: the menu goes below the line, as below a preview of
 * it, not below the bulb, which is shorter than its line.
 */
function lineBottom(element: Element): number {
  return (element.closest(".cm-line") ?? element).getBoundingClientRect()
    .bottom;
}

function openAtCursor(view: EditorView): boolean {
  const offer = view.state.field(offerField, false);
  if (!offer) return false;
  const bulb = view.dom.querySelector(".cm-vienna-bulb");
  const anchor = bulb ?? view.contentDOM;
  openMenu(view, anchor, offer.actions);
  return true;
}

/**
 * Open the suggestions at the caret, asking the server first if they
 * haven't arrived yet. Resolves to whether there were any.
 */
export async function showSuggestions(view: EditorView): Promise<boolean> {
  if (openAtCursor(view)) return true;
  const state = timers.get(view) ?? { timer: 0, generation: 0 };
  timers.set(view, state);
  clearTimeout(state.timer);
  await query(view, state);
  return openAtCursor(view);
}

/** The suggestions menu; `aufbau` for a theory or proof file. */
export function codeActions(aufbau: boolean) {
  return [
    aufbaus.of(aufbau),
    offerField,
    previewField,
    searchingNote,
    View.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged) schedule(update.view);
    }),
    keymap.of(
      ["Mod-.", "Alt-Enter"].map((key) => ({
        key,
        run: (view: EditorView) => {
          void showSuggestions(view);
          return true;
        },
      })),
    ),
  ];
}
