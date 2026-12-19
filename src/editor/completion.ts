// Completion from the editor's server, Aufbau's and the plugins' together
// (lsp/proxy.ts): CodeMirror's own source (serverCompletionSource), each
// plugin's items noted with its name in the third column, as the proxy
// recorded whose they were.

import type { CompletionSource } from "@codemirror/autocomplete";
import { LSPPlugin, serverCompletionSource } from "@codemirror/lsp-client";
import type * as lsp from "vscode-languageserver-protocol";
import type { NotedCompletion } from "./notation";

/** Whose each item was, of the completions given at a place, if known. */
export type CompletionSources = (
  uri: string,
  position: lsp.Position,
) => (string | null)[] | null;

export function serverCompletions(
  sources: CompletionSources,
): CompletionSource {
  return async (context) => {
    const result = await serverCompletionSource(context);
    const plugin = context.view && LSPPlugin.get(context.view);
    if (!result || !plugin) return result;
    const whose = sources(plugin.uri, plugin.toPosition(context.pos));
    // The options are the items, in order (lsp-client maps them so).
    if (!whose || whose.length !== result.options.length) return result;
    return {
      ...result,
      options: result.options.map((option, i): NotedCompletion => {
        const source = whose[i];
        return source ? { ...option, note: source } : option;
      }),
    };
  };
}
