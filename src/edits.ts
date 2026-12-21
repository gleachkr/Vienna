// The person's edits: what each file was opened at (its base), which files
// are edited or new, and keeping the edits, in this browser or, for a
// folder opened read-write, in the folder's own files.
//
// Every kept edit records the blob it started from. If the repository's
// version has moved on since (someone else committed it, or deleted it),
// the edit is still shown, but a commit is checked against the blob it
// started from, so the commit is refused (forge/commit.ts) rather than
// overwriting their work. The base the edit is shown against is the new
// version, so the change markers show how the two differ.
//
// Edits are kept per branch: the same file on two branches is two files.
//
// In a folder, each save first checks the file still holds what Vienna
// last read or wrote there. If something else has changed it (a `git pull`,
// another editor), the save is refused, so their change isn't overwritten
// unless the person chooses to (overwrite).

import type { Text } from "@codemirror/state";
import type { RepoSnapshot, TreeFile } from "./forge/readers";
import type { Source } from "./forge/source";
import { i18n } from "./i18n";
import { deleteEdit, type Edit, listEdits, putEdit } from "./store";
import { messageOf } from "./text";

export interface Base {
  sha: string;
  text: string;
}

/** An edit that no longer starts from the repository's version. */
export interface Conflict {
  path: string;
  /** Changed or deleted upstream, or made by someone else too. */
  kind: "changed" | "gone" | "made";
}

const SAVE_DELAY_MS = 500;

export class Edits {
  private key = "";
  private bases = new Map<string, Base>();
  private edited = new Set<string>();
  /** Files made here, not yet committed (or, in a folder, made this visit). */
  private created = new Set<string>();
  /**
   * Where a commit must find something other than the base: the blob an
   * edit started from, when the repository has moved on since; null for a
   * file made here that the repository now has too.
   */
  private stale = new Map<string, string | null>();
  /** Files whose lines end CRLF, written back that way. */
  private crlf = new Set<string>();
  /**
   * Kept edits to the listing's other files, held until a plugin declares
   * their type and they're added (`addOther`): not taken for files gone.
   */
  private deferred = new Map<string, Edit>();
  /** What was last written per path, for folders opened read-write. */
  private written = new Map<string, string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Saves under way, one after another per path. */
  private saving = new Map<string, Promise<void>>();
  /** Paths whose last save failed, until one succeeds. */
  readonly failing = new Set<string>();
  /** In a folder: paths not saved because something else changed them. */
  readonly outside = new Set<string>();
  /** Paths to save over whatever the folder has, once. */
  private forced = new Set<string>();

  constructor(
    private source: Source,
    /** A file's document now, if it's in the project. */
    private docOf: (path: string) => Text | null,
    /** Which files are edited changed. */
    private onChange: () => void,
    /** Something couldn't be kept: say so (null: all kept again). */
    private onError: (message: string | null) => void,
  ) {}

  /**
   * Take the listing and its files' texts, lay the kept edits over them,
   * and return every file's text now. Kept edits for files no longer
   * listed come back too, as new files, so nothing is hidden.
   */
  async load(
    snapshot: RepoSnapshot,
    texts: readonly string[],
  ): Promise<{
    files: Array<{ path: string; text: string }>;
    conflicts: Conflict[];
    /** Whether another tab has these edits open too. */
    elsewhere: boolean;
  }> {
    const source = this.source;
    this.key = source.editsKey?.(snapshot.ref) ?? source.key;
    const elsewhere = !(await claim(`vienna:edits:${this.key}`));
    const stored = await this.adopt(await listEdits(this.key));
    const byPath = new Map(stored.map((edit) => [edit.path, edit]));
    const files: Array<{ path: string; text: string }> = [];
    const conflicts: Conflict[] = [];
    snapshot.files.forEach((file, i) => {
      const edit = byPath.get(file.path);
      byPath.delete(file.path);
      const taken = this.take(file, texts[i] as string, edit);
      if (taken.conflict) conflicts.push(taken.conflict);
      files.push({ path: file.path, text: taken.text });
    });
    // Edits to other files wait to see whether they're added.
    this.deferred.clear();
    for (const file of snapshot.others ?? []) {
      const edit = byPath.get(file.path);
      if (!edit) continue;
      byPath.delete(file.path);
      this.deferred.set(file.path, edit);
    }
    // Files made here, and edits to files the repository no longer has,
    // within the folder that was opened.
    const folder = source.folder;
    for (const edit of byPath.values()) {
      if (folder && !edit.path.startsWith(`${folder}/`)) continue;
      this.bases.set(edit.path, { sha: "", text: "" });
      this.created.add(edit.path);
      this.edited.add(edit.path);
      if (edit.baseSha) {
        this.stale.set(edit.path, edit.baseSha);
        conflicts.push({ path: edit.path, kind: "gone" });
      }
      files.push({ path: edit.path, text: edit.text });
    }
    return { files, conflicts, elsewhere };
  }

  /**
   * One of the listing's other files, added once a plugin declares its
   * type: its text as last edited here, if it was, else as listed.
   */
  addOther(
    file: TreeFile,
    text: string,
  ): { text: string; conflict?: Conflict } {
    const edit = this.deferred.get(file.path);
    this.deferred.delete(file.path);
    return this.take(file, text, edit);
  }

  /** A listed file's base, and the text to show: an edit kept, or it. */
  private take(
    file: TreeFile,
    text: string,
    edit: Edit | undefined,
  ): { text: string; conflict?: Conflict } {
    const base = { sha: file.sha, text };
    this.bases.set(file.path, base);
    if (text.includes("\r\n")) this.crlf.add(file.path);
    if (!edit || edit.text === text) {
      if (edit) void this.forget(file.path);
      return { text };
    }
    this.edited.add(file.path);
    if (edit.baseSha === file.sha) return { text: edit.text };
    this.stale.set(file.path, edit.baseSha || null);
    return {
      text: edit.text,
      conflict: { path: file.path, kind: edit.baseSha ? "changed" : "made" },
    };
  }

  /**
   * Edits kept before they were kept per branch are taken by the default
   * branch, where they were most likely made. A file that has moved on
   * since is a conflict like any other, so a wrong guess can't overwrite
   * anything.
   */
  private async adopt(stored: Edit[]): Promise<Edit[]> {
    const legacy = this.source.legacyEditsKey;
    if (!legacy) return stored;
    const have = new Set(stored.map((edit) => edit.path));
    for (const edit of await listEdits(legacy)) {
      try {
        if (!have.has(edit.path)) {
          const moved = { ...edit, repo: this.key };
          await putEdit(moved);
          stored.push(moved);
        }
        await deleteEdit(legacy, edit.path);
      } catch {
        // Left where it was; it's read from there again next time.
      }
    }
    return stored;
  }

  get size(): number {
    return this.edited.size;
  }

  paths(): string[] {
    return [...this.edited].sort();
  }

  isEdited(path: string): boolean {
    return this.edited.has(path);
  }

  isCreated(path: string): boolean {
    return this.created.has(path);
  }

  base(path: string): Base | undefined {
    return this.bases.get(path);
  }

  /** The blob a commit expects to replace (null: nothing there). */
  commitBase(path: string): string | null {
    if (this.stale.has(path)) return this.stale.get(path) ?? null;
    if (this.created.has(path)) return null;
    return this.bases.get(path)?.sha ?? null;
  }

  /** A document's text as it's kept and committed: CRLF where it was. */
  textOf(path: string, doc: Text): string {
    const text = doc.toString();
    return this.crlf.has(path) ? text.replace(/\n/g, "\r\n") : text;
  }

  /** A file changed: keep it in a moment. */
  changed(path: string): void {
    clearTimeout(this.timers.get(path));
    this.timers.set(
      path,
      setTimeout(() => void this.save(path), SAVE_DELAY_MS),
    );
  }

  /** Keep every change not yet kept. */
  async flush(): Promise<void> {
    for (const path of [...this.timers.keys()]) {
      clearTimeout(this.timers.get(path));
      void this.save(path);
    }
    await Promise.all(this.saving.values());
  }

  /**
   * Leaving without the edits not saved for changes outside Vienna, as the
   * person chose: stop holding the page open for them.
   */
  abandon(): void {
    this.outside.clear();
  }

  /** Whether some edits aren't kept anywhere but this page. */
  get unsaved(): boolean {
    return this.failing.size > 0 || this.outside.size > 0;
  }

  /** Save the edits refused for changes outside Vienna over those changes. */
  async overwrite(): Promise<void> {
    for (const path of this.outside) {
      this.forced.add(path);
      void this.save(path);
    }
    await Promise.all(this.saving.values());
  }

  /**
   * In a folder, the files something else has changed (or deleted) since
   * Vienna last read or wrote them.
   */
  async changedOutside(): Promise<string[]> {
    const peek = this.source.peek;
    if (!peek) return [];
    const changed: string[] = [];
    for (const [path, base] of this.bases) {
      // A save under way checks for itself.
      if (this.timers.has(path) || this.saving.has(path)) continue;
      try {
        if ((await peek(path)) !== (this.written.get(path) ?? base.text))
          changed.push(path);
      } catch {
        // Unreadable for now: a save would say so.
      }
    }
    return changed.sort();
  }

  private mark(path: string, edited: boolean): void {
    if (edited === this.edited.has(path)) return;
    if (edited) this.edited.add(path);
    else this.edited.delete(path);
    this.onChange();
  }

  /** Save a file, after any save of it under way. */
  private save(path: string): Promise<void> {
    this.timers.delete(path);
    const run = (this.saving.get(path) ?? Promise.resolve()).then(() =>
      this.saveNow(path),
    );
    this.saving.set(path, run);
    void run.finally(() => {
      if (this.saving.get(path) === run) this.saving.delete(path);
    });
    return run;
  }

  private async saveNow(path: string): Promise<void> {
    const base = this.bases.get(path);
    const doc = this.docOf(path);
    if (!base || !doc) return;
    const text = this.textOf(path, doc);
    const { write, peek } = this.source;
    if (write) {
      // A folder opened read-write: the edit goes to the file itself, and
      // the base stays what the file held when opened.
      this.mark(path, text !== base.text);
      // What the file should hold, unless something else has changed it.
      const expected = this.written.get(path) ?? base.text;
      if (text === expected) {
        this.recovered(path);
        return;
      }
      const forced = this.forced.delete(path);
      try {
        const now = peek && !forced ? await peek(path) : expected;
        if (now === text) {
          // Already there (changed to this outside Vienna too).
        } else if (now !== expected) {
          if (!this.outside.has(path)) {
            this.outside.add(path);
            this.onChange();
          }
          return;
        } else {
          await write(path, text);
        }
        this.written.set(path, text);
        this.recovered(path);
      } catch (error) {
        this.failing.add(path);
        this.onError(
          i18n.t("Couldn't save {path}: {reason}", {
            path,
            reason: messageOf(error),
          }),
        );
      }
      return;
    }
    // A file made here is kept even while empty: it's all there is of it.
    const keep = text !== base.text || this.created.has(path);
    this.mark(path, keep);
    try {
      if (keep) {
        await putEdit({
          repo: this.key,
          path,
          text,
          baseSha: this.keptBase(path),
          updated: Date.now(),
        });
      } else {
        // Back to the repository's version: nothing left to conflict.
        this.stale.delete(path);
        await deleteEdit(this.key, path);
      }
      this.recovered(path);
    } catch (error) {
      this.failing.add(path);
      this.onError(
        i18n.t(
          "Couldn't keep your edits to {path} in this browser: {reason}",
          {
            path,
            reason: messageOf(error),
          },
        ),
      );
    }
  }

  /** A save worked: once none is failing, the warning goes. */
  private recovered(path: string): void {
    if (this.outside.delete(path)) this.onChange();
    if (this.failing.delete(path) && !this.failing.size) this.onError(null);
  }

  /** The blob a kept edit records as its start ("" for one made here). */
  private keptBase(path: string): string {
    if (this.stale.has(path)) return this.stale.get(path) ?? "";
    if (this.created.has(path)) return "";
    return this.bases.get(path)?.sha ?? "";
  }

  /** Drop a kept edit, quietly. */
  private async forget(path: string): Promise<void> {
    try {
      await deleteEdit(this.key, path);
    } catch {
      // It's laid over the same text next time: harmless.
    }
  }

  /**
   * A new, empty file. In a folder it's made there (refused if the folder
   * already has one by that name); otherwise it's kept as an edit.
   */
  async create(path: string): Promise<void> {
    const source = this.source;
    if (source.create) {
      await source.create(path);
      this.written.set(path, "");
    }
    this.bases.set(path, { sha: "", text: "" });
    this.created.add(path);
    if (!source.create) {
      this.edited.add(path);
      await putEdit({
        repo: this.key,
        path,
        text: "",
        baseSha: "",
        updated: Date.now(),
      });
    }
  }

  /**
   * Take a new file out: its kept edit, and in a folder, the file, unless
   * something else has written to it since.
   */
  async remove(path: string): Promise<void> {
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    await this.saving.get(path);
    const expected = this.written.get(path) ?? "";
    this.created.delete(path);
    this.edited.delete(path);
    this.bases.delete(path);
    this.stale.delete(path);
    this.written.delete(path);
    this.recovered(path);
    await this.forget(path);
    const { remove, peek } = this.source;
    if (remove) {
      try {
        const now = peek ? await peek(path) : expected;
        if (now === expected) await remove(path);
      } catch {
        // Left in the folder.
      }
    }
  }

  /**
   * Files committed, with their texts and new blobs: those are the bases
   * now. A file typed in since keeps its newer text as an edit.
   */
  async committed(files: Array<{ path: string; text: string; sha: string }>) {
    for (const { path, text, sha } of files) {
      this.bases.set(path, { sha, text });
      this.created.delete(path);
      this.stale.delete(path);
      await this.save(path);
    }
  }
}

/**
 * Hold a lock for as long as the page is open; false if another tab holds
 * it. Without Web Locks, assume this is the only tab.
 */
function claim(name: string): Promise<boolean> {
  const locks = navigator.locks;
  if (!locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        // Held until the page goes.
        return lock ? new Promise<void>(() => {}) : undefined;
      })
      .catch(() => resolve(true));
  });
}
