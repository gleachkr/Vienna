// Diagnostics for every file, on screen or not. The server publishes them
// per file; the file list and status line count them, and the editor draws
// the ones for the file it shows.

import { type Diagnostic, setDiagnostics } from "@codemirror/lint";
import { LSPPlugin } from "@codemirror/lsp-client";
import type { ChangeSet, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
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

/**
 * Convert server diagnostics, which refer to the text last sent to the
 * server, into CodeMirror diagnostics for the current text.
 */
export function toEditorDiagnostics(
  items: readonly lsp.Diagnostic[],
  syncedDoc: Text,
  unsynced: ChangeSet | null,
): Diagnostic[] {
  const map = (pos: number, assoc: number) =>
    unsynced ? unsynced.mapPos(pos, assoc) : pos;
  return items.map((item) => {
    const from = map(offsetOf(syncedDoc, item.range.start), 1);
    const to = Math.max(from, map(offsetOf(syncedDoc, item.range.end), -1));
    return {
      from,
      to,
      severity: SEVERITY[item.severity ?? 1] ?? "error",
      message:
        typeof item.message === "string" ? item.message : item.message.value,
      ...(item.code === SEARCH_STATUS ? { source: "search" } : {}),
    };
  });
}

export class DiagnosticStore {
  private byUri = new Map<string, lsp.Diagnostic[]>();
  private listeners = new Set<() => void>();

  get(uri: string): readonly lsp.Diagnostic[] {
    return this.byUri.get(uri) ?? [];
  }

  set(uri: string, diagnostics: lsp.Diagnostic[]): void {
    this.byUri.set(uri, diagnostics);
    for (const listener of this.listeners) listener();
  }

  counts(uri: string): Counts {
    return countDiagnostics(this.get(uri));
  }

  total(): Counts {
    let total = NO_COUNTS;
    for (const items of this.byUri.values())
      total = addCounts(total, countDiagnostics(items));
    return total;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Draw a file's diagnostics in the editor showing it. */
  render(file: ProjectFile, view: EditorView): void {
    const plugin = LSPPlugin.get(view);
    const items = toEditorDiagnostics(
      this.get(file.uri),
      file.doc,
      plugin ? plugin.unsyncedChanges : null,
    );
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
    for (const [uri, items] of this.byUri) {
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
