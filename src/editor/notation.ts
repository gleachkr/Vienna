// Typing notation. One completion source handles three cases:
//
// - `\name` (Lean-style input): the project's notation for the term `name`
//   (`\imp` → →), then the general table (`\forall` → ∀). Choosing one
//   replaces `\name` with the symbol.
// - An operator typed in a formula (`->`): the server's notation tokens
//   that start with it, together with the other spellings of the same term,
//   so `->` offers → when the theory declares both.
// - Anything else goes to the language server as usual.

import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  currentCompletions,
} from "@codemirror/autocomplete";
import { LSPPlugin, serverCompletionSource } from "@codemirror/lsp-client";
import { EditorView } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n } from "../i18n";
import { isUnicode, type Notation } from "../notation";
import { score } from "../ui/match";
import { UNICODE_SYMBOLS } from "../unicode";

/** `\` and the start of a symbol's name, which may be empty so far. */
const BACKSLASH = /\\[\w^']*$/;
/** A run of operator characters: no letters, spaces or structural marks. */
const OPERATOR = /[^\w\s$()[\]{},;:.]+$/u;
const OPERATOR_CHAR = /^[^\w\s$()[\]{},;:.]$/u;

/** Inside `$ … $` on this line: an odd number of `$` before the cursor. */
function inFormula(context: CompletionContext): boolean {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  return ((before.match(/\$/g) ?? []).length & 1) === 1;
}

// Sections sort by rank, not name: the project's notation comes first.
const projectSection = () => ({
  name: i18n.t(
    "This project",
    {},
    { comment: "Heading in the symbol list: the project's own notation." },
  ),
  rank: 0,
});
const symbolsSection = () => ({
  name: i18n.t(
    "Symbols",
    {},
    { comment: "Heading in the symbol list: the general table of symbols." },
  ),
  rank: 1,
});

/**
 * A completion with a third column: what it is (`Greek`, `infixr imp`),
 * after how it's typed (the detail). See `noteColumn`.
 */
export interface NotedCompletion extends Completion {
  note?: string;
}

/** Renders a completion's note as the list's third column. */
export const noteColumn = {
  position: 90,
  render(completion: Completion): Node | null {
    const note = (completion as NotedCompletion).note;
    if (!note) return null;
    const span = document.createElement("span");
    span.className = "cm-completionNote";
    span.textContent = note;
    return span;
  },
};

/**
 * Column widths for the completion list, from every option it holds rather
 * than the hundred or so CodeMirror draws at a time, so the list keeps its
 * width as you scroll through it. In characters: the list is set in a
 * monospace font. Set as --label-ch, --detail-ch and --note-ch on the list
 * (see the editor theme).
 */
export const steadyCompletionColumns = EditorView.updateListener.of(
  (update) => {
    const options = currentCompletions(update.state);
    if (!options.length) return;
    const list = update.view.dom.querySelector<HTMLElement>(
      ".cm-tooltip-autocomplete > ul",
    );
    if (!list) return;
    const chars = (text: string | undefined) => [...(text ?? "")].length;
    let label = 0;
    let detail = 0;
    let note = 0;
    for (const option of options) {
      label = Math.max(label, chars(option.displayLabel ?? option.label));
      detail = Math.max(detail, chars(option.detail));
      note = Math.max(note, chars((option as NotedCompletion).note));
    }
    for (const [name, value] of [
      ["--label-ch", label],
      ["--detail-ch", detail],
      ["--note-ch", note],
    ] as const) {
      if (list.style.getPropertyValue(name) !== String(value))
        list.style.setProperty(name, String(value));
    }
  },
);

export function backslashOptions(
  notations: readonly Notation[],
): NotedCompletion[] {
  const options: NotedCompletion[] = [];
  const seen = new Set<string>();
  const project = projectSection();
  const symbols = symbolsSection();
  // The project's own Unicode notation first. Its ASCII spellings are
  // easier typed directly, so they aren't offered here.
  for (const n of notations) {
    const key = `${n.term} ${n.token}`;
    if (!isUnicode(n.token) || seen.has(key)) continue;
    seen.add(key);
    options.push({
      label: `\\${n.term}`,
      displayLabel: n.token,
      detail: `\\${n.term}`,
      note: `${n.kind} ${n.term}`,
      apply: n.token,
      boost: 1,
      section: project,
    });
  }
  for (const s of UNICODE_SYMBOLS) {
    for (const name of s.names) {
      options.push({
        label: `\\${name}`,
        displayLabel: s.symbol,
        detail: `\\${name}`,
        note: s.group,
        apply: s.symbol,
        section: symbols,
      });
    }
  }
  return options;
}

async function notationItems(
  context: CompletionContext,
): Promise<lsp.CompletionItem[]> {
  const plugin = context.view && LSPPlugin.get(context.view);
  if (!plugin) return [];
  plugin.client.sync();
  try {
    const result = await plugin.client.request<
      lsp.CompletionParams,
      lsp.CompletionList | lsp.CompletionItem[] | null
    >("textDocument/completion", {
      textDocument: { uri: plugin.uri },
      position: plugin.toPosition(context.pos),
    });
    const items = Array.isArray(result) ? result : (result?.items ?? []);
    return items.filter((item) => item.kind === 24);
  } catch {
    return [];
  }
}

/** Server notation tokens starting with `typed`, and their other spellings. */
export function operatorOptions(
  typed: string,
  items: readonly lsp.CompletionItem[],
): Completion[] {
  const matching = items.filter((i) => i.label.startsWith(typed));
  const terms = new Set(matching.map((i) => i.detail));
  const options: Completion[] = [];
  for (const item of items) {
    if (!terms.has(item.detail) || item.label === typed) continue;
    // Filter on what was typed, show the token it becomes.
    const spelled =
      matching.find((m) => m.detail === item.detail)?.label ?? typed;
    options.push({
      label: spelled,
      displayLabel: item.label,
      detail: item.detail ?? "",
      apply: item.label,
    });
  }
  // Unicode spellings first: they're what typing an operator is reaching for.
  return options.sort(
    (a, b) =>
      Number(isUnicode(String(b.apply))) - Number(isUnicode(String(a.apply))),
  );
}

/**
 * The symbols matching `typed` (`\` and a name so far), best first, as the
 * palette ranks: exact names, then prefixes, substrings, scattered letters;
 * a match in the same case beats one in another. Ties, and the list for a
 * bare `\`, keep the given order: the project's notation, then the table's.
 */
export function rankSymbols<T extends Completion>(
  typed: string,
  options: readonly T[],
): T[] {
  const scored: Array<{ option: T; s: number; index: number }> = [];
  // Every label starts with the backslash; match the names after it, so a
  // bare `\` matches all alike.
  const name = typed.slice(1);
  options.forEach((option, index) => {
    const label = option.label.slice(1);
    const exact = score(name, label, true);
    const loose = score(name, label);
    const s = exact !== null ? exact + 50 : loose;
    if (s !== null) scored.push({ option, s, index });
  });
  scored.sort((a, b) => b.s - a.s || a.index - b.index);
  return scored.map((entry) => entry.option);
}

export function notationCompletion(
  getNotations: () => readonly Notation[],
  /** Where other completions come from: the server's. */
  server: CompletionSource = serverCompletionSource,
): CompletionSource {
  return async (context): Promise<CompletionResult | null> => {
    const backslash = context.matchBefore(BACKSLASH);
    // A bare `\` right after an operator character is part of an ASCII
    // operator (`/\`), not the start of a symbol's name.
    const partOfOperator =
      backslash?.text === "\\" &&
      OPERATOR_CHAR.test(
        context.state.sliceDoc(backslash.from - 1, backslash.from),
      );
    if (backslash && !partOfOperator) {
      return {
        from: backslash.from,
        options: rankSymbols(
          backslash.text,
          backslashOptions(getNotations()),
        ),
        // Ranked here, not by CodeMirror, whose order for a bare `\` is
        // alphabetical: subscripts and brackets before logic.
        filter: false,
      };
    }
    const operator = context.matchBefore(OPERATOR);
    if (operator && !context.explicit && inFormula(context)) {
      const options = operatorOptions(
        operator.text,
        await notationItems(context),
      );
      if (!options.length) return null;
      return { from: operator.from, options, filter: false };
    }
    return server(context);
  };
}
