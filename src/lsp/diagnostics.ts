// Diagnostics for every file, on screen or not. The server publishes them
// per file; the file list and status line count them, and the editor draws
// the ones for the file it shows. Plugins publish theirs beside the
// server's (src/plugins/host.ts), each against the text it was sent, and
// they count and draw the same way, marked with the plugin's name.

import {
  type Diagnostic,
  forEachDiagnostic,
  linter,
  setDiagnostics,
  setDiagnosticsEffect,
} from "@codemirror/lint";
import { LSPPlugin } from "@codemirror/lsp-client";
import type {
  ChangeSet,
  EditorState,
  Text,
  Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n } from "../i18n";
import type { ProjectFile } from "./workspace";

export interface Counts {
  errors: number;
  warnings: number;
  /** Open goals (`by ?`): warnings, but work left rather than a problem. */
  goals: number;
}

export const NO_COUNTS: Counts = { errors: 0, warnings: 0, goals: 0 };

/** Placeholder entries the server uses to report how a search ended. */
const SEARCH_STATUS = "search-status";
/** The code of an open goal's warning: its error's name. */
const OPEN_GOAL = "OpenGoal";

export const isOpenGoal = (d: lsp.Diagnostic) => d.code === OPEN_GOAL;

export function countDiagnostics(
  diagnostics: readonly lsp.Diagnostic[],
): Counts {
  const counts = { ...NO_COUNTS };
  for (const d of diagnostics) {
    if (d.code === SEARCH_STATUS) continue;
    const severity = d.severity ?? 1;
    if (isOpenGoal(d)) counts.goals++;
    else if (severity === 1) counts.errors++;
    else if (severity === 2) counts.warnings++;
  }
  return counts;
}

export function addCounts(a: Counts, b: Counts): Counts {
  return {
    errors: a.errors + b.errors,
    warnings: a.warnings + b.warnings,
    goals: a.goals + b.goals,
  };
}

const SEVERITY = ["error", "error", "warning", "info", "hint"] as const;

/** Offset of an LSP position in `doc`; LSP and CodeMirror both count UTF-16. */
export function offsetOf(doc: Text, position: lsp.Position): number {
  // Past the last line (the end of a file with no final newline): the end.
  if (position.line >= doc.lines) return doc.length;
  const lineNumber = Math.max(position.line + 1, 1);
  const line = doc.line(lineNumber);
  return Math.min(line.from + Math.max(position.character, 0), line.to);
}

/** LSP's diagnostic tags, as classes on the marked text. */
const TAG_CLASS: Record<number, string> = {
  1: "cm-unnecessary",
  2: "cm-deprecated",
};

/**
 * Convert server diagnostics, which refer to the text last sent to the
 * server, into CodeMirror diagnostics for the current text. `source` names
 * a plugin's.
 */
export function toEditorDiagnostics(
  items: readonly lsp.Diagnostic[],
  syncedDoc: Text,
  unsynced: ChangeSet | null,
  source?: string,
): Diagnostic[] {
  const map = (pos: number, assoc: number) =>
    unsynced ? unsynced.mapPos(pos, assoc) : pos;
  return items.map((item) => {
    const from = map(offsetOf(syncedDoc, item.range.start), 1);
    const to = Math.max(from, map(offsetOf(syncedDoc, item.range.end), -1));
    const tags = (item.tags ?? [])
      .map((tag) => TAG_CLASS[tag])
      .filter(Boolean);
    return {
      from,
      to,
      severity: SEVERITY[item.severity ?? 1] ?? "error",
      message:
        typeof item.message === "string" ? item.message : item.message.value,
      ...(item.code === SEARCH_STATUS
        ? {
            source: i18n.t(
              "search",
              {},
              {
                comment:
                  "Shown small under a message saying how a proof search ended: what it's from.",
              },
            ),
          }
        : {}),
      ...(source ? { source } : {}),
      ...(tags.length ? { markClass: tags.join(" ") } : {}),
    };
  });
}

/** What the diagnostics touching a range say, each as text to compare. */
function saidAt(state: EditorState, from: number, to: number): string[] {
  const out: string[] = [];
  forEachDiagnostic(state, (d, start, end) => {
    if (start <= to && end >= from)
      out.push(JSON.stringify([start, end, d.severity, d.source, d.message]));
  });
  return out;
}

/**
 * Whether a problem's message, shown over a range, goes: not when the
 * file's problems come again, or more of them do, and it still holds.
 * CodeMirror would close it, and the mouse, already there, not open it
 * again. Null: as CodeMirror has it.
 */
export function hidesMessage(
  tr: Transaction,
  from: number,
  to: number,
): boolean | null {
  if (tr.docChanged || !tr.effects.some((e) => e.is(setDiagnosticsEffect)))
    return null;
  const now = new Set(saidAt(tr.state, from, to));
  const before = saidAt(tr.startState, from, to);
  return before.length && before.every((d) => now.has(d)) ? false : null;
}

/** Problems' messages, kept while they hold. */
export const steadyMessages = linter(null, { hideOn: hidesMessage });

/** A plugin's diagnostics for one file, and the text they refer to. */
interface PluginReport {
  items: lsp.Diagnostic[];
  doc: Text | null;
}

export class DiagnosticStore {
  private byUri = new Map<string, lsp.Diagnostic[]>();
  /** Per plugin (by name), per file. */
  private byPlugin = new Map<string, Map<string, PluginReport>>();
  private listeners = new Set<() => void>();

  /** The language server's diagnostics for a file. */
  get(uri: string): readonly lsp.Diagnostic[] {
    return this.byUri.get(uri) ?? [];
  }

  /** Whether the server has reported on a file. */
  has(uri: string): boolean {
    return this.byUri.has(uri);
  }

  set(uri: string, diagnostics: lsp.Diagnostic[]): void {
    this.byUri.set(uri, diagnostics);
    this.changed();
  }

  /** A plugin's diagnostics for a file, against the text it was sent. */
  setFromPlugin(
    source: string,
    uri: string,
    diagnostics: lsp.Diagnostic[],
    doc: Text | null,
  ): void {
    const files = this.byPlugin.get(source) ?? new Map();
    this.byPlugin.set(source, files);
    files.set(uri, { items: diagnostics, doc });
    this.changed();
  }

  /** Forget a plugin's diagnostics: it stopped. */
  clearPlugin(source: string): void {
    if (this.byPlugin.delete(source)) this.changed();
  }

  /** Every plugin's diagnostics for a file. */
  private fromPlugins(
    uri: string,
  ): Array<{ source: string; report: PluginReport }> {
    const out = [];
    for (const [source, files] of this.byPlugin) {
      const report = files.get(uri);
      if (report) out.push({ source, report });
    }
    return out;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  counts(uri: string): Counts {
    let counts = countDiagnostics(this.get(uri));
    for (const { report } of this.fromPlugins(uri))
      counts = addCounts(counts, countDiagnostics(report.items));
    return counts;
  }

  total(): Counts {
    let total = NO_COUNTS;
    for (const items of this.byUri.values())
      total = addCounts(total, countDiagnostics(items));
    for (const files of this.byPlugin.values())
      for (const report of files.values())
        total = addCounts(total, countDiagnostics(report.items));
    return total;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Draw a file's diagnostics in the editor showing it. */
  render(file: ProjectFile, view: EditorView): void {
    const plugin = LSPPlugin.get(view);
    const unsynced = plugin ? plugin.unsyncedChanges : null;
    const items = toEditorDiagnostics(this.get(file.uri), file.doc, unsynced);
    for (const { source, report } of this.fromPlugins(file.uri)) {
      // Plugins are sent the text when the server is, so theirs is usually
      // the server's, and maps the same way; else it is the text on
      // screen, or, rarely, older, and drawn as near as it goes.
      const doc = report.doc ?? view.state.doc;
      items.push(
        ...toEditorDiagnostics(
          report.items,
          doc,
          doc === file.doc ? unsynced : null,
          source,
        ),
      );
    }
    const length = view.state.doc.length;
    for (const item of items) {
      item.from = Math.min(item.from, length);
      item.to = Math.min(Math.max(item.to, item.from), length);
    }
    view.dispatch(setDiagnostics(view.state, items));
  }

  /**
   * Every problem position, for "next problem" across files; or, with
   * `goals`, every open goal.
   */
  problems(
    goals = false,
  ): Array<{ uri: string; diagnostic: lsp.Diagnostic }> {
    const out = [];
    const reports: Array<[string, readonly lsp.Diagnostic[]]> = [
      ...this.byUri,
    ];
    for (const files of this.byPlugin.values())
      for (const [uri, report] of files) reports.push([uri, report.items]);
    for (const [uri, items] of reports) {
      for (const diagnostic of items) {
        if (diagnostic.code === SEARCH_STATUS) continue;
        // Open goals are warnings, but counted and visited apart.
        const goal = isOpenGoal(diagnostic);
        if (goals ? !goal : goal || (diagnostic.severity ?? 1) > 2) continue;
        out.push({ uri, diagnostic });
      }
    }
    return out;
  }
}
