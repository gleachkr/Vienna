// Completion from the editor's server, Aufbau's and the plugins' together
// (lsp/proxy.ts): CodeMirror's own source (serverCompletionSource), each
// plugin's items noted with its name in the third column, as the proxy
// recorded whose they were. An item without documentation, where a server
// resolves items, has it fetched when it's chosen (`completionItem/
// resolve`, which the proxy asks of the server that gave it): a citation's
// entry, say, written out.

import type { CompletionSource } from "@codemirror/autocomplete";
import { LSPPlugin, serverCompletionSource } from "@codemirror/lsp-client";
import { Direction, type EditorView, type Rect } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import type { NotedCompletion } from "./notation";

/**
 * Of the completions given at a place, if known: whose each item was, and
 * the items, as given.
 */
export type CompletionSources = (
  uri: string,
  position: lsp.Position,
) => { sources: (string | null)[]; items: lsp.CompletionItem[] } | null;

export function serverCompletions(
  sources: CompletionSources,
): CompletionSource {
  return async (context) => {
    const result = await serverCompletionSource(context);
    const plugin = context.view && LSPPlugin.get(context.view);
    if (!result || !plugin) return result;
    const given = sources(plugin.uri, plugin.toPosition(context.pos));
    // The options are the items, in order (lsp-client maps them so).
    if (!given || given.sources.length !== result.options.length)
      return result;
    const resolves =
      !!plugin.client.serverCapabilities?.completionProvider?.resolveProvider;
    return {
      ...result,
      options: result.options.map((option, i): NotedCompletion => {
        const source = given.sources[i];
        const item = given.items[i];
        const noted = source ? { ...option, note: source } : option;
        return resolves && item && !option.info
          ? { ...noted, info: () => resolvedInfo(plugin, item) }
          : noted;
      }),
    };
  };
}

/** An item's documentation, resolved; none if there's none to show. */
async function resolvedInfo(
  plugin: LSPPlugin,
  item: lsp.CompletionItem,
): Promise<Node | null> {
  let resolved: lsp.CompletionItem | null = null;
  try {
    resolved = await plugin.client.request<
      lsp.CompletionItem,
      lsp.CompletionItem | null
    >("completionItem/resolve", item);
  } catch {
    return null;
  }
  if (!resolved?.documentation) return null;
  // As lsp-client shows an item's own documentation.
  const element = document.createElement("div");
  element.className = "cm-lsp-documentation cm-lsp-completion-documentation";
  element.innerHTML = plugin.docToHTML(resolved.documentation);
  return element;
}

/**
 * Where a suggestion's documentation goes, beside the list: as CodeMirror
 * places it (its defaultPositionInfo), but frame to frame. CodeMirror
 * measures from the list's outer edge and places from inside its border,
 * which put the documentation two borders below the list. Here its top
 * border is the list's when the first suggestion is chosen, and sits just
 * above any other chosen, as the list's does above the first.
 */
export function placeCompletionInfo(
  view: EditorView,
  list: Rect,
  option: Rect,
  info: Rect,
  space: Rect,
): { style: string; class: string } {
  // The list (its rect is measured; CodeMirror passes it too, untyped).
  const tooltip = view.dom.querySelector<HTMLElement>(
    ".cm-tooltip-autocomplete",
  );
  const scaleY = tooltip
    ? (list.bottom - list.top) / tooltip.offsetHeight
    : 1;
  const scaleX = tooltip ? (list.right - list.left) / tooltip.offsetWidth : 1;
  // The list's border, on screen.
  const border = tooltip
    ? (Number.parseFloat(getComputedStyle(tooltip).borderTopWidth) || 0) *
      scaleY
    : 0;
  const rtl = view.textDirection === Direction.RTL;
  const spaceLeft = list.left - space.left;
  const spaceRight = space.right - list.right;
  const infoWidth = info.right - info.left;
  const infoHeight = info.bottom - info.top;
  let left = rtl;
  if (left && spaceLeft < Math.min(infoWidth, spaceRight)) left = false;
  else if (!left && spaceRight < Math.min(infoWidth, spaceLeft)) left = true;
  let side = "top";
  let offset: number;
  let maxWidth: number;
  let narrow = false;
  if (infoWidth <= (left ? spaceLeft : spaceRight)) {
    const top = Math.max(
      space.top,
      Math.min(option.top - border, space.bottom - infoHeight),
    );
    offset = top - list.top - border;
    maxWidth = Math.min(400, left ? spaceLeft : spaceRight);
  } else {
    // Too wide for beside it: under the chosen suggestion, or over it.
    narrow = true;
    maxWidth = Math.min(
      400,
      (rtl ? list.right : space.right - list.left) - 30,
    );
    const spaceBelow = space.bottom - list.bottom;
    if (spaceBelow >= infoHeight || spaceBelow > list.top)
      offset = option.bottom - list.top - border;
    else {
      side = "bottom";
      offset = list.bottom - option.top - border;
    }
  }
  return {
    style: `${side}: ${offset / scaleY}px; max-width: ${maxWidth / scaleX}px`,
    class: `cm-completionInfo-${narrow ? (rtl ? "left-narrow" : "right-narrow") : left ? "left" : "right"}`,
  };
}
