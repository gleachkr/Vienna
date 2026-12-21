// Links in a file, from the server's documentLink: the paths a Typst file
// includes or reads (`#include "intro.typ"`), a URL it links to. While
// Ctrl (Cmd on a Mac) is held they're underlined, and a click opens the
// target: a file of the project in the editor, a web page in a new tab.
// Asked for when the key goes down, for the text as it is then, so
// nothing is asked while typing; a click elsewhere goes to a definition
// as before.

import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
} from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { offsetOf } from "../lsp/diagnostics";

interface Link {
  from: number;
  to: number;
  target: string;
}

/** The links of the text as it is, or null until asked (or edited). */
const setLinks = StateEffect.define<Link[]>();

const linkField = StateField.define<Link[] | null>({
  create: () => null,
  update(links, tr) {
    for (const effect of tr.effects)
      if (effect.is(setLinks)) return effect.value;
    return tr.docChanged ? null : links;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (links) =>
      links?.length
        ? Decoration.set(
            links.map((l) => mark.range(l.from, l.to)),
            true,
          )
        : (Decoration.none as DecorationSet),
    ),
});

const mark = Decoration.mark({ class: "cm-vienna-link" });

/** The links in the file, asked for if they aren't known for this text. */
async function linksOf(view: EditorView): Promise<Link[]> {
  const known = view.state.field(linkField, false);
  if (known) return known;
  const plugin = LSPPlugin.get(view);
  if (!plugin?.client.serverCapabilities?.documentLinkProvider) return [];
  const state = view.state;
  plugin.client.sync();
  let answer: lsp.DocumentLink[] | null = null;
  try {
    answer = await plugin.client.request<
      lsp.DocumentLinkParams,
      lsp.DocumentLink[] | null
    >("textDocument/documentLink", { textDocument: { uri: plugin.uri } });
  } catch {
    answer = null;
  }
  if (view.state.doc !== state.doc || LSPPlugin.get(view) !== plugin)
    return [];
  const links = (answer ?? []).flatMap((l) => {
    // Within the text, and over some of it: a mark can't be empty.
    const from = offsetOf(state.doc, l.range.start);
    const to = offsetOf(state.doc, l.range.end);
    return l.target && from < to ? [{ from, to, target: l.target }] : [];
  });
  view.dispatch({ effects: setLinks.of(links) });
  return links;
}

const isMod = (event: KeyboardEvent | MouseEvent) =>
  event.ctrlKey || event.metaKey;

/** Whether Ctrl (Cmd) is held: the editor marked, for the underlines. */
const holding = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      window.addEventListener("keydown", this.key);
      window.addEventListener("keyup", this.key);
      window.addEventListener("blur", this.release);
    }
    key = (event: KeyboardEvent) => {
      const held = isMod(event);
      this.view.dom.classList.toggle("cm-vienna-mod", held);
      if (held && this.view.hasFocus) void linksOf(this.view);
    };
    release = () => this.view.dom.classList.remove("cm-vienna-mod");
    destroy() {
      window.removeEventListener("keydown", this.key);
      window.removeEventListener("keyup", this.key);
      window.removeEventListener("blur", this.release);
    }
  },
);

/**
 * Ctrl-click (Cmd-click) on a link opens it; `open` shows a project file,
 * saying whether it could.
 */
export function links(open: (uri: string) => boolean) {
  return [
    linkField,
    holding,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!isMod(event) || event.button !== 0) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const link =
          pos == null
            ? undefined
            : view.state
                .field(linkField, false)
                ?.find((l) => l.from <= pos && pos < l.to);
        if (!link) return false;
        event.preventDefault();
        if (/^https?:/i.test(link.target))
          window.open(link.target, "_blank", "noopener");
        else open(link.target);
        return true;
      },
    }),
    EditorView.theme({
      "&.cm-vienna-mod .cm-vienna-link": {
        textDecoration: "underline",
        textUnderlineOffset: "3px",
        cursor: "pointer",
      },
    }),
  ];
}
