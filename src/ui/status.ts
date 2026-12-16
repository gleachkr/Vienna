// The status line: the file on screen, what's under way, the problems, the
// edits, and a note on the last thing done. Redrawn often, as the checker
// runs; its buttons stay put between redraws (see reconcile).

import type { Counts } from "../lsp/diagnostics";
import { plural } from "../text";

/** Work under way: a fraction of a known total, or an unknown amount. */
export interface Progress {
  label: string;
  done?: number;
  total?: number;
  /** Show `done` as a percentage (of a total of 100). */
  percent?: boolean;
}

export interface StatusState {
  /** The file on screen, as the file list names it. */
  file: string | null;
  /** Loading the repository, before anything can be checked. */
  loading: Progress | null;
  server: "starting" | "ready" | "failed" | "stopped";
  /** The kernel, or a long check, or files being opened: the first shown. */
  work: Progress | null;
  /** Edits not yet checked. */
  checking: boolean;
  files: number;
  /** How many files are open with the server (and so checked). */
  open: number;
  totals: Counts;
  edited: number;
  /** Whether the edited count opens the commit form. */
  canCommit: boolean;
  /** Something wrong, said until it's put right. */
  warning: string | null;
  /**
   * In a folder, files changed outside Vienna: said with a button to
   * reload, and one to overwrite them where edits weren't saved for it.
   */
  outside: { text: string; overwrite: boolean } | null;
  /** The last thing done. */
  notice: string | null;
  commit: string | null;
}

export function renderStatus(status: HTMLElement, state: StatusState): void {
  const parts: HTMLElement[] = [];
  const add = (
    text: string,
    className = "",
    action?: string,
    title?: string,
  ) => {
    const el = document.createElement(action ? "button" : "span");
    el.textContent = text;
    if (title) el.title = title;
    if (className) el.className = className;
    if (action) el.dataset.action = action;
    parts.push(el);
  };
  // Progress, if any, fills a meter along the top of the status line.
  let progress: Progress | null = null;
  const show = (work: Progress) => {
    progress = work;
    const { label, done, total } = work;
    add(
      total === undefined
        ? label
        : work.percent
          ? `${label} ${done}%`
          : `${label} ${done} of ${total}`,
    );
  };
  const { totals, files, open } = state;
  if (state.file) add(state.file);
  if (state.loading) show(state.loading);
  else if (state.server === "starting")
    show({ label: "Starting the checker…" });
  else if (state.server === "failed")
    add("The checker couldn't start", "err");
  else if (state.server === "stopped")
    add("The checker stopped: reload to start it again", "err");
  else {
    if (state.work) show(state.work);
    else if (files) {
      add(
        open === files
          ? `${plural(files, "file")} checked`
          : `${open} of ${files} files checked`,
      );
      if (state.checking) add("Checking…");
    }
    if (totals.errors)
      add(plural(totals.errors, "error"), "err", "next-problem");
    if (totals.warnings)
      add(plural(totals.warnings, "warning"), "warn", "next-problem");
    if (totals.goals)
      add(plural(totals.goals, "open goal"), "goal", "next-goal");
    const quiet = !state.work && !state.checking;
    if (quiet && files && !totals.errors && !totals.warnings && !totals.goals)
      add("No problems");
  }
  // With somewhere to commit them, the count opens the commit form.
  if (state.edited)
    add(
      `${plural(state.edited, "file")} edited`,
      "",
      state.canCommit ? "commit" : undefined,
    );
  if (state.warning) add(state.warning, "status-warning err");
  if (state.outside) {
    add(state.outside.text, "status-warning err");
    const { overwrite } = state.outside;
    add(
      "Reload",
      "status-act",
      "reload",
      overwrite
        ? "Take the folder's version, dropping your edits that weren't saved"
        : "Take the folder's version",
    );
    if (overwrite)
      add(
        "Overwrite",
        "status-act",
        "overwrite",
        "Save your version over the folder's",
      );
  }
  if (state.notice) add(state.notice, "status-note");
  if (state.commit) add(state.commit.slice(0, 7), "hash");
  reconcile(status, parts);
  const shown = progress as Progress | null;
  const fraction =
    shown?.total === undefined
      ? null
      : shown.total
        ? (shown.done ?? 0) / shown.total
        : 1;
  status.classList.toggle("loading", shown !== null);
  status.classList.toggle("indeterminate", !!shown && fraction === null);
  // When loading ends the meter fills, then fades.
  status.style.setProperty("--progress", String(fraction ?? 1));
}

/**
 * Put `parts` in `parent`, keeping the elements already there that match
 * (same tag, class and action), only changing their text. The status line
 * is redrawn as the checker runs; replacing a button between a press and
 * its release would lose the click.
 */
function reconcile(parent: HTMLElement, parts: HTMLElement[]): void {
  const key = (el: Element) =>
    `${el.tagName}|${el.className}|${(el as HTMLElement).dataset.action ?? ""}`;
  const unused = [...parent.children] as HTMLElement[];
  const next = parts.map((part) => {
    const at = unused.findIndex((el) => key(el) === key(part));
    if (at < 0) return part;
    const [kept] = unused.splice(at, 1) as [HTMLElement];
    if (kept.textContent !== part.textContent)
      kept.textContent = part.textContent;
    if (kept.title !== part.title) kept.title = part.title;
    return kept;
  });
  const same =
    next.length === parent.children.length &&
    next.every((el, i) => parent.children[i] === el);
  if (!same) parent.replaceChildren(...next);
}
