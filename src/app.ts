// The workbench: one repository, its proof files, one editor, the language
// server, and the palette. Everything else in Vienna starts here as a
// command before it earns room on screen.

import {
  formatDocument,
  jumpToDefinition,
  jumpToImplementation,
  LSPClient,
  LSPPlugin,
  renameSymbol,
} from "@codemirror/lsp-client";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type * as lsp from "vscode-languageserver-protocol";
import { setChangeBase } from "./editor/changes";
import { closeInReach } from "./editor/close-goals";
import { showSuggestions } from "./editor/code-actions";
import { refreshTokens } from "./editor/semantic-tokens";
import { fileExtensions } from "./editor/setup";
import { type Conflict, Edits } from "./edits";
import { beginSignIn, forgeName } from "./forge/auth";
import { type Change, refusalOf } from "./forge/commit";
import { blobSha, folderText, pickFolder } from "./forge/folder";
import { encodePath } from "./forge/http";
import type { RepoSnapshot, TreeFile } from "./forge/readers";
import { installUrl, type Source } from "./forge/source";
import { isProofFile } from "./forge/spec";
import { describe, Kernel, kernelTarget } from "./kernel/kernel";
import { DiagnosticStore, offsetOf } from "./lsp/diagnostics";
import { tokensLegendOf } from "./lsp/merge";
import { LanguageProxy } from "./lsp/proxy";
import { sanitizeHTML } from "./lsp/sanitize";
import { decodeTokens, type Tokens } from "./lsp/semantic-tokens";
import { startLanguageServer, type WorkerTransport } from "./lsp/transport";
import { languageIdFor, ProjectFile, ViennaWorkspace } from "./lsp/workspace";
import { type Notation, projectNotations } from "./notation";
import { OutlineSource, type OutlineSymbol, symbolAtLine } from "./outline";
import { type PanelOffer, PluginHost, type ViewOffer } from "./plugins/host";
import type { LanguageSpec } from "./plugins/manifest";
import { go, hashFor } from "./route";
import {
  getBlob,
  onStorageTrouble,
  putBlob,
  rememberRepo,
  requestPersistence,
} from "./store";
import { indexProject, type ProjectSymbol } from "./symbols";
import { fileName, messageOf, plural } from "./text";
import { CommitDialog } from "./ui/commit-dialog";
import { credentialsForm } from "./ui/credentials";
import { groupByDir, renderFileList } from "./ui/files";
import { rank } from "./ui/match";
import { Palette, type PaletteEntry } from "./ui/palette";
import { PluginDialog } from "./ui/plugin-dialog";
import type { PluginSettings } from "./ui/settings-dialog";
import { type Progress, renderStatus } from "./ui/status";
import { UNICODE_SYMBOLS } from "./unicode";

export interface AppDom {
  repo: HTMLElement;
  ref: HTMLElement;
  search: HTMLButtonElement;
  files: HTMLElement;
  editor: HTMLElement;
  notice: HTMLElement;
  status: HTMLElement;
  palette: HTMLElement;
  workbench: HTMLElement;
  filesToggle: HTMLButtonElement;
  outline: HTMLElement;
  outlineToggle: HTMLButtonElement;
  outlineList: HTMLElement;
  /** Where a plugin's panel goes: a header, and a body for its frame. */
  panel: HTMLElement;
  /** Where a plugin's view goes, in place of the editor: the same. */
  view: HTMLElement;
  openSettings: () => void;
}

const FILES_KEY = "vienna:files-hidden";
/** The most text, in characters, checked all at once for a plugin. */
const CHECK_EVERYTHING_LIMIT = 4_000_000;
const OUTLINE_KEY = "vienna:outline-hidden";
/** Whether a plugin's view goes beside the editor rather than in its place. */
const SPLIT_KEY = "vienna:view-split";
/** Where there's room for a view and the editor side by side. */
const SPLIT_FITS = window.matchMedia("(min-width: 900px)");
/** Set by "Reload from …" so the next load skips saved listings. */
export const FRESH_KEY = "vienna:fresh";
/** Below this width the file list sits above the editor, not beside it. */
const NARROW = "(max-width: 700px)";

const DOWNLOAD_CONCURRENCY = 8;
/** The largest file Vienna hands a plugin (`vienna/readFile`). */
const READ_LIMIT = 25 * 1024 * 1024;

export class App {
  private source: Source | null = null;
  /** The person's edits, and what each file was opened at. */
  private edits: Edits | null = null;
  private snapshot: RepoSnapshot | null = null;
  /** Extensions the repository's plugins declare (`languages`), dot and all. */
  private declared = new Set<string>();
  /** A file asked for on opening, of a type not yet declared. */
  private pendingPath: string | null = null;
  private transport: WorkerTransport | null = null;
  private client: LSPClient | null = null;
  private workspace: ViennaWorkspace | null = null;
  private view: EditorView | null = null;
  /** Said that this project is too large to check everything at once. */
  private saidTooLarge = false;
  private current: ProjectFile | null = null;
  private diagnostics = new DiagnosticStore();
  /** The repository's plugins, if its vienna.toml names any. */
  private plugins: PluginHost | null = null;
  /** The editor's one server: Aufbau's and the plugins' (proxy.ts). */
  private proxy: LanguageProxy | null = null;
  private pluginDialog: PluginDialog | null = null;
  private caretTimer = 0;
  /** A view beside the editor, if the window is wide enough (`split`). */
  private viewSplit = false;
  private collapsed = new Set<string>();
  private symbols: ProjectSymbol[] | null = null;
  private notationCache: Notation[] | null = null;
  private palette: Palette;
  private repaintQueued = false;
  private serverState: "starting" | "ready" | "failed" | "stopped" =
    "starting";
  /** True from an edit until the server has checked it. */
  private checking = true;
  private checkGeneration = 0;
  private syncTimer = 0;
  /** Loading that comes before checking, shown in the status line. */
  private loading: Progress | null = null;
  /** A long check's progress, as the server reports it ($/progress). */
  private checkProgress: Progress | null = null;
  /** The kernel check, started on first use. */
  private kernel: Kernel | null = null;
  /** A kernel check under way, shown in the status line. */
  private kernelWork: Progress | null = null;
  /**
   * Files sent to the server whose first diagnostics haven't come back:
   * the server reports on each file once it has checked it, so these count
   * down how far along a round of opening is.
   */
  private awaiting = new Set<string>();
  private awaitingTotal = 0;

  constructor(private dom: AppDom) {
    // Phones start with the editor; wider screens with the last choice.
    let hidden = false;
    if (matchMedia(NARROW).matches) hidden = true;
    else {
      try {
        hidden = localStorage.getItem(FILES_KEY) === "true";
      } catch {
        // Fall back to showing the list.
      }
    }
    this.setFilesVisible(!hidden, false);
    dom.filesToggle.addEventListener("click", () => this.toggleFiles());
    let outlineHidden = false;
    try {
      outlineHidden = localStorage.getItem(OUTLINE_KEY) === "true";
    } catch {
      // Show it.
    }
    this.setOutlineHidden(outlineHidden, false);
    dom.outlineToggle.addEventListener("click", () =>
      this.setOutlineHidden(!this.outlineHidden),
    );
    dom.panel
      .querySelector("[data-action=close-panel]")
      ?.addEventListener("click", () => this.plugins?.closePanel());
    dom.view
      .querySelector("[data-action=leave-view]")
      ?.addEventListener("click", () => this.setViewShown(false));
    dom.view
      .querySelector("[data-action=split-view]")
      ?.addEventListener("click", () => this.setViewSplit(!this.viewSplit));
    try {
      this.viewSplit = localStorage.getItem(SPLIT_KEY) === "true";
    } catch {
      // Full width, then.
    }
    this.setViewSplit(this.viewSplit, false);
    SPLIT_FITS.addEventListener("change", () => this.layoutChanged());
    dom.view.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented)
        this.setViewShown(false);
    });
    this.palette = new Palette(dom.palette, (query) =>
      this.paletteEntries(query),
    );
    dom.search.addEventListener("click", () => this.palette.open());
    dom.files.addEventListener("click", (event) =>
      this.onFileListClick(event),
    );
    dom.status.addEventListener("click", (event) => {
      const target = event.target as Element;
      if (target.closest("[data-action=next-problem]")) this.nextProblem();
      if (target.closest("[data-action=next-goal]")) this.nextProblem(true);
      if (target.closest("[data-action=commit]")) void this.openCommit();
      if (target.closest("[data-action=reload]")) this.reload(true);
      if (target.closest("[data-action=overwrite]")) void this.overwrite();
    });
    document.addEventListener(
      "keydown",
      (event) => this.onGlobalKey(event),
      true,
    );
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flushSaves();
    });
    // Coming back from elsewhere (a terminal, another editor): has the
    // folder changed meanwhile?
    addEventListener("focus", () => void this.lookOutside());
    // An edit that couldn't be kept is still only here.
    addEventListener("beforeunload", (event) => {
      if (this.edits?.unsaved) event.preventDefault();
    });
    onStorageTrouble((message) => this.setWarning(message));
    this.diagnostics.onChange(() => this.queueRepaint());
  }

  /** The language server's name for the project's root. */
  private get rootUri(): string {
    return `file:///${encodePath((this.source?.key ?? "").replace(/:/g, "-"))}/`;
  }

  uriFor(path: string): string {
    return `${this.rootUri}${encodePath(path)}`;
  }

  // ---------------------------------------------------------------- loading

  /**
   * Open a source. `initialPath` gives the file to show first, from the
   * folder opened, which is only known once the source has loaded.
   */
  async open(
    source: Source,
    initialPath?: (folder: string | undefined) => string | undefined,
    options: { fresh?: boolean } = {},
  ): Promise<void> {
    this.source = source;
    this.dom.repo.textContent = source.title;
    this.dom.ref.textContent = "";
    this.setLoading({ label: "Fetching the file list…" });
    this.serverStart();

    const { snapshot, savedBecause } = await source.load(options);
    this.snapshot = snapshot;
    const note = document.createElement("span");
    note.className = "wide-only";
    // A repository that takes commits needs no note.
    note.textContent = source.write
      ? " · saved to the folder"
      : source.commits
        ? ""
        : " · read-only";
    this.dom.ref.replaceChildren(snapshot.ref, note);
    if (savedBecause) {
      const saved = document.createElement("span");
      saved.className = "saved-copy";
      saved.textContent = " · saved copy";
      const when = new Date(snapshot.fetchedAt).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      });
      saved.title = `${savedBecause} Showing the file list saved ${when}.`;
      this.dom.ref.append(saved);
    }
    if (snapshot.truncated) {
      const partial = document.createElement("span");
      partial.className = "listing-note";
      partial.textContent = " · partial listing";
      partial.title = `This repository is too large for ${source.origin} to list in full, so some files are missing here. Opening a folder within it (owner/name/folder) may list all of that folder.`;
      this.dom.ref.append(partial);
    }
    rememberRepo(source.text, source.recentLabel);
    let loaded = 0;
    const total = snapshot.files.length;
    this.setLoading({ label: "Downloading files…", done: 0, total });
    const texts = await mapPool(
      snapshot.files,
      DOWNLOAD_CONCURRENCY,
      async (file) => {
        let text = source.cacheable ? await getBlob(file.sha) : undefined;
        if (text === undefined) {
          text = await source.read(snapshot, file);
          if (source.cacheable) void putBlob(file.sha, text);
        }
        loaded++;
        this.setLoading({ label: "Downloading files…", done: loaded, total });
        return text;
      },
    );

    const edits = new Edits(
      source,
      (path) => this.workspace?.byPath(path)?.currentDoc() ?? null,
      () => this.queueRepaint(),
      (message) => this.setWarning(message),
    );
    this.edits = edits;
    const { files, conflicts, elsewhere } = await edits.load(snapshot, texts);
    void requestPersistence();

    const workspace = this.createClient();
    for (const { path, text } of files)
      workspace.add(this.makeFile(path, text));

    this.workspace?.giveFiles();
    this.loading = null;
    this.repaint();
    if (!workspace.files.length) {
      this.showEmpty("Nothing here yet");
      this.renderOutline();
    }
    const initial = initialPath?.(source.folder);
    this.declared = new Set();
    this.pendingPath =
      initial && !workspace.byPath(initial) && !isProofFile(initial)
        ? initial
        : null;
    const first =
      (initial && workspace.byPath(initial)?.path) ??
      workspace.files.find((f) => f.path.endsWith(".auf"))?.path ??
      workspace.files[0]?.path;
    if (first) await this.display(first);
    if (conflicts.length) this.say(conflictNotice(conflicts, source.origin));
    if (elsewhere)
      this.setWarning(
        "This is open in another tab too: edits in one can overwrite the other's.",
      );
    this.connect();
    void this.startPlugins(source, snapshot);
  }

  /** Start the plugins the repository's vienna.toml names, if any. */
  private async startPlugins(
    source: Source,
    snapshot: RepoSnapshot,
  ): Promise<void> {
    const manifest = snapshot.manifest;
    if (!manifest) return;
    let text: string;
    try {
      text =
        (source.cacheable ? await getBlob(manifest.sha) : undefined) ??
        (await source.read(snapshot, manifest));
      if (source.cacheable) void putBlob(manifest.sha, text);
    } catch (error) {
      this.say(`Couldn't read vienna.toml: ${messageOf(error)}`);
      return;
    }
    const host = new PluginHost(source.key, {
      project: () => this.workspace?.files ?? [],
      rootUri: this.rootUri,
      onDiagnostics: (name, uri, diagnostics, doc) => {
        this.diagnostics.setFromPlugin(name, uri, diagnostics, doc);
        this.renderDiagnosticsFor(uri);
      },
      onStopped: (name) => {
        this.diagnostics.clearPlugin(name);
        if (this.current) this.renderDiagnosticsFor(this.current.uri);
      },
      ask: (plugins) => this.pluginDialogFor().ask(plugins),
      say: (message) => this.say(message),
      readFile: (path) => this.readFile(path),
      listFiles: () => this.listFiles(),
      saveFile: (name, bytes, type) => saveDownload(name, bytes, type),
      onTokensChanged: () =>
        this.view?.dispatch({ effects: refreshTokens.of(null) }),
      caret: () => this.caretPosition(),
      showDocument: (uri, range, takeFocus) =>
        this.showDocument(uri, range, takeFocus),
      onPanelClosed: () => this.setPanelVisible(false),
      onViewClosed: () => this.setViewShown(false),
      leaveView: () => this.setViewShown(false),
      viewLayout: () => ({ split: this.split }),
      onLanguages: (languages) => void this.addDeclaredFiles(languages),
      checkEverything: () => this.checkEverything(),
      applyEdits: (edits) => this.applyPluginEdits(edits),
      onCapabilitiesChanged: () => this.capabilitiesChanged(),
    });
    this.plugins = host;
    this.saidTooLarge = false;
    // What Aufbau has said already, for plugins that ask for it.
    for (const file of this.workspace?.files ?? [])
      if (this.diagnostics.has(file.uri))
        host.aufbauDiagnostics(
          file.uri,
          [...this.diagnostics.get(file.uri)],
          file.doc,
        );
    await host.start(text);
  }

  private pluginDialogFor(): PluginDialog {
    this.pluginDialog ??= new PluginDialog();
    return this.pluginDialog;
  }

  /** Review the repository's plugins: run them, or stop them. */
  private async reviewPlugins(): Promise<void> {
    const host = this.plugins;
    if (!host?.plugins.length) return;
    const plugins = [...host.plugins];
    const allowed = await this.pluginDialogFor().ask(plugins, (p) =>
      host.isRunning(p),
    );
    await host.decide(plugins, allowed);
  }

  /** A plugin's edits, applied together: one step for Undo. */
  private applyPluginEdits(edits: Map<string, lsp.TextEdit[]>): void {
    const workspace = this.workspace;
    if (!workspace) return;
    const updates: Array<[string, TransactionSpec]> = [];
    for (const [uri, list] of edits) {
      const doc = workspace.getFile(uri)?.currentDoc();
      if (!doc) continue;
      updates.push([
        uri,
        {
          changes: list.map((e) => ({
            from: offsetOf(doc, e.range.start),
            to: offsetOf(doc, e.range.end),
            insert: e.newText,
          })),
          userEvent: "input.plugin",
        },
      ]);
    }
    workspace.editTogether(updates);
    this.scheduleCheck();
  }

  /**
   * What the plugins offer changed (one started, stopped, or registered a
   * feature): the editor's client is told what the servers offer together
   * now, and what depends on it is asked again.
   */
  private capabilitiesChanged(): void {
    if (this.client?.serverCapabilities && this.proxy)
      this.client.serverCapabilities = this.proxy.capabilities();
    this.view?.dispatch({ effects: refreshTokens.of(null) });
    this.renderOutline();
  }

  /** A file's semantic tokens, from the server (a plugin, by the proxy). */
  private async tokensFor(uri: string): Promise<Tokens | null> {
    const client = this.client;
    const legend = tokensLegendOf(client?.serverCapabilities);
    if (!client?.connected || !legend) return null;
    // Synced first: a plugin is asked only with the text the client sent.
    client.sync();
    if (!this.proxy?.offers(uri, "semanticTokensProvider")) return null;
    const doc = this.workspace?.getFile(uri)?.doc;
    if (!doc) return null;
    const result = await client.request<
      lsp.SemanticTokensParams,
      lsp.SemanticTokens | null
    >("textDocument/semanticTokens/full", { textDocument: { uri } });
    if (!result || !Array.isArray(result.data)) return null;
    return { doc, spans: decodeTokens(doc, result.data, legend) };
  }

  /** The open repository's plugins' settings, for the settings dialog. */
  pluginSettings(): PluginSettings[] {
    const host = this.plugins;
    if (!host) return [];
    return host.configurable().map(({ plugin, specs, values, caches }) => ({
      title: plugin.descriptor.title,
      specs,
      values,
      set: (key, value) => host.setSetting(plugin, key, value),
      ...(caches
        ? {
            cache: {
              size: () => host.cacheSize(plugin),
              clear: () => host.clearCache(plugin),
            },
          }
        : {}),
    }));
  }

  /** Show a plugin's panel on the right, in place of any other. */
  private async showPanel(offer: PanelOffer): Promise<void> {
    const host = this.plugins;
    if (!host) return;
    const title = this.dom.panel.querySelector(".panel-title");
    const body = this.dom.panel.querySelector(".plugin-panel-body");
    if (!title || !(body instanceof HTMLElement)) return;
    title.textContent = offer.spec.title;
    this.setPanelVisible(true);
    await host.openPanel(offer.plugin, offer.spec, body);
  }

  private setPanelVisible(visible: boolean): void {
    this.dom.panel.hidden = !visible;
    this.dom.workbench.classList.toggle("panel-open", visible);
  }

  /**
   * Show a plugin's view in place of the editor. It stays open when the
   * editor comes back, to be shown again as it was.
   */
  private async showView(offer: ViewOffer): Promise<void> {
    const host = this.plugins;
    if (!host) return;
    const title = this.dom.view.querySelector(".view-title");
    const body = this.dom.view.querySelector(".plugin-view-body");
    if (!title || !(body instanceof HTMLElement)) return;
    title.textContent = offer.spec.title;
    this.setViewShown(true);
    if (!offer.open) await host.openView(offer.plugin, offer.spec, body);
    if (!this.dom.view.hidden) body.querySelector("iframe")?.focus();
  }

  private get viewShown(): boolean {
    return !this.dom.view.hidden;
  }

  /** A view beside the editor, as asked for and where the window allows. */
  private get split(): boolean {
    return this.viewSplit && SPLIT_FITS.matches;
  }

  /** A view side by side with the editor, or in its place; remembered. */
  private setViewSplit(split: boolean, remember = true): void {
    this.viewSplit = split;
    this.dom.workbench.classList.toggle("view-split", split);
    if (remember)
      try {
        localStorage.setItem(SPLIT_KEY, String(split));
      } catch {
        // For this visit only.
      }
    this.layoutChanged();
  }

  /** Say how the view is placed: in its header, and to its plugin. */
  private layoutChanged(): void {
    const split = this.split;
    const toggle = this.dom.view.querySelector("[data-action=split-view]");
    toggle?.setAttribute("aria-pressed", String(this.viewSplit));
    const leave = this.dom.view.querySelector("[data-action=leave-view]");
    const leaving = split ? "Close" : "Back to the editor";
    leave?.setAttribute("aria-label", leaving);
    leave?.setAttribute("title", `${leaving} (Esc)`);
    this.plugins?.setViewLayout({ split });
    // The editor's width changed under it.
    this.view?.requestMeasure();
  }

  /** The view on screen, or the editor back. */
  private setViewShown(shown: boolean): void {
    if (shown === this.viewShown) return;
    this.dom.view.hidden = !shown;
    this.dom.workbench.classList.toggle("view-shown", shown);
    if (!shown) this.view?.focus();
  }

  /** Where the caret is, in LSP's terms. */
  private caretPosition(): { uri: string; position: lsp.Position } | null {
    const file = this.current;
    const view = this.view;
    if (!file || !view) return null;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return {
      uri: file.uri,
      position: { line: line.number - 1, character: head - line.from },
    };
  }

  /** Tell an open panel's plugin where the caret is, once it settles. */
  private scheduleCaret(): void {
    if (!this.plugins) return;
    clearTimeout(this.caretTimer);
    this.caretTimer = window.setTimeout(() => {
      const caret = this.caretPosition();
      if (caret) this.plugins?.caret(caret.uri, caret.position);
    }, 120);
  }

  /**
   * A plugin asked to show a file (`window/showDocument`). A view beside
   * the editor stays, and keeps the keyboard unless the plugin asks for it.
   */
  private showDocument(
    uri: string,
    range?: lsp.Range,
    takeFocus?: boolean,
  ): boolean {
    const file = this.workspace?.getFile(uri);
    if (!file) return false;
    const beside = this.split && this.viewShown;
    if (!beside) this.setViewShown(false);
    const doc = file.currentDoc();
    void this.display(
      file.path,
      range ? offsetOf(doc, range.start) : undefined,
      range ? offsetOf(doc, range.end) : undefined,
    ).then(() => {
      if (beside && !takeFocus)
        this.dom.view.querySelector("iframe")?.focus();
    });
    return true;
  }

  /** Redraw a file's diagnostics, if it's the one on screen. */
  private renderDiagnosticsFor(uri: string): void {
    if (this.current?.uri === uri && this.current.view && this.view)
      this.diagnostics.render(this.current, this.view);
  }

  /** A project file, its editor state set up, not yet in the workspace. */
  private makeFile(path: string, text: string): ProjectFile {
    const uri = this.uriFor(path);
    const languageId = languageIdFor(path);
    const state = EditorState.create({
      doc: text,
      extensions: fileExtensions({
        client: this.client as LSPClient,
        uri,
        languageId,
        proof: isProofFile(path),
        tokens: () => this.tokensFor(uri),
        completionSources: (at, position) =>
          this.proxy?.completionSources(at, position) ?? null,
        base: this.edits?.base(path)?.text ?? "",
        notations: () => this.notations(),
        commands: {
          references: (view) => {
            void this.findReferences(view);
            return true;
          },
          outline: () => {
            this.palette.open("@");
            return true;
          },
          closeInReach: (view) => {
            void this.closeInReach(view);
            return true;
          },
          linkedHistory: (view, direction) =>
            this.workspace?.undoLinked(view, direction) ?? false,
        },
        onDocChanged: () => this.onDocChanged(),
        onCaretMoved: () => this.onCaretMoved(),
      }),
    });
    return new ProjectFile(uri, path, languageId, state);
  }

  private serverStart(): void {
    this.transport = startLanguageServer();
    // Failing once running (a crash in the checker): what was asked of it
    // won't be answered, so stop waiting.
    this.transport.onFailure = (error) => {
      console.error(error);
      this.serverState = "stopped";
      this.checking = false;
      this.awaiting.clear();
      this.client?.disconnect();
      this.queueRepaint();
    };
    this.transport.ready.then(
      () => {
        this.serverState = "ready";
        this.queueRepaint();
      },
      (error: Error) => {
        this.serverState = "failed";
        console.error(error);
        this.queueRepaint();
      },
    );
  }

  private createClient(): ViennaWorkspace {
    this.client = new LSPClient({
      rootUri: this.rootUri,
      workspace: (client) => new ViennaWorkspace(client),
      timeout: 60_000,
      // A plugin's documentation (a hover's Markdown) is rendered in
      // Vienna's page; plugins are untrusted.
      sanitizeHTML,
      notificationHandlers: {
        "textDocument/publishDiagnostics": (
          _client,
          params: lsp.PublishDiagnosticsParams,
        ) => {
          this.onDiagnostics(params);
          return true;
        },
        "$/progress": (
          _client,
          params: { token: lsp.ProgressToken; value: unknown },
        ) => {
          this.onProgress(
            params.value as
              | lsp.WorkDoneProgressBegin
              | lsp.WorkDoneProgressReport
              | lsp.WorkDoneProgressEnd,
          );
          return true;
        },
        // A message the server couldn't handle, running out of memory
        // most often: said in the status line, where it stays until the
        // next thing done.
        "window/showMessage": (_client, params: lsp.ShowMessageParams) => {
          if (params.type <= 2) this.say(params.message);
          return true;
        },
      },
      extensions: [
        {
          clientCapabilities: {
            textDocument: {
              publishDiagnostics: { versionSupport: true },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            },
            // The transport grants the tokens (see transport.ts).
            window: { workDoneProgress: true },
          },
        },
      ],
    });
    const workspace = this.client.workspace as ViennaWorkspace;
    workspace.server = this.transport;
    workspace.host = {
      display: (uri) => {
        const file = workspace.getFile(uri);
        return file ? this.display(file.path) : Promise.resolve(null);
      },
      changedOffscreen: (file) => {
        this.textChanged();
        this.edits?.changed(file.path);
        this.scheduleCheck();
      },
    };
    this.workspace = workspace;
    return workspace;
  }

  private async connect(): Promise<void> {
    if (!this.transport || !this.client) return;
    try {
      await this.transport.ready;
    } catch {
      return;
    }
    // Aufbau's server and the plugins', as one (proxy.ts).
    const workspace = this.workspace;
    this.proxy = new LanguageProxy(this.transport, {
      isAufbaus: (uri) => workspace?.getFile(uri)?.proof ?? true,
      sentDoc: (uri) => workspace?.getFile(uri)?.doc ?? null,
      plugins: () => this.plugins?.backends() ?? [],
      ownerOf: (uri) => {
        const file = workspace?.getFile(uri);
        return file ? (this.plugins?.ownerOf(file.path) ?? null) : null;
      },
    });
    this.client.connect(this.proxy);
    try {
      await this.client.initializing;
    } catch {
      this.serverState = "failed";
      this.queueRepaint();
      return;
    }
    void this.check();
  }

  /**
   * Send pending edits and wait for the server to check them. The server
   * handles one message at a time, checking each edit as it arrives, so the
   * answer to any request sent after the edits means they are all checked.
   */
  private async check(): Promise<void> {
    const client = this.client;
    // A file Aufbau reads: not one of a plugin's types.
    const probe = this.current?.proof ? this.current : this.proofFiles()[0];
    if (client?.connected && !probe && this.checking) {
      // Nothing to check (no proof files yet): nothing is under way.
      this.checking = false;
      this.queueRepaint();
    }
    if (!client?.connected || !probe) return;
    this.workspace?.giveFiles();
    client.sync();
    // Plugins see the text the server does, so their diagnostics map alike.
    this.plugins?.sync();
    const generation = ++this.checkGeneration;
    if (!this.checking) {
      this.checking = true;
      this.queueRepaint();
    }
    try {
      await client.request("textDocument/documentSymbol", {
        textDocument: { uri: probe.uri },
      });
    } catch {
      // A timeout still ends this round; the next edit starts another.
    }
    if (generation === this.checkGeneration) {
      this.checking = false;
      // Everything sent has been checked, reported on or not.
      this.awaiting.clear();
      this.queueRepaint();
      // The server can answer for the outline now (it may not have been
      // connected when the file was first shown).
      this.renderOutline();
    }
  }

  private scheduleCheck(): void {
    clearTimeout(this.syncTimer);
    this.syncTimer = window.setTimeout(() => void this.check(), 400);
  }

  // ---------------------------------------------------------------- editing

  /** Put a file on screen, optionally selecting a range in it. */
  async display(
    path: string,
    from?: number,
    to?: number,
  ): Promise<EditorView | null> {
    const workspace = this.workspace;
    const file = workspace?.byPath(path);
    if (!workspace || !file) return null;
    this.openWithServer(file);
    this.client?.sync();
    if (!this.view) {
      this.view = new EditorView({
        state: file.state,
        parent: this.dom.editor,
      });
    } else if (this.current !== file) {
      if (this.current) this.current.state = this.view.state;
      this.view.setState(file.state);
    }
    this.current = file;
    const view = this.view;
    this.diagnostics.render(file, view);
    if (from !== undefined) {
      const anchor = Math.min(from, view.state.doc.length);
      const head = Math.min(to ?? from, view.state.doc.length);
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      });
    }
    view.focus();
    this.updateUrl();
    this.repaint();
    this.renderOutline();
    this.scheduleCaret();
    return view;
  }

  /**
   * Open a file with the server, which checks it as a root together with
   * what it imports and includes. Only files put on screen are opened: the
   * rest the server reads when something imports them (see giveFiles),
   * since each open file keeps state for its whole import chain. Once
   * opened, a file stays open.
   */
  private openWithServer(file: ProjectFile): void {
    const workspace = this.workspace;
    if (!workspace || file.opened || !file.proof) return;
    if (!this.awaiting.size) this.awaitingTotal = 0;
    this.awaiting.add(file.uri);
    this.awaitingTotal++;
    workspace.open(file);
    this.queueRepaint();
    this.scheduleCheck();
  }

  /**
   * Have every file checked, for a plugin that shows the whole project's
   * state; unless the project is too large to check all at once, which
   * "Check every file" will still do when asked.
   */
  private checkEverything(): void {
    const files = this.proofFiles();
    const unopened = files.filter((f) => !f.opened);
    if (!unopened.length) return;
    const size = files.reduce((n, f) => n + f.currentDoc().length, 0);
    if (size > CHECK_EVERYTHING_LIMIT) {
      if (!this.saidTooLarge)
        this.say(
          "This project is too large to check every file at once, so plugins see only the files checked so far.",
        );
      this.saidTooLarge = true;
      return;
    }
    for (const file of unopened) this.openWithServer(file);
  }

  /** Forget what was worked out from the files' text. */
  private textChanged(): void {
    this.symbols = null;
    this.notationCache = null;
  }

  private onCaretMoved(): void {
    this.markCurrentSymbol();
    this.scheduleCaret();
  }

  private onDocChanged(): void {
    this.workspace?.noteEdit();
    // A notice describes the last thing done; typing moves on from it.
    if (this.notice) this.say(null);
    this.textChanged();
    if (this.current) this.edits?.changed(this.current.path);
    this.scheduleOutline();
    this.scheduleCheck();
  }

  /** Keep every edit not yet kept. */
  async flushSaves(): Promise<void> {
    await this.edits?.flush();
  }

  /**
   * Put files back to the repository's version, as one step: Ctrl-Z, in
   * any file while nothing else has changed, brings the edits back.
   */
  private discard(paths: string[]): void {
    const workspace = this.workspace;
    const kept = this.edits;
    if (!workspace || !kept) return;
    // A new file has nothing to go back to: discarding it removes it.
    const removed = paths.filter((path) => kept.isCreated(path));
    for (const path of removed) void this.removeNewFile(path);
    const edits: Array<[string, TransactionSpec]> = [];
    for (const path of paths) {
      if (removed.includes(path)) continue;
      const file = workspace.byPath(path);
      const base = kept.base(path);
      if (!file || !base) continue;
      const to = file.currentDoc().length;
      edits.push([file.uri, { changes: { from: 0, to, insert: base.text } }]);
    }
    const group = workspace.editTogether(edits);
    const count = group.undo.size;
    const said = [
      count ? `Discarded edits to ${plural(count, "file")}` : "",
      removed.length ? `Removed ${plural(removed.length, "new file")}` : "",
    ].filter(Boolean);
    if (!said.length) return;
    this.scheduleCheck();
    this.say(said.join("; "));
  }

  // --------------------------------------------------- declared file types

  /** The theories and proof files: Aufbau's, not a plugin's types. */
  private proofFiles(): ProjectFile[] {
    return (this.workspace?.files ?? []).filter((file) => file.proof);
  }

  /** Whether a path is of a type a plugin declares. */
  private isDeclared(path: string): boolean {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    return [...this.declared].some((ext) => name.endsWith(ext));
  }

  /**
   * The repository's plugins declare these file types: add the listing's
   * files of them, as plain text, with any edits kept to them.
   */
  /**
   * The repository's files, by path, for a plugin listing them: the
   * listing's (proof files and others), with files made since.
   */
  private listFiles(): string[] {
    const paths = new Set<string>();
    for (const f of this.snapshot?.files ?? []) paths.add(f.path);
    for (const f of this.snapshot?.others ?? []) paths.add(f.path);
    for (const f of this.workspace?.files ?? []) paths.add(f.path);
    return [...paths].sort();
  }

  /** Files' bytes read for plugins this session, by blob id. */
  private readBytes = new Map<string, Uint8Array>();

  /**
   * A repository file's bytes, for a plugin: an open file's text as it is
   * now, else the file as the repository has it; null if there's none, or
   * it can't be read. One too large to hand over is refused, saying so.
   */
  private async readFile(path: string): Promise<Uint8Array | null> {
    const tooLarge = (size: number) =>
      new Error(
        `${path} is ${(size / 2 ** 20).toFixed(1)} MB: Vienna gives plugins files of up to ${READ_LIMIT / 2 ** 20} MB.`,
      );
    const open = this.workspace?.byPath(path);
    if (open) {
      const bytes = new TextEncoder().encode(open.currentDoc().toString());
      if (bytes.length > READ_LIMIT) throw tooLarge(bytes.length);
      return bytes;
    }
    const { source, snapshot } = this;
    const file = [
      ...(snapshot?.files ?? []),
      ...(snapshot?.others ?? []),
    ].find((f) => f.path === path);
    if (!source || !snapshot || !file) return null;
    // Where the listing gives sizes, refused before it's downloaded.
    if (file.size !== undefined && file.size > READ_LIMIT)
      throw tooLarge(file.size);
    const kept = file.sha ? this.readBytes.get(file.sha) : undefined;
    if (kept) return kept;
    let bytes: Uint8Array;
    try {
      bytes = await source.readBytes(snapshot, file);
    } catch {
      return null;
    }
    if (bytes.length > READ_LIMIT) throw tooLarge(bytes.length);
    if (file.sha && source.cacheable) this.readBytes.set(file.sha, bytes);
    return bytes;
  }

  private async addDeclaredFiles(languages: LanguageSpec[]): Promise<void> {
    const { source, snapshot, edits, workspace } = this;
    if (!source || !snapshot || !edits || !workspace) return;
    for (const language of languages)
      for (const ext of language.extensions) this.declared.add(ext);
    const wanted = (snapshot.others ?? []).filter(
      (file) => this.isDeclared(file.path) && !workspace.byPath(file.path),
    );
    const conflicts: Conflict[] = [];
    const texts = await mapPool(
      wanted,
      DOWNLOAD_CONCURRENCY,
      async (file) => {
        const cacheable = source.cacheable && !!file.sha;
        let text = cacheable ? await getBlob(file.sha) : undefined;
        if (text === undefined) {
          text = await source.read(snapshot, file);
          if (cacheable) void putBlob(file.sha, text);
        }
        return text;
      },
    ).catch((error: unknown) => {
      this.say(`Couldn't read the plugins' files: ${messageOf(error)}`);
      return null;
    });
    // Opened something else meanwhile: these were for the other one.
    if (!texts || this.workspace !== workspace) return;
    for (const [i, file] of wanted.entries()) {
      const text = texts[i] as string;
      // A folder's other files are listed unread, so with no id yet.
      const sha = file.sha || (await blobSha(text));
      const shown = edits.addOther({ ...file, sha }, text);
      if (shown.conflict) conflicts.push(shown.conflict);
      workspace.add(this.makeFile(file.path, shown.text));
    }
    if (conflicts.length) this.say(conflictNotice(conflicts, source.origin));
    // Running plugins open them now; one starting later, when it starts.
    this.plugins?.sync();
    this.queueRepaint();
    const pending = this.pendingPath;
    if (pending && workspace.byPath(pending)) {
      this.pendingPath = null;
      await this.display(pending);
    }
  }

  // ------------------------------------------------------------ new files

  /** Why a path can't be a new file, or null if it can. */
  private newFileProblem(path: string): string | null {
    const kinds = [".mm0", ".auf", ...this.declared].join(", ");
    if (!path) return `type a path, ending ${kinds}`;
    if (!isProofFile(path) && !this.isDeclared(path))
      return `a file's name ends ${kinds}`;
    const parts = path.split("/");
    if (
      path.startsWith("/") ||
      parts.some((part) => !part || part === "." || part === "..") ||
      parts.some((part) => part.startsWith("."))
    )
      return "a path inside the project, without . or .. folders";
    const folder = this.source?.folder;
    if (folder && !path.startsWith(`${folder}/`))
      return `a path inside ${folder}/, the folder opened`;
    if (this.workspace?.byPath(path)) return "that file already exists";
    return null;
  }

  /**
   * Make a new, empty file (folders in its path come with it) and show it.
   * It's kept as an edit until committed; in a folder, it's written there.
   */
  private async createFile(path: string): Promise<void> {
    const workspace = this.workspace;
    const edits = this.edits;
    if (!workspace || !edits || this.newFileProblem(path)) return;
    try {
      await edits.create(path);
    } catch (error) {
      this.say(
        `Couldn't create ${this.shortPath(path)}: ${messageOf(error)}`,
      );
      return;
    }
    workspace.add(this.makeFile(path, ""));
    this.textChanged();
    this.dom.notice.hidden = true;
    await this.display(path);
    this.say(`Created ${this.shortPath(path)}`);
  }

  /** Take a new file out of the project, and out of the folder. */
  private async removeNewFile(path: string): Promise<void> {
    const workspace = this.workspace;
    const file = workspace?.byPath(path);
    if (!workspace || !file) return;
    workspace.remove(file);
    this.diagnostics.set(file.uri, []);
    this.textChanged();
    await this.edits?.remove(path);
    if (this.current === file) {
      this.current = null;
      const next = workspace.files[0];
      if (next) await this.display(next.path);
      else {
        this.view?.destroy();
        this.view = null;
        this.showEmpty("Nothing here yet");
        this.renderOutline();
      }
    }
    this.queueRepaint();
  }

  // ------------------------------------------------------------ notices

  /** A short message in the status line about the last thing done. */
  private notice: string | null = null;
  /** Something wrong that stays said until it's put right. */
  private warning: string | null = null;

  /** Say something in the status line, until the next edit. */
  say(text: string | null): void {
    this.notice = text;
    this.queueRepaint();
  }

  private setWarning(text: string | null): void {
    this.warning = text;
    this.queueRepaint();
  }

  /** In a folder, files found changed outside Vienna when last looked. */
  private changedOutside: string[] = [];

  private async lookOutside(): Promise<void> {
    if (!this.source?.peek || !this.edits) return;
    this.changedOutside = await this.edits.changedOutside();
    this.queueRepaint();
  }

  /** What to say about files changed outside Vienna, if any. */
  private outsideState(): { text: string; overwrite: boolean } | null {
    const edits = this.edits;
    if (!edits) return null;
    const unsaved = [...edits.outside];
    const changed = unsaved.length
      ? unsaved
      : this.changedOutside.filter((path) => edits.base(path));
    if (!changed.length) return null;
    const name =
      changed.length === 1
        ? this.shortPath(changed[0] as string)
        : plural(changed.length, "file");
    const was = changed.length === 1 ? "was" : "were";
    const text = unsaved.length
      ? `${name} changed in the folder outside Vienna, so your edits to ${unsaved.length === 1 ? "it" : "them"} aren't saved`
      : `${name} ${was} changed in the folder outside Vienna`;
    return { text, overwrite: unsaved.length > 0 };
  }

  /** Save the edits refused for changes outside Vienna over those changes. */
  private async overwrite(): Promise<void> {
    await this.edits?.overwrite();
    await this.lookOutside();
  }

  /** Load the project again, fresh; `abandon` drops edits not saved. */
  private reload(abandon = false): void {
    try {
      sessionStorage.setItem(FRESH_KEY, "1");
    } catch {
      // Without the flag a recent listing may be reused; harmless.
    }
    void this.leave(location.hash, abandon);
  }

  // ------------------------------------------------------------ diagnostics

  private onDiagnostics(params: lsp.PublishDiagnosticsParams): void {
    const file = this.workspace?.getFile(params.uri);
    // A late report on a file since taken out of the project.
    if (!file) return;
    // A report on text the server was only shown, never in the editor.
    if (params.version === file.probeVersion) return;
    if (this.awaiting.delete(params.uri)) this.queueRepaint();
    // A report on an older version of an open file would be drawn in the
    // wrong places; the report on the newer one is on its way.
    if (
      file.opened &&
      typeof params.version === "number" &&
      params.version !== file.version
    )
      return;
    this.diagnostics.set(params.uri, params.diagnostics);
    this.plugins?.aufbauDiagnostics(params.uri, params.diagnostics, file.doc);
    if (file?.view && this.view) this.diagnostics.render(file, this.view);
  }

  /** A long check's progress, as the server reports it. */
  private onProgress(
    value:
      | lsp.WorkDoneProgressBegin
      | lsp.WorkDoneProgressReport
      | lsp.WorkDoneProgressEnd,
  ): void {
    if (value.kind === "end") this.checkProgress = null;
    else {
      this.checkProgress = {
        label: value.message ? `Checking ${value.message}` : "Checking…",
        done: value.percentage ?? 0,
        total: 100,
        percent: true,
      };
    }
    this.queueRepaint();
  }

  /**
   * Go to the next error or warning, or with `goals`, the next open goal;
   * with `back`, the previous one. With no problems left, F8 (and Shift F8)
   * go through the open goals.
   */
  private nextProblem(goals = false, back = false): void {
    const workspace = this.workspace;
    if (!workspace) return;
    if (!goals && !this.diagnostics.problems().length) goals = true;
    const sorted = [...workspace.files].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    const order = new Map(sorted.map((f, i) => [f.uri, i]));
    const problems = this.diagnostics
      .problems(goals)
      .filter((p) => order.has(p.uri))
      .map((p) => ({ ...p, rank: order.get(p.uri) as number }))
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          a.diagnostic.range.start.line - b.diagnostic.range.start.line ||
          a.diagnostic.range.start.character -
            b.diagnostic.range.start.character,
      );
    if (!problems.length) return;
    let here = { rank: -1, line: -1, character: -1 };
    if (this.current && this.view) {
      // A problem gone to is selected, start to end: back from its start.
      const { from, head } = this.view.state.selection.main;
      const pos = back ? from : head;
      const line = this.view.state.doc.lineAt(pos);
      here = {
        rank: order.get(this.current.uri) ?? -1,
        line: line.number - 1,
        character: pos - line.from,
      };
    }
    // Where a problem is, against the caret: negative before, positive after.
    const against = (p: (typeof problems)[number]) =>
      p.rank - here.rank ||
      p.diagnostic.range.start.line - here.line ||
      p.diagnostic.range.start.character - here.character;
    const target = back
      ? ([...problems].reverse().find((p) => against(p) < 0) ??
        problems.at(-1))
      : (problems.find((p) => against(p) > 0) ?? problems[0]);
    if (!target) return;
    const file = workspace.getFile(target.uri);
    if (!file) return;
    const doc = file.doc;
    void this.display(
      file.path,
      offsetOf(doc, target.diagnostic.range.start),
      offsetOf(doc, target.diagnostic.range.end),
    );
  }

  // ------------------------------------------------------- references

  /** The plugins' commands, and a way to review the plugins. */
  private pluginCommands(): PaletteEntry[] {
    const host = this.plugins;
    if (!host?.plugins.length) return [];
    const count = host.plugins.length;
    const shown = this.viewShown;
    return [
      ...host.views().map((offer) => ({
        label: `${offer.open && shown ? "Hide" : "Show"} ${offer.spec.title}`,
        note: `a view, from the ${offer.plugin.descriptor.title} plugin`,
        run: () =>
          offer.open && shown
            ? this.setViewShown(false)
            : void this.showView(offer),
      })),
      ...host.panels().map((offer) => ({
        label: `${offer.open ? "Hide" : "Show"} ${offer.spec.title}`,
        note: `a panel, from the ${offer.plugin.descriptor.title} plugin`,
        run: () =>
          offer.open ? host.closePanel() : void this.showPanel(offer),
      })),
      ...host.commands().map((c) => ({
        label: c.command,
        note: c.source,
        run: c.run,
      })),
      {
        label: "Plugins…",
        note: `${count === 1 ? "the plugin" : `the ${count} plugins`} vienna.toml names: run or stop`,
        run: () => void this.reviewPlugins(),
      },
    ];
  }

  /** Commands that act at the caret, run with the editor focused. */
  private editorCommands(): PaletteEntry[] {
    const view = this.view;
    if (!view) return [];
    const mod = isMac() ? "⌘" : "Ctrl ";
    const at = (command: (view: EditorView) => unknown) => () => {
      view.focus();
      command(view);
    };
    if (this.current && !this.current.proof)
      return this.pluginServerCommands(view);
    return [
      { label: "Go to definition", note: "F12", run: at(jumpToDefinition) },
      {
        label: "Go to proof",
        note: `${mod}F12`,
        run: at(jumpToImplementation),
      },
      {
        label: "Find references",
        note: "Shift F12",
        run: () => void this.findReferences(view),
      },
      { label: "Rename symbol…", note: "F2", run: at(renameSymbol) },
      {
        label: "Show suggestions",
        note: isMac() ? "⌘." : "Ctrl . or Alt Enter",
        run: at((v) => void showSuggestions(v)),
      },
      {
        label: "Close what's in reach",
        note: "open goals one rule closes · Alt Shift Enter",
        run: () => {
          view.focus();
          void this.closeInReach(view);
        },
      },
      {
        label: "Go to symbol in file…",
        note: `or type @ here · ${mod}Shift O`,
        run: () => setTimeout(() => this.palette.open("@"), 0),
      },
    ];
  }

  /**
   * In a file of a plugin's type: what its plugin offers there, of go to
   * definition, find references, rename, formatting and the outline.
   */
  private pluginServerCommands(view: EditorView): PaletteEntry[] {
    const uri = LSPPlugin.get(view)?.uri;
    const proxy = this.proxy;
    if (!uri || !proxy) return [];
    const has = (key: keyof lsp.ServerCapabilities) => proxy.offers(uri, key);
    const offers = {
      definitionProvider: has("definitionProvider"),
      referencesProvider: has("referencesProvider"),
      renameProvider: has("renameProvider"),
      documentFormattingProvider: has("documentFormattingProvider"),
      documentSymbolProvider: has("documentSymbolProvider"),
    };
    const mod = isMac() ? "⌘" : "Ctrl ";
    const at = (command: (view: EditorView) => unknown) => () => {
      view.focus();
      command(view);
    };
    const entries: Array<[unknown, PaletteEntry]> = [
      [
        offers.definitionProvider,
        { label: "Go to definition", note: "F12", run: at(jumpToDefinition) },
      ],
      [
        offers.referencesProvider,
        {
          label: "Find references",
          note: "Shift F12",
          run: () => void this.findReferences(view),
        },
      ],
      [
        offers.renameProvider,
        { label: "Rename symbol…", note: "F2", run: at(renameSymbol) },
      ],
      [
        offers.documentFormattingProvider,
        {
          label: "Format document",
          note: "Shift Alt F",
          run: at(formatDocument),
        },
      ],
      [
        offers.documentSymbolProvider,
        {
          label: "Go to symbol in file…",
          note: `or type @ here · ${mod}Shift O`,
          run: () => setTimeout(() => this.palette.open("@"), 0),
        },
      ],
    ];
    return entries.filter(([offered]) => offered).map(([, entry]) => entry);
  }

  /** Close the open goals in reach in the proof at the caret, and say so. */
  private async closeInReach(view: EditorView): Promise<void> {
    this.say("Looking for goals in reach…");
    try {
      this.say(await closeInReach(view));
    } catch (error) {
      this.say(`Couldn't look for goals in reach: ${String(error)}`);
    }
  }

  /** Every use of the name at the caret, listed in the palette. */
  private async findReferences(view: EditorView): Promise<void> {
    const plugin = LSPPlugin.get(view);
    const workspace = this.workspace;
    if (!plugin || !workspace) return;
    const word = view.state.wordAt(view.state.selection.main.head);
    const name = word ? view.state.sliceDoc(word.from, word.to) : "this name";
    plugin.client.sync();
    let locations: lsp.Location[] = [];
    try {
      locations =
        (await plugin.client.request<
          lsp.ReferenceParams,
          lsp.Location[] | null
        >("textDocument/references", {
          textDocument: { uri: plugin.uri },
          position: plugin.toPosition(view.state.selection.main.head),
          context: { includeDeclaration: true },
        })) ?? [];
    } catch {
      locations = [];
    }
    const entries: PaletteEntry[] = [];
    for (const location of locations) {
      const file = workspace.getFile(location.uri);
      if (!file) continue;
      const doc = file.doc;
      const from = offsetOf(doc, location.range.start);
      const to = offsetOf(doc, location.range.end);
      const line = doc.lineAt(from);
      entries.push({
        label: line.text.trim(),
        code: true,
        note: `${this.shortPath(file.path)}:${line.number}`,
        key: `${line.text} ${file.path}`,
        run: () => void this.display(file.path, from, to),
      });
    }
    if (!entries.length) {
      entries.push({
        label: `No references to ${name} found`,
        note: "",
        disabled: true,
      });
    }
    const count = entries.filter((e) => !e.disabled).length;
    this.palette.openList(
      `${count} ${count === 1 ? "reference" : "references"} to ${name}: type to filter`,
      entries,
    );
  }

  // ---------------------------------------------------------- outline

  private outlineHidden = false;
  private outlineTimer = 0;
  private outlineSource = new OutlineSource(
    (uri) => this.outlineClient(uri),
    (uri) => {
      if (uri !== this.current?.uri) return;
      this.palette.update();
      this.renderOutline();
    },
  );

  /**
   * Who gives a file's outline: Aufbau, for a theory or proof file; for a
   * file of a plugin's type, its plugin, if it gives one.
   */
  private outlineClient(uri: string): LSPClient | null {
    const file = this.workspace?.getFile(uri);
    if (!file) return null;
    // Aufbau's outline for its files, as before; else a plugin's, if any.
    if (file.proof || this.proxy?.offers(uri, "documentSymbolProvider"))
      return this.client;
    return null;
  }

  /** The current file's outline (possibly a step behind the text), or null. */
  private currentOutline(): OutlineSymbol[] | null {
    const file = this.current;
    const view = this.view;
    if (!file || !view) return null;
    return this.outlineSource.get(file.uri, view.state.doc);
  }

  private jumpToSymbol(symbol: OutlineSymbol): void {
    const file = this.current;
    const view = this.view;
    if (!file || !view) return;
    const from = offsetOf(view.state.doc, symbol.selection.start);
    const to = offsetOf(view.state.doc, symbol.selection.end);
    void this.display(file.path, from, to);
  }

  /** The palette's query for a new file: `+` and a path. */
  private newFileQuery(): string {
    // Beside the file on screen, or in the folder that was opened.
    const dir = this.current
      ? this.current.path.split("/").slice(0, -1).join("/")
      : (this.source?.folder ?? "");
    return `+ ${dir ? `${dir}/` : ""}`;
  }

  /** Palette entries for `+` queries: the file that would be made. */
  private newFileEntries(query: string): PaletteEntry[] {
    const path = query.slice(1).trim();
    const problem = this.newFileProblem(path);
    if (problem)
      return [{ label: "New file", note: problem, disabled: true }];
    const dir = path.split("/").slice(0, -1).join("/");
    const known =
      !dir ||
      dir === this.source?.folder ||
      !!this.workspace?.files.some((f) => f.path.startsWith(`${dir}/`));
    return [
      {
        label: `Create ${this.shortPath(path)}`,
        code: true,
        note: known
          ? "a new file"
          : `a new file, in a new folder ${this.shortPath(dir)}/`,
        run: () => void this.createFile(path),
      },
    ];
  }

  /** Palette entries for `@` queries: the declarations in the current file. */
  private outlineEntries(query: string): PaletteEntry[] {
    const symbols = this.currentOutline();
    if (!symbols)
      return [{ label: "Reading the outline…", note: "", disabled: true }];
    if (!symbols.length) {
      return [
        { label: "Nothing declared in this file", note: "", disabled: true },
      ];
    }
    const entries: PaletteEntry[] = symbols.map((symbol) => ({
      label: symbol.name,
      code: true,
      note: [symbol.detail, `line ${symbol.selection.start.line + 1}`]
        .filter(Boolean)
        .join(" · "),
      run: () => this.jumpToSymbol(symbol),
    }));
    const text = query.slice(1).trim();
    return text ? rank(text, entries, (entry) => entry.label) : entries;
  }

  private setOutlineHidden(hidden: boolean, remember = true): void {
    this.outlineHidden = hidden;
    this.dom.outlineToggle.setAttribute("aria-expanded", String(!hidden));
    this.dom.outlineList.hidden = hidden;
    this.dom.outline.classList.toggle("collapsed", hidden);
    if (remember) {
      try {
        localStorage.setItem(OUTLINE_KEY, String(hidden));
      } catch {
        // Not remembering is fine.
      }
    }
    this.renderOutline();
  }

  /** Reload the outline a moment after typing stops. */
  private scheduleOutline(): void {
    clearTimeout(this.outlineTimer);
    this.outlineTimer = window.setTimeout(() => this.renderOutline(), 700);
  }

  private renderOutline(): void {
    const file = this.current;
    // Nothing on screen (an empty project), or a file of a plugin's type
    // whose plugin gives none: no outline.
    const shown = !!file && !!this.outlineClient(file.uri);
    this.dom.outline.hidden = !shown;
    if (this.outlineHidden || !shown) return;
    const symbols = this.currentOutline();
    const list = this.dom.outlineList;
    if (!symbols) {
      list.replaceChildren(note("Reading…"));
      return;
    }
    if (!symbols.length) {
      list.replaceChildren(note("Nothing declared"));
      return;
    }
    list.replaceChildren(
      ...symbols.map((symbol, index) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.index = String(index);
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = symbol.name;
        const kind = document.createElement("span");
        kind.className = "kind";
        kind.textContent = symbol.detail;
        button.append(name, kind);
        button.addEventListener("click", () => this.jumpToSymbol(symbol));
        li.append(button);
        return li;
      }),
    );
    this.markCurrentSymbol();
  }

  /** Mark the declaration the caret is in. */
  private markCurrentSymbol(): void {
    const view = this.view;
    const symbols = this.currentOutline();
    if (this.outlineHidden || !view || !symbols) return;
    const line =
      view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    const index = symbolAtLine(symbols, line);
    for (const button of this.dom.outlineList.querySelectorAll("button")) {
      const on = Number(button.dataset.index) === index;
      if (on) {
        button.setAttribute("aria-current", "true");
        button.scrollIntoView({ block: "nearest" });
      } else button.removeAttribute("aria-current");
    }
  }

  /** The notation the project's theories declare. */
  private notations(): Notation[] {
    if (!this.notationCache) {
      this.notationCache = projectNotations(
        (this.workspace?.files ?? [])
          .filter((file) => file.path.endsWith(".mm0"))
          .map((file) => file.currentDoc().toString()),
      );
    }
    return this.notationCache;
  }

  /** Palette entries for `\` queries: the project's notation, then the table. */
  private symbolEntries(query: string): PaletteEntry[] {
    const insert = (text: string) => () => {
      const view = this.view;
      if (!view) return;
      view.dispatch(view.state.replaceSelection(text), {
        scrollIntoView: true,
      });
      view.focus();
    };
    const entries: PaletteEntry[] = [];
    for (const n of this.notations()) {
      entries.push({
        label: n.token,
        glyph: true,
        note: `\\${n.term} · ${n.kind} ${n.term}`,
        key: `\\${n.term}`,
        run: insert(n.token),
      });
    }
    for (const s of UNICODE_SYMBOLS) {
      entries.push({
        label: s.symbol,
        glyph: true,
        note: `${s.names.map((n) => `\\${n}`).join("  ")} · ${s.group}`,
        key: s.names.map((n) => `\\${n}`).join(" "),
        run: insert(s.symbol),
      });
    }
    if (query === "\\") return entries.slice(0, 80);
    // Case matters for symbols: \\pi is π, \\Pi is Π.
    return rank(
      query,
      entries,
      (entry) => entry.key ?? entry.label,
      60,
      true,
    );
  }

  private paletteEntries(query: string): PaletteEntry[] {
    if (query.startsWith("+")) return this.newFileEntries(query);
    if (query.startsWith("\\")) return this.symbolEntries(query);
    if (query.startsWith("@")) return this.outlineEntries(query);
    const commands = this.commands();
    if (!query) return commands;
    const entries: PaletteEntry[] = [];
    for (const symbol of this.projectSymbols()) {
      const target = symbol.proof ?? {
        path: symbol.path,
        offset: symbol.offset,
      };
      const where = symbol.proof
        ? `${this.shortPath(symbol.path)} · proof in ${this.shortPath(symbol.proof.path)}`
        : this.shortPath(symbol.path);
      entries.push({
        label: symbol.name,
        code: true,
        note: `${symbol.kind} · ${where}`,
        run: () =>
          void this.display(
            target.path,
            target.offset,
            target.offset + (symbol.proof ? 0 : symbol.name.length),
          ),
      });
    }
    for (const file of this.workspace?.files ?? []) {
      entries.push({
        label: this.shortPath(file.path),
        note: "file",
        run: () => void this.display(file.path),
      });
    }
    entries.push(...commands);
    return rank(query, entries, (entry) => entry.label);
  }

  private commands(): PaletteEntry[] {
    const current = this.current;
    const entries: PaletteEntry[] = [
      {
        label: "Open repository…",
        note: "a URL, or owner/name on GitHub",
        run: () => void this.leave(""),
      },
      { label: "Next problem", note: "F8", run: () => this.nextProblem() },
      {
        label: "Previous problem",
        note: "Shift F8",
        run: () => this.nextProblem(false, true),
      },
      {
        label: "Next open goal",
        note: "or F8, once there are no problems",
        run: () => this.nextProblem(true),
      },
      {
        label: "Previous open goal",
        note: "or Shift F8, once there are no problems",
        run: () => this.nextProblem(true, true),
      },
      ...this.editorCommands(),
      ...this.pluginCommands(),
      {
        label: "Insert symbol…",
        note: "or type \\ here, or \\name in the editor",
        run: () => setTimeout(() => this.palette.open("\\"), 0),
      },
      {
        label: this.filesVisible ? "Hide file list" : "Show file list",
        note: isMac() ? "⌘B" : "Ctrl B",
        run: () => this.toggleFiles(),
      },
    ];
    const workspace = this.workspace;
    if (workspace && workspace.openCount() < this.proofFiles().length) {
      entries.push({
        label: "Check every file",
        note: "slow, and memory-hungry on large projects",
        run: () => {
          for (const file of this.proofFiles()) this.openWithServer(file);
        },
      });
    }
    const edits = this.edits;
    if (
      current &&
      (edits?.isEdited(current.path) || edits?.isCreated(current.path))
    ) {
      entries.push({
        label: edits.isCreated(current.path)
          ? "Remove this new file"
          : "Discard edits to this file",
        note: this.shortPath(current.path),
        run: () => this.discard([current.path]),
      });
    }
    if (edits?.size) {
      entries.push({
        label: "Discard all edits",
        note: plural(edits.size, "file"),
        run: () => this.discard(edits.paths()),
      });
    }
    entries.push(
      {
        label: "Settings…",
        note: isMac() ? "⌘," : "Ctrl ,",
        run: () => this.dom.openSettings(),
      },
      this.reloadEntry(),
      {
        label: "New file…",
        note: "a path makes its folders too",
        run: () =>
          setTimeout(() => this.palette.open(this.newFileQuery()), 0),
      },
      {
        label: "Open folder…",
        note: "on this computer",
        run: () => void this.openFolder(),
      },
      ...(this.current
        ? [
            {
              label: "Download this file",
              note: this.shortPath(this.current.path),
              run: () => this.download(),
            },
          ]
        : []),
      ...this.kernelCommands(),
      ...this.commitCommands(),
    );
    return entries;
  }

  private reloadEntry(): PaletteEntry {
    const label = `Reload from ${this.source?.origin ?? "the repository"}`;
    const outside = this.edits?.outside.size ?? 0;
    if (outside)
      return {
        label,
        note: `drops your edits to ${outside === 1 ? this.shortPath([...(this.edits?.outside ?? [])][0] as string) : plural(outside, "file")}, not saved`,
        run: () => this.reload(true),
      };
    return {
      label,
      note: this.source?.write
        ? "edits are already saved"
        : "keeps your edits",
      run: () => this.reload(),
    };
  }

  private projectSymbols(): ProjectSymbol[] {
    if (!this.symbols) {
      this.symbols = indexProject(
        this.proofFiles().map((file) => ({
          path: file.path,
          text: file.currentDoc().toString(),
        })),
      );
    }
    return this.symbols;
  }

  /** Pick a folder (the palette's Enter counts as the click it needs). */
  private async openFolder(): Promise<void> {
    try {
      const id = await pickFolder();
      if (id) await this.leave(hashFor(folderText(id)));
    } catch (error) {
      this.say(messageOf(error));
    }
  }

  /** Save the current file's text to the computer. */
  private download(): void {
    const file = this.current;
    if (!file) return;
    const text = this.edits?.textOf(file.path, file.currentDoc()) ?? "";
    saveFile(fileName(file.path), new Blob([text], { type: "text/plain" }));
  }

  // ------------------------------------------------------------ commits

  private commitDialog: CommitDialog | null = null;

  private commitCommands(): PaletteEntry[] {
    const source = this.source;
    if (!source) return [];
    if (!source.commits) {
      const why = source.write
        ? "a folder's edits are saved to it: commit with your own git"
        : `signing in to ${source.origin} isn't set up on this site`;
      return [{ label: "Commit changes…", note: why, disabled: true }];
    }
    // Offered once there's something to commit.
    const count = this.edits?.size ?? 0;
    if (!count) return [];
    return [
      {
        label: "Commit changes…",
        note: `${plural(count, "edited file")}, to ${this.snapshot?.ref ?? "the branch"}`,
        run: () => void this.openCommit(),
      },
    ];
  }

  /** The commit form, for every edited file. */
  private async openCommit(): Promise<void> {
    const source = this.source;
    const commits = source?.commits;
    // Keep the last keystrokes first, so the list is what gets committed.
    await this.flushSaves();
    const edits = this.edits;
    if (!source || !commits || !this.snapshot || !edits?.size) return;
    const host = source.host ?? "";
    this.commitDialog ??= new CommitDialog({
      prepare: async () => {
        await this.flushSaves();
        if (this.snapshot) await commits.prepare(this.snapshot);
      },
      commit: (message) => this.commit(message),
      discard: (path) => this.discard([path]),
      signIn: () => {
        void this.flushSaves().then(() => beginSignIn(host));
      },
      credentialsForm: (saved) => credentialsForm(host, saved),
      installUrl: () => installUrl(host),
      explain: (error) => refusalOf(error, forgeName(host)),
    });
    const files = edits
      .paths()
      .map((path) => ({ path, label: this.shortPath(path) }));
    this.commitDialog.open(
      files,
      `To ${this.snapshot.ref} on ${source.title}, as one commit:`,
    );
  }

  /** Commit every edited file, then take the commit as the new start. */
  private async commit(message: string): Promise<void> {
    const source = this.source;
    const workspace = this.workspace;
    const snapshot = this.snapshot;
    const edits = this.edits;
    if (!source?.commits || !workspace || !snapshot || !edits) return;
    await this.flushSaves();
    const changes: Change[] = [];
    for (const path of edits.paths()) {
      const file = workspace.byPath(path);
      if (file)
        changes.push({
          path,
          text: edits.textOf(path, file.currentDoc()),
          base: edits.commitBase(path),
        });
    }
    if (!changes.length) return;
    const commit = await source.commits.commit(snapshot, changes, message);
    // Committed: whatever goes wrong from here is said, not reported as a
    // failed commit (which would invite committing again).
    try {
      await this.committed(snapshot, commit, changes);
    } catch (error) {
      console.error(error);
    }
    this.say(
      `Committed ${plural(changes.length, "file")} to ${snapshot.ref} (${commit.slice(0, 7)})`,
    );
  }

  /** Take a commit's files as the new bases, and keep its listing. */
  private async committed(
    snapshot: RepoSnapshot,
    commit: string,
    changes: Change[],
  ): Promise<void> {
    const source = this.source;
    const workspace = this.workspace;
    if (!source || !workspace || !this.edits) return;
    const files = await Promise.all(
      changes.map(async ({ path, text }) => ({
        path,
        text,
        sha: await blobSha(text),
      })),
    );
    const shas = new Map(files.map((f) => [f.path, f.sha]));
    for (const { path, text, sha } of files) {
      if (source.cacheable) void putBlob(sha, text);
      const file = workspace.byPath(path);
      if (file) {
        const effects = setChangeBase.of(text);
        if (file.view) file.view.dispatch({ effects });
        else file.state = file.state.update({ effects }).state;
      }
    }
    await this.edits.committed(files);
    const listed = new Set(
      [...snapshot.files, ...(snapshot.others ?? [])].map((f) => f.path),
    );
    const updated = (list: readonly TreeFile[]) =>
      list.map((f) =>
        shas.has(f.path) ? { ...f, sha: shas.get(f.path) as string } : f,
      );
    // New files are now the repository's too: proof files loaded, others
    // as the listing's others, for whatever plugin declares their type.
    const made = files
      .filter((f) => !listed.has(f.path))
      .map((f) => ({ path: f.path, sha: f.sha }));
    const byPath = (a: TreeFile, b: TreeFile) => a.path.localeCompare(b.path);
    this.snapshot = {
      ...snapshot,
      commit,
      files: [
        ...updated(snapshot.files),
        ...made.filter((f) => isProofFile(f.path)),
      ].sort(byPath),
      others: [
        ...updated(snapshot.others ?? []),
        ...made.filter((f) => !isProofFile(f.path)),
      ].sort(byPath),
    };
    this.queueRepaint();
    await source.save?.(this.snapshot);
  }

  // ------------------------------------------------------------ kernel

  /** The theory the file on screen belongs to, for the kernel. */
  private kernelTarget() {
    const workspace = this.workspace;
    const file = this.current;
    if (!workspace || !file) return null;
    return kernelTarget(file.path, (path) => !!workspace.byPath(path));
  }

  private kernelCommands(): PaletteEntry[] {
    const target = this.kernelTarget();
    if (!target) return [];
    const theory = this.shortPath(target.root);
    const mmb = mmbName(target.root);
    const busy = this.kernelWork !== null;
    return [
      {
        label: "Check with the kernel",
        note: busy
          ? "a check is under way"
          : `compile ${theory} and verify it`,
        disabled: busy,
        run: () => void this.runKernel(false),
      },
      {
        label: `Download ${mmb}`,
        note: busy ? "a check is under way" : "compiled, and verified first",
        disabled: busy,
        run: () => void this.runKernel(true),
      },
    ];
  }

  /**
   * Compile the current file's theory, with the text as edited, and have
   * the kernel verify it; with `download`, then save the MMB.
   */
  private async runKernel(download: boolean): Promise<void> {
    const workspace = this.workspace;
    const target = this.kernelTarget();
    if (!workspace || !target || this.kernelWork) return;
    const theory = fileName(target.root);
    this.kernelWork = { label: `Compiling ${theory}…` };
    this.say(null);
    this.kernel ??= new Kernel();
    try {
      const result = await this.kernel.run({
        files: this.proofFiles().map((file) => ({
          path: `/${file.path}`,
          text: file.currentDoc().toString(),
        })),
        root: `/${target.root}`,
        proof: target.proof ? `/${target.proof}` : null,
      });
      this.say(describe(target.root, result));
      if (download && result.compiled && result.verdict.ok) {
        saveFile(
          mmbName(target.root),
          new Blob([result.mmb as Uint8Array<ArrayBuffer>], {
            type: "application/octet-stream",
          }),
        );
      }
    } catch (error) {
      this.say(`The kernel check failed: ${messageOf(error)}`);
    } finally {
      this.kernelWork = null;
      this.queueRepaint();
    }
  }

  private async leave(hash: string, abandon = false): Promise<void> {
    await this.flushSaves();
    // An edit that couldn't be kept would be lost on the way out, unless
    // the person has chosen to drop it.
    if (abandon) this.edits?.abandon();
    if (this.edits?.unsaved) {
      this.say(
        "Some edits couldn't be saved, so Vienna is staying here: download them first, or try again.",
      );
      return;
    }
    go(hash);
  }

  // ------------------------------------------------------------ file list

  private filesVisible = true;

  private setFilesVisible(visible: boolean, remember = true): void {
    this.filesVisible = visible;
    this.dom.workbench.classList.toggle("files-hidden", !visible);
    this.dom.filesToggle.setAttribute("aria-expanded", String(visible));
    const label = visible ? "Hide file list" : "Show file list";
    this.dom.filesToggle.setAttribute("aria-label", label);
    this.dom.filesToggle.title = `${label} (${isMac() ? "⌘B" : "Ctrl B"})`;
    if (remember && !matchMedia(NARROW).matches) {
      try {
        localStorage.setItem(FILES_KEY, String(!visible));
      } catch {
        // Not remembering is fine.
      }
    }
  }

  private toggleFiles(): void {
    this.setFilesVisible(!this.filesVisible);
    if (this.filesVisible) {
      (
        this.dom.files.querySelector(
          "[aria-current=true]",
        ) as HTMLElement | null
      )?.scrollIntoView({ block: "nearest" });
    }
  }

  private onGlobalKey(event: KeyboardEvent): void {
    // A dialog (committing, settings) has the keyboard to itself.
    if (document.querySelector("dialog:modal")) return;
    const mod = event.metaKey || event.ctrlKey;
    if (
      mod &&
      !event.shiftKey &&
      !event.altKey &&
      event.key === "b" &&
      this.workspace
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.toggleFiles();
      return;
    }
    if (
      mod &&
      !event.shiftKey &&
      !event.altKey &&
      (event.key === "k" || event.key === "p")
    ) {
      if (!this.workspace) return;
      event.preventDefault();
      event.stopPropagation();
      this.palette.toggle();
    } else if (event.key === "F8" && !mod && this.workspace) {
      event.preventDefault();
      event.stopPropagation();
      this.nextProblem(false, event.shiftKey);
    }
  }

  private onFileListClick(event: MouseEvent): void {
    const target = event.target as Element;
    const dir = target.closest("button[data-dir]") as HTMLElement | null;
    if (dir?.dataset.dir !== undefined) {
      const name = dir.dataset.dir;
      if (this.collapsed.has(name)) this.collapsed.delete(name);
      else this.collapsed.add(name);
      this.repaint();
      return;
    }
    const file = target.closest("button[data-path]") as HTMLElement | null;
    if (file?.dataset.path) {
      // On a phone the list covers the editor's space; get out of the way.
      if (matchMedia(NARROW).matches) this.setFilesVisible(false, false);
      void this.display(file.dataset.path);
    }
  }

  // ---------------------------------------------------------------- display

  private shortPath(path: string): string {
    const base = this.source?.folder;
    return base && path.startsWith(`${base}/`)
      ? path.slice(base.length + 1)
      : path;
  }

  private updateUrl(): void {
    if (!this.source || !this.current) return;
    const hash = hashFor(this.source.text, this.shortPath(this.current.path));
    // Replaced, not pushed: Back leaves the repository, as it did.
    if (hash !== location.hash)
      history.replaceState(null, "", `${location.pathname}${hash}`);
    document.title = `${this.shortPath(this.current.path)} · Vienna`;
  }

  /** Say something in place of the editor, when there is nothing to edit. */
  private showEmpty(text: string): void {
    this.dom.notice.textContent = text;
    this.dom.notice.hidden = false;
  }

  private setLoading(progress: Progress | null): void {
    this.loading = progress;
    // Before the workspace exists, repaint has nothing else to draw.
    this.renderStatus();
  }

  private queueRepaint(): void {
    if (this.repaintQueued) return;
    this.repaintQueued = true;
    requestAnimationFrame(() => {
      this.repaintQueued = false;
      this.repaint();
    });
  }

  private repaint(): void {
    const workspace = this.workspace;
    if (!workspace) return;
    renderFileList(this.dom.files, {
      groups: groupByDir(
        workspace.files.map((f) => f.path),
        this.source?.folder,
      ),
      current: this.current?.path ?? null,
      counts: (path) => this.diagnostics.counts(this.uriFor(path)),
      edited: (path) => this.edits?.isEdited(path) ?? false,
      collapsed: this.collapsed,
    });
    this.renderStatus();
  }

  private renderStatus(): void {
    const workspace = this.workspace;
    renderStatus(this.dom.status, {
      file: this.current ? this.shortPath(this.current.path) : null,
      loading: this.loading,
      server: this.serverState,
      work:
        this.kernelWork ??
        this.checkProgress ??
        (this.awaiting.size
          ? {
              label: "Checking files…",
              done: this.awaitingTotal - this.awaiting.size,
              total: this.awaitingTotal,
            }
          : null),
      checking: this.checking,
      files: this.proofFiles().length,
      open: workspace?.openCount() ?? 0,
      totals: this.diagnostics.total(),
      edited: this.edits?.size ?? 0,
      canCommit: !!this.source?.commits,
      warning: this.warning,
      outside: this.outsideState(),
      notice: this.notice,
      commit: this.snapshot?.commit || null,
    });
  }
}

/** Hand the person a file to save. */
function saveFile(name: string, blob: Blob): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** The compiled file's name for a theory: `lean.mmb` for `spec/lean.mm0`. */
const mmbName = (root: string) => fileName(root).replace(/\.mm0$/, ".mmb");

/** What to say about edits that no longer start from the listed version. */
function conflictNotice(conflicts: Conflict[], origin: string): string {
  const names = conflicts.map((c) => fileName(c.path));
  const list =
    names.length <= 2
      ? names.join(" and ")
      : `${names.slice(0, 2).join(", ")} and ${plural(names.length - 2, "other")}`;
  const gone = conflicts.every((c) => c.kind === "gone");
  return `${list} ${gone ? "left" : "changed on"} ${origin} after you edited ${names.length === 1 ? "it" : "them"}: committing would be refused until you discard your edits${names.length === 1 ? "" : " to them"}.`;
}

async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

function note(text: string): HTMLElement {
  const li = document.createElement("li");
  li.className = "note";
  li.textContent = text;
  return li;
}

/** A file for the person to keep, downloaded as `name`. */
function saveDownload(name: string, bytes: Uint8Array, type: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Long enough for the browser to have started the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
