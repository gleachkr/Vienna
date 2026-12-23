// The status line: the file on screen, what's under way, the problems, the
// edits, and a note on the last thing done. Redrawn often, as the checker
// runs; its buttons stay put between redraws (see reconcile).

import { i18n } from "../i18n";
import type { Counts } from "../lsp/diagnostics";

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
  /** The kernel, a plugin's command, a long check, or files being opened: the first shown. */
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
  /**
   * A plugin that stopped, or said it's broken: said, with a button to
   * restart it and one to set the news aside.
   */
  failure: string | null;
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
          ? i18n.t("{label} {done}%", { label, done })
          : i18n.t("{label} {done} of {total}", { label, done, total }),
    );
  };
  const { totals, files, open } = state;
  // Settled: every file shown checked, nothing under way. For tests, which
  // can't go by its words: they're the person's language.
  status.dataset.settled = String(
    !state.loading &&
      state.server !== "starting" &&
      state.server !== "failed" &&
      state.server !== "stopped" &&
      !state.work &&
      !!files &&
      !state.checking,
  );
  if (state.file) add(state.file);
  if (state.loading) show(state.loading);
  else if (state.server === "starting")
    show({ label: i18n.t("Starting the checker…") });
  else if (state.server === "failed")
    add(i18n.t("The checker couldn't start"), "err");
  else if (state.server === "stopped")
    add(i18n.t("The checker stopped: reload to start it again"), "err");
  else {
    if (state.work) show(state.work);
    else if (files) {
      add(
        open === files
          ? i18n.t(
              "{count, plural, one {# file checked} other {# files checked}}",
              { count: files },
            )
          : i18n.t(
              "{open} of {count, plural, one {# file} other {# files}} checked",
              {
                open,
                count: files,
              },
            ),
      );
      if (state.checking) add(i18n.t("Checking…"));
    }
    if (totals.errors)
      add(
        i18n.t("{count, plural, one {# error} other {# errors}}", {
          count: totals.errors,
        }),
        "err",
        "next-problem",
      );
    if (totals.warnings)
      add(
        i18n.t("{count, plural, one {# warning} other {# warnings}}", {
          count: totals.warnings,
        }),
        "warn",
        "next-problem",
      );
    if (totals.goals)
      add(
        i18n.t("{count, plural, one {# open goal} other {# open goals}}", {
          count: totals.goals,
        }),
        "goal",
        "next-goal",
      );
    const quiet = !state.work && !state.checking;
    if (quiet && files && !totals.errors && !totals.warnings && !totals.goals)
      add(i18n.t("No problems"));
  }
  // With somewhere to commit them, the count opens the commit form.
  if (state.edited)
    add(
      i18n.t("{count, plural, one {# file edited} other {# files edited}}", {
        count: state.edited,
      }),
      "",
      state.canCommit ? "commit" : undefined,
    );
  if (state.warning) add(state.warning, "status-warning err");
  if (state.outside) {
    add(state.outside.text, "status-warning err");
    const { overwrite } = state.outside;
    add(
      i18n.t(
        "Reload",
        {},
        {
          comment: "Button: reads files changed outside Vienna again.",
        },
      ),
      "status-act",
      "reload",
      overwrite
        ? i18n.t(
            "Take the folder's version, dropping your edits that weren't saved",
          )
        : i18n.t("Take the folder's version"),
    );
    if (overwrite)
      add(
        i18n.t(
          "Overwrite",
          {},
          {
            comment:
              "Button: saves your version over files changed outside Vienna.",
          },
        ),
        "status-act",
        "overwrite",
        i18n.t("Save your version over the folder's"),
      );
  }
  if (state.failure) {
    add(state.failure, "status-warning err");
    add(
      i18n.t(
        "Restart",
        {},
        { comment: "Button: runs a plugin that stopped or broke afresh." },
      ),
      "status-act",
      "restart-plugin",
      i18n.t("Run the plugin again, from the start"),
    );
    add(
      i18n.t(
        "Dismiss",
        {},
        { comment: "Button: sets aside the news that a plugin broke." },
      ),
      "status-act",
      "dismiss-plugin",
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
  // Only what's gone taken out, and what's new (or out of place) put in:
  // an element moved, even back where it was, loses its focus, and a
  // click pressed on it before is lost.
  for (const el of unused) el.remove();
  next.forEach((el, i) => {
    if (parent.children[i] !== el)
      parent.insertBefore(el, parent.children[i] ?? null);
  });
}
