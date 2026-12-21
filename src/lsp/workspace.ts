// The project's files, as the language server sees them. A file is opened
// with the server when it is first shown, and stays open; the server reads
// the others when something imports them, from text it's given (see
// giveFiles). There is one editor; each file keeps its own EditorState (and
// so its own undo history), and showing a file swaps that state into the
// editor.

import {
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import {
  LSPPlugin,
  Workspace,
  type WorkspaceFile,
} from "@codemirror/lsp-client";
import {
  type Annotation,
  ChangeSet,
  type EditorState,
  type Text,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { isProofFile } from "../forge/spec";
import { i18n } from "../i18n";
import type { ServerFile } from "./transport";

export function languageIdFor(path: string): string {
  if (path.endsWith(".mm0")) return "mm0";
  return isProofFile(path) ? "aufbau" : "plaintext";
}

/** A file URI's path, as the server reads it: decoded. */
export function serverPath(uri: string): string {
  return decodeURIComponent(new URL(uri).pathname);
}

export class ProjectFile implements WorkspaceFile {
  /**
   * The document as the server has it: as last sent, opened or given.
   * Positions the server answers with are in this text.
   */
  doc: Text;
  /** Rises each time the server is sent the file, opened or given. */
  version = 0;
  /** Whether the server has been given the file's text (not opened). */
  given = false;
  /** The editor showing this file, if it is on screen. */
  view: EditorView | null = null;
  /** Edits made while off screen (by a rename, say) not yet sent. */
  pending: ChangeSet | null = null;
  /** Whether the server has been sent this file. */
  opened = false;
  /** The version last sent as a probe (see ViennaWorkspace.probe). */
  probeVersion = -1;
  /**
   * A theory or proof file, Aufbau's; else a file of a type a plugin
   * declares (plugin.json `languages`), which Aufbau's server never sees.
   */
  readonly proof: boolean;

  constructor(
    readonly uri: string,
    readonly path: string,
    readonly languageId: string,
    /** The file's state while it is off screen. */
    public state: EditorState,
  ) {
    this.doc = state.doc;
    this.proof = isProofFile(path);
  }

  getView(): EditorView | null {
    return this.view;
  }

  /** The current text, whether on screen or not. */
  currentDoc(): Text {
    return this.currentState().doc;
  }

  /** The current state, whether on screen or not. */
  currentState(): EditorState {
    return this.view ? this.view.state : this.state;
  }
}

export interface WorkspaceHost {
  /** Put a file on screen and return the editor showing it. */
  display(uri: string): Promise<EditorView | null>;
  /** A file's text changed while off screen. */
  changedOffscreen(file: ProjectFile): void;
}

/** Where each file's step of a linked edit sits in its undo history. */
export interface LinkedGroup {
  /** Per file: the undo depth at which undoing reaches this edit. */
  undo: Map<string, number>;
  /** After an undo: the redo depth at which redoing reaches it. */
  redo: Map<string, number>;
  /** The workspace's edit count when this group last changed anything. */
  at: number;
}

function asArray(
  value: Annotation<unknown> | readonly Annotation<unknown>[] | undefined,
): Annotation<unknown>[] {
  if (!value) return [];
  return Array.isArray(value) ? [...value] : [value as Annotation<unknown>];
}

export class ViennaWorkspace extends Workspace {
  files: ProjectFile[] = [];
  host: WorkspaceHost | null = null;
  /** Where files' text goes for the server to read (see giveFiles). */
  server: { setFiles(files: ServerFile[]): void } | null = null;
  private isConnected = false;
  /** Given text changed: send the open files again, so they're checked. */
  private recheck = false;
  /** Opened files, in the order they were opened (dependencies first). */
  private openOrder: ProjectFile[] = [];
  /** A file the server is being shown as other than it is (see probe). */
  private probing: {
    file: ProjectFile;
    /** Its text as it is, and the changes the server is shown on top. */
    real: Text;
    changes: ChangeSet;
    phase: "send" | "sent" | "restore";
  } | null = null;

  /** Whether a probe is under way: the server's text isn't the editor's. */
  get isProbing(): boolean {
    return this.probing !== null;
  }

  /**
   * Show the server an opened file with `changes` made to it (positioned
   * in its current text), which the editor never shows, while `ask` puts
   * questions about that text; then send the real text back. The server
   * checks the probe as it would any version, but its report on it isn't
   * drawn (`probeVersion`). Edits made meanwhile wait and go after.
   */
  async probe<T>(
    file: ProjectFile,
    changes: ChangeSet,
    ask: (doc: Text) => Promise<T>,
  ): Promise<T> {
    if (this.probing)
      throw new Error(i18n.t("A probe is already under way."));
    // Bring the server up to date, so `changes` apply to what it has.
    this.client.sync();
    const real = file.currentDoc();
    if (file.doc !== real || changes.length !== real.length)
      throw new Error(i18n.t("The file changed before the probe."));
    this.probing = { file, real, changes, phase: "send" };
    try {
      this.client.sync();
      return await ask(changes.apply(real));
    } finally {
      this.probing.phase = "restore";
      this.client.sync();
      this.probing = null;
      // Anything typed meanwhile.
      this.client.sync();
    }
  }

  add(file: ProjectFile): void {
    this.files.push(file);
    // A file of a plugin's type is open with the client from the start:
    // its text goes to the proxy, not to Aufbau (lsp/proxy.ts), and the
    // client keeps it in step for the plugins' answers.
    if (!file.proof) this.open(file);
  }

  /** Take a file out of the project (a new one, discarded). */
  remove(file: ProjectFile): void {
    this.files = this.files.filter((f) => f !== file);
    this.openOrder = this.openOrder.filter((f) => f !== file);
    if (file.opened && this.isConnected) this.client.didClose(file.uri);
    if (file.given)
      this.server?.setFiles([
        { path: serverPath(file.uri), text: null, version: 0 },
      ]);
    file.opened = false;
    file.given = false;
  }

  /**
   * Give the server the text of every file it hasn't opened that changed
   * since last given, as it would read them from a disk, each with a new
   * version. The server reads a given file again the next time it checks
   * something that uses it, but checks nothing because of it: so the open
   * files are sent again at the next sync, which has them checked.
   */
  giveFiles(): void {
    const files: ServerFile[] = [];
    for (const file of this.files) {
      if (file.opened || !file.proof) continue;
      const doc = file.currentDoc();
      if (file.given && file.doc === doc) continue;
      if (file.given) this.recheck = true;
      file.doc = doc;
      file.version++;
      file.given = true;
      files.push({
        path: serverPath(file.uri),
        text: doc.toString(),
        version: file.version,
      });
    }
    if (files.length) this.server?.setFiles(files);
  }

  /** Send a file to the server, with its current text. */
  open(file: ProjectFile): void {
    if (file.opened) return;
    file.opened = true;
    this.openOrder.push(file);
    file.doc = file.currentDoc();
    file.pending = null;
    if (file.view) LSPPlugin.get(file.view)?.clear();
    if (this.isConnected) this.client.didOpen(file);
  }

  /** How many of Aufbau's files it has open. */
  openCount(): number {
    return this.files.filter((file) => file.opened && file.proof).length;
  }

  byPath(path: string): ProjectFile | undefined {
    return this.files.find((file) => file.path === path);
  }

  override getFile(uri: string): ProjectFile | null {
    return this.files.find((file) => file.uri === uri) ?? null;
  }

  syncFiles() {
    this.giveFiles();
    const recheck = this.recheck;
    this.recheck = false;
    const updates = [];
    for (const file of this.files) {
      if (!file.opened) continue;
      const probing = this.probing;
      if (probing?.file === file) {
        // One update per file per sync: the client sends each with the
        // file's version as it stands once all are made.
        if (probing.phase === "send") {
          updates.push({ file, prevDoc: file.doc, changes: probing.changes });
          file.doc = probing.changes.apply(file.doc);
          file.version++;
          file.probeVersion = file.version;
          probing.phase = "sent";
        } else if (probing.phase === "restore") {
          updates.push({
            file,
            prevDoc: file.doc,
            changes: probing.changes.invert(probing.real),
          });
          file.doc = probing.real;
          file.version++;
        } else if (recheck) {
          this.recheck = true;
        }
        continue;
      }
      if (file.view) {
        const plugin = LSPPlugin.get(file.view);
        if (!plugin) continue;
        if (plugin.unsyncedChanges.empty) {
          if (recheck) {
            updates.push({
              file,
              prevDoc: file.doc,
              changes: ChangeSet.empty(file.doc.length),
            });
            file.version++;
          }
          continue;
        }
        updates.push({
          file,
          prevDoc: file.doc,
          changes: plugin.unsyncedChanges,
        });
        file.doc = file.view.state.doc;
        file.version++;
        plugin.clear();
      } else if (file.pending) {
        updates.push({ file, prevDoc: file.doc, changes: file.pending });
        file.doc = file.state.doc;
        file.version++;
        file.pending = null;
      } else if (recheck) {
        // Unchanged, but something it may use did: send it again.
        updates.push({
          file,
          prevDoc: file.doc,
          changes: ChangeSet.empty(file.doc.length),
        });
        file.version++;
      }
    }
    return updates;
  }

  // An editor attaching or detaching only changes where a file's text
  // lives; opening with the server is separate (see `open`).
  openFile(uri: string, _languageId: string, view: EditorView): void {
    const file = this.getFile(uri);
    if (file) file.view = view;
  }

  closeFile(uri: string, view: EditorView): void {
    const file = this.getFile(uri);
    // The host saves the outgoing state before swapping editors, since by
    // the time this runs the view may already hold another file's state.
    if (file && file.view === view) file.view = null;
  }

  override connected(): void {
    this.isConnected = true;
    for (const file of this.openOrder) this.client.didOpen(file);
  }

  override disconnected(): void {
    this.isConnected = false;
  }

  // Edits the server asks for (a rename across files, say) may land in files
  // that are off screen. Edits arriving together, in one turn of the event
  // loop, form a linked group: each is its own undo step in its file, and
  // undoing (or redoing) any of them does all of them (see undoLinked).
  override updateFile(uri: string, update: TransactionSpec): void {
    const file = this.getFile(uri);
    if (!file) return;
    const annotations = [
      isolateHistory.of("full"),
      ...asArray(update.annotations),
    ];
    const tr = file.currentState().update({ ...update, annotations });
    if (!tr.docChanged) return;
    this.apply(file, tr);
    this.joinGroup(file);
  }

  /**
   * Edits made anywhere, counted, so Ctrl-Z can tell whether a linked edit
   * is still the last thing that happened. The host counts editor edits
   * through noteEdit; off-screen edits are counted here.
   */
  private edits = 0;

  noteEdit(): void {
    this.edits++;
  }

  /** Apply a transaction to a file, on screen or off. */
  private apply(file: ProjectFile, tr: Transaction): void {
    if (file.view) {
      file.view.dispatch(tr);
      return;
    }
    if (tr.docChanged) this.edits++;
    if (file.opened && tr.docChanged) {
      file.pending = file.pending
        ? file.pending.compose(tr.changes)
        : tr.changes;
    }
    file.state = tr.state;
    if (!tr.docChanged) return;
    // A file the server reads rather than opens: give it the new text now,
    // so positions in the server's answers stay in step with `doc`.
    if (!file.opened && file.proof) this.giveFiles();
    this.host?.changedOffscreen(file);
  }

  // ------------------------------------------------- linked undo groups

  private groups: LinkedGroup[] = [];
  private forming: LinkedGroup | null = null;

  private joinGroup(file: ProjectFile): void {
    if (!this.forming) {
      const group: LinkedGroup = { undo: new Map(), redo: new Map(), at: 0 };
      this.forming = group;
      queueMicrotask(() => {
        this.forming = null;
        group.at = this.edits;
        // A group of one is an ordinary edit.
        if (group.undo.size > 1) {
          this.groups.push(group);
          if (this.groups.length > 50) this.groups.shift();
        }
      });
    }
    this.forming.undo.set(file.uri, undoDepth(file.currentState()));
  }

  /**
   * Undo (or redo) a linked edit: one whose step is next in this editor,
   * or, whatever file is on screen, the latest one if nothing has been
   * edited since. Every file of the group changes wherever no later edit
   * has buried its step. Returns false to leave it to ordinary undo.
   */
  undoLinked(view: EditorView, direction: "undo" | "redo"): boolean {
    const file = this.files.find((f) => f.view === view);
    if (!file) return false;
    const depth = direction === "undo" ? undoDepth : redoDepth;
    const here = depth(view.state);
    const latest = this.groups.at(-1);
    const group =
      [...this.groups]
        .reverse()
        .find((g) => g[direction].get(file.uri) === here) ??
      (latest?.at === this.edits && latest[direction].size
        ? latest
        : undefined);
    if (!group) return false;
    this.runGroup(group, direction);
    return true;
  }

  /**
   * Apply edits to several files as one linked group, kept even when it
   * touches only one file, so the caller can undo it with runGroup.
   */
  editTogether(
    edits: ReadonlyArray<[uri: string, update: TransactionSpec]>,
  ): LinkedGroup {
    const group: LinkedGroup = { undo: new Map(), redo: new Map(), at: 0 };
    for (const [uri, update] of edits) {
      const file = this.getFile(uri);
      if (!file) continue;
      const tr = file.currentState().update({
        ...update,
        annotations: [
          isolateHistory.of("full"),
          ...asArray(update.annotations),
        ],
      });
      if (!tr.docChanged) continue;
      this.apply(file, tr);
      group.undo.set(file.uri, undoDepth(file.currentState()));
    }
    group.at = this.edits;
    this.groups.push(group);
    return group;
  }

  /**
   * Undo or redo a group in each of its files where that step is still the
   * next one. Returns how many files changed.
   */
  runGroup(group: LinkedGroup, direction: "undo" | "redo"): number {
    const [depth, command, from, to] =
      direction === "undo"
        ? ([undoDepth, undo, "undo", "redo"] as const)
        : ([redoDepth, redo, "redo", "undo"] as const);
    const targets = [...group[from]].flatMap(([uri, expected]) => {
      const member = this.getFile(uri);
      return member && depth(member.currentState()) === expected
        ? [member]
        : [];
    });
    group[from].clear();
    group[to].clear();
    for (const member of targets) {
      command({
        state: member.currentState(),
        dispatch: (tr) => this.apply(member, tr),
      });
      const other = direction === "undo" ? redoDepth : undoDepth;
      group[to].set(member.uri, other(member.currentState()));
    }
    group.at = this.edits;
    return targets.length;
  }

  override async requestFile(uri: string): Promise<ProjectFile | null> {
    return this.getFile(uri);
  }

  override displayFile(uri: string): Promise<EditorView | null> {
    return this.host ? this.host.display(uri) : Promise.resolve(null);
  }
}
