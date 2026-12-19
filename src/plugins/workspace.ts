// A plugin's view of the project: the files its globs select, mirrored
// from Vienna's own (ProjectFile), whose text it reads as it is now. No
// editor is attached to a plugin's client (see notes/PLUGINS.md, "The host
// API"): Vienna sends it each file, and its changes, when it syncs.

import {
  type LSPClient,
  Workspace,
  type WorkspaceFile,
} from "@codemirror/lsp-client";
import { ChangeSet, type Text } from "@codemirror/state";
import type { ProjectFile } from "../lsp/workspace";

/** What a sync reports for one file (the library doesn't export it). */
type FileUpdate = ReturnType<Workspace["syncFiles"]>[number];

/** A file as the plugin was last sent it. */
export class MirroredFile implements WorkspaceFile {
  version = 0;
  constructor(
    readonly uri: string,
    readonly languageId: string,
    public doc: Text,
  ) {}
  getView() {
    return null;
  }
}

export class PluginWorkspace extends Workspace {
  files: MirroredFile[] = [];

  constructor(
    client: LSPClient,
    /** The project's files now. */
    private project: () => readonly ProjectFile[],
    /** Whether the plugin wants to see this file. */
    private wants: (path: string) => boolean,
  ) {
    super(client);
  }

  /** The text the plugin was last sent for `uri`, if it has the file. */
  sentDoc(uri: string): Text | null {
    return this.files.find((f) => f.uri === uri)?.doc ?? null;
  }

  syncFiles(): readonly FileUpdate[] {
    const updates: FileUpdate[] = [];
    const wanted = new Map(
      this.project()
        .filter((f) => this.wants(f.path))
        .map((f) => [f.uri, f]),
    );
    for (const file of [...this.files]) {
      const source = wanted.get(file.uri);
      if (!source) {
        this.files = this.files.filter((f) => f !== file);
        this.client.didClose(file.uri);
        continue;
      }
      wanted.delete(file.uri);
      const now = source.currentDoc();
      if (now === file.doc || now.eq(file.doc)) {
        file.doc = now;
        continue;
      }
      const prevDoc = file.doc;
      updates.push({
        file,
        prevDoc,
        changes: ChangeSet.of(
          { from: 0, to: prevDoc.length, insert: now },
          prevDoc.length,
        ),
      });
      file.doc = now;
      file.version++;
    }
    for (const source of wanted.values()) {
      const file = new MirroredFile(
        source.uri,
        source.languageId,
        source.currentDoc(),
      );
      this.files.push(file);
      this.client.didOpen(file);
    }
    return updates;
  }

  override connected(): void {
    // Opened by the first sync, which the host runs once connected.
    this.files = [];
  }

  openFile(): void {}
  closeFile(): void {}
}
