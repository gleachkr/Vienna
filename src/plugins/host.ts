// The plugin host: the repository's manifest names its plugins; each is
// fetched, asked about, started in its sandbox, and spoken to as a language
// server whose client has no editor (notes/PLUGINS.md). Its diagnostics go
// into the core's own; its answers to the editor's requests come through
// the editor's one server, the proxy (lsp/proxy.ts), which asks each
// running plugin as a `Backend`; its commands go in the palette. A plugin
// may also draw in a panel, one at a time, which follows the caret, and in
// a view, in place of the editor, one at a time too.

import type { FromVienna } from "@aufbau/vienna-plugin";
import { LSPClient, type Transport } from "@codemirror/lsp-client";
import type { Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";
import { encodePath } from "../forge/http";
import { i18n } from "../i18n";
import type { Backend } from "../lsp/proxy";
import type { ProjectFile } from "../lsp/workspace";
import { editsByUri } from "../lsp/workspace-edit";
import {
  cachedSize,
  clearCached,
  deleteResources,
  getCached,
  getResource,
  keptResources,
  putCached,
} from "../store";
import { megabytes, messageOf } from "../text";
import type { Progress } from "../ui/status";
import {
  type ConfigSpec,
  choicesFor,
  effective,
  section,
  setChoice,
} from "./configuration";
import { answerFor, codeHash, recordAnswer } from "./consent";
import {
  type Descriptor,
  type LanguageSpec,
  matchesGlobs,
  type PanelSpec,
  type PluginRef,
  parseDescriptor,
  parseManifest,
  type ViewSpec,
} from "./manifest";
import {
  currentTheme,
  type FrameLayout,
  onThemeChange,
  openPanelFrame,
  type PanelFrame,
} from "./panel";
import {
  REGISTERABLE,
  type Registered,
  register,
  unregister,
} from "./registration";
import { type FetchFile, fetcher } from "./repository";
import { resourcesFor } from "./resources";
import { type SandboxedPlugin, startSandboxed } from "./sandbox";
import { PluginWorkspace } from "./workspace";

/** A plugin fetched and read, not necessarily running. */
export interface LoadedPlugin {
  ref: PluginRef;
  descriptor: Descriptor;
  code: string;
  /** Each panel's script, by panel id. */
  panelCode: Map<string, string>;
  /** Each view's script, by view id. */
  viewCode: Map<string, string>;
  hash: string;
}

/** The longest key a plugin may keep something under. */
const MAX_CACHE_KEY = 512;
/** The most a plugin may keep under one key. */
const MAX_CACHED = 32 * 2 ** 20;

/** The bytes `base64` gives; throws, saying `method`'s, if it isn't base64. */
function fromBase64(base64: string, method: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error(`${method} wants base64, and was given something else.`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Bytes as base64, in pieces (a long argument list overflows). */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

interface Running {
  loaded: LoadedPlugin;
  client: LSPClient;
  workspace: PluginWorkspace;
  sandbox: SandboxedPlugin;
  /** Its diagnostics, per file, as last published. */
  diagnostics: Map<string, lsp.Diagnostic[]>;
  /**
   * Commands the person ran, not yet answered, by request id: while any,
   * it may save.
   */
  commands: Map<string, RunningCommand>;
  /** The features it registered since it started, by registration id. */
  registered: Registered;
  /** It, as a server behind the editor's (lsp/proxy.ts). */
  backend: Backend;
}

/** A command the person ran, till the plugin answers it. */
interface RunningCommand {
  settle(answer: { result?: unknown; error?: unknown }): void;
  /** How it goes, as the plugin tells (`$/progress`): null if it doesn't. */
  progress: lsp.WorkDoneProgressBegin | null;
}

/** Where a plugin draws: the panel beside the editor, or a view for it. */
type Place = "panel" | "view";

/**
 * A panel or view open: the panel on screen, the view (shown or not), or
 * either in a window of its own, detached. Each is open once at most.
 */
interface OpenFrame {
  place: Place;
  running: Running;
  spec: PanelSpec;
  frame: PanelFrame;
  /** Its window, if detached. */
  window: Window | null;
  /** Stop following Vienna's look, and watching for the window to close. */
  stop: () => void;
}

/** A panel a running plugin offers. */
export interface PanelOffer {
  plugin: LoadedPlugin;
  spec: PanelSpec;
  /** On screen beside the editor (or, a view, open in Vienna's window). */
  open: boolean;
  /** In a window of its own. */
  detached: boolean;
}

/** A view a running plugin offers. */
export interface ViewOffer extends PanelOffer {
  spec: ViewSpec;
}

export interface PluginHostOptions {
  /** The project's files now. */
  project: () => readonly ProjectFile[];
  rootUri: string;
  /** A plugin published diagnostics, against the text `doc` it was sent. */
  onDiagnostics(
    source: string,
    uri: string,
    diagnostics: lsp.Diagnostic[],
    doc: Text | null,
  ): void;
  /** A plugin stopped: drop what it said. */
  onStopped(source: string): void;
  /** Ask whether to run these plugins; resolves to the answer. */
  ask(plugins: LoadedPlugin[]): Promise<boolean>;
  /** Tell the person something (a plugin that failed, say); null clears. */
  say(message: string | null): void;
  /**
   * The plugins that stopped, or said they're broken (`failures`),
   * changed: offer to restart them.
   */
  onFailures?(): void;
  /** What a command says of how it goes (`work`) changed. */
  onWork?(): void;
  /** Where the caret is, for a panel that follows it. */
  caret(): { uri: string; position: lsp.Position } | null;
  /**
   * A plugin giving semantic tokens started, or says they've changed
   * (`workspace/semanticTokens/refresh`): ask again for the file shown.
   */
  onTokensChanged?(): void;
  /**
   * A repository file's bytes (`vienna/readFile`), by path: its text as
   * it is now if it's open, else as the repository has it; null if
   * there's no such file, or it can't be read. Throws, saying why, for
   * one it won't give (too large): the plugin gets that as the error.
   */
  readFile?(path: string): Promise<Uint8Array | null>;
  /**
   * A file of a plugin in the repository itself, as the repository has
   * it, by its path from the repository's root. Throws, saying why, if it
   * can't be read.
   */
  readPluginFile?(path: string): Promise<Uint8Array>;
  /** The repository's files, by path, any type. */
  listFiles?(): string[];
  /**
   * A `vienna/git/` request (its name after that), from a plugin with the
   * `git` permission; the answer, or an error to say (src/git.ts).
   */
  git?(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Give the person a file to keep: a download, as `name`. */
  saveFile?(name: string, bytes: Uint8Array, type: string): void;
  /** A plugin asks to show a file, maybe selecting a range in it. */
  showDocument(uri: string, range?: lsp.Range, takeFocus?: boolean): boolean;
  /** The panel closed, whatever closed it. */
  onPanelClosed(): void;
  /** The view closed, whatever closed it. */
  onViewClosed(): void;
  /** Escape, in the view: back to the editor. */
  leaveView(): void;
  /** How a view is placed: beside the editor, or in its place. */
  viewLayout(): FrameLayout;
  /**
   * The file types the repository's plugins declare (`languages`), once
   * their plugin.json files are read: before consent, so a repository's
   * files are listed whether or not its plugins run.
   */
  onLanguages?(languages: LanguageSpec[]): void;
  /**
   * Have every file checked: a plugin whose diagnostics are the project's
   * opened its panel or view.
   */
  checkEverything(): void;
  /**
   * Apply a plugin's edits, which are against each file's current text,
   * as one step that Undo takes back.
   */
  applyEdits(edits: Map<string, lsp.TextEdit[]>): void;
  /**
   * What the running plugins offer changed: one started or stopped, or
   * registered a feature (the proxy's capabilities, lsp/proxy.ts).
   */
  onCapabilitiesChanged?(): void;
}

/** The requests of the `git` permission. */
const GIT = "vienna/git/";
/** Those that only look; the rest wait for the person (`git`). */
const GIT_READS = ["head", "refs", "log", "stash/list"];

const REQUEST_TIMEOUT_MS = 3000;
/**
 * A command may take far longer (a long document compiled, to export it).
 * Still limited, so a plugin that never answers can't save ever after.
 */
const COMMAND_TIMEOUT_MS = 10 * 60_000;

export class PluginHost {
  private lastCommand = 0;
  private running: Running[] = [];
  /**
   * Plugins starting (their files downloading, say), not yet running: not
   * started again meanwhile, and stopped if the answer changes.
   */
  private launching = new Set<LoadedPlugin>();
  /** Every plugin the manifest names that loaded, run or not. */
  private loaded: LoadedPlugin[] = [];
  private stopped = false;
  /** Fetches a plugin's files, from its site or the repository. */
  private fetchFile: FetchFile;
  private frames: OpenFrame[] = [];
  /** Aufbau's last report on each file, and the text it is about. */
  private checked = new Map<
    string,
    { diagnostics: lsp.Diagnostic[]; doc: Text }
  >();
  /** The panel or view being opened in Vienna's window, until it's ready. */
  private opening: Record<Place, object | null> = { panel: null, view: null };
  /** The detached ones being opened, by spec. */
  private detaching = new Set<PanelSpec>();
  /** Plugins that stopped, or said they're broken: what to say of each. */
  private failed = new Map<LoadedPlugin, string>();

  constructor(
    /** The repository's key, which consent is recorded under. */
    private repo: string,
    private options: PluginHostOptions,
  ) {
    this.fetchFile = fetcher(repo, async (path) => {
      if (!options.readPluginFile) throw new Error(path);
      return options.readPluginFile(path);
    });
  }

  /** The plugins the manifest names that could be fetched. */
  get plugins(): readonly LoadedPlugin[] {
    return this.loaded;
  }

  isRunning(plugin: LoadedPlugin): boolean {
    return this.running.some((r) => r.loaded === plugin);
  }

  /**
   * Read the manifest, fetch its plugins, ask, and start what's allowed.
   * `folder` is the manifest's, with its slash, if not the root.
   */
  async start(manifest: string, folder = ""): Promise<void> {
    const { plugins, problems } = parseManifest(manifest, {
      repo: this.repo,
      folder,
    });
    for (const problem of problems) this.options.say(problem);
    const results = await Promise.all(
      plugins.map((ref) =>
        load(ref, this.fetchFile).catch((error: unknown) => {
          this.options.say(
            i18n.t('Couldn\'t load the plugin "{name}": {reason}', {
              name: ref.name,
              reason: messageOf(error),
            }),
          );
          return null;
        }),
      ),
    );
    if (this.stopped) return;
    this.loaded = results.filter((p): p is LoadedPlugin => p !== null);
    const languages = this.loaded.flatMap((p) => p.descriptor.languages);
    if (languages.length) this.options.onLanguages?.(languages);
    const unasked = this.loaded.filter(
      (p) => answerFor(this.repo, p.ref.descriptor, p.hash) === null,
    );
    if (unasked.length) {
      const allowed = await this.options.ask(unasked);
      for (const p of unasked)
        recordAnswer(this.repo, p.ref.descriptor, p.hash, allowed);
    }
    for (const plugin of this.loaded)
      if (this.startable(plugin)) await this.launch(plugin);
  }

  /** Wanted, and neither running nor starting already. */
  private startable(plugin: LoadedPlugin): boolean {
    return (
      this.wanted(plugin) &&
      !this.launching.has(plugin) &&
      !this.running.some((r) => r.loaded === plugin)
    );
  }

  /**
   * The plugins that stopped on their own, or said they're broken
   * (`vienna/failed`), and what to say of each: to be restarted, or the
   * news dismissed.
   */
  failures(): Array<{ plugin: LoadedPlugin; text: string }> {
    return [...this.failed].map(([plugin, text]) => ({ plugin, text }));
  }

  /** A plugin broken: said, to be restarted if the person wants. */
  private fail(plugin: LoadedPlugin, text: string): void {
    this.failed.set(plugin, text);
    this.options.onFailures?.();
  }

  /** The news of a plugin's failure, set aside. */
  dismiss(plugin: LoadedPlugin): void {
    if (this.failed.delete(plugin)) this.options.onFailures?.();
  }

  /**
   * Run a plugin afresh: stopped, if it still runs (broken), then started
   * again, in a new worker, as if just allowed.
   */
  async restart(plugin: LoadedPlugin): Promise<void> {
    this.dismiss(plugin);
    const running = this.running.find((r) => r.loaded === plugin);
    if (running) this.halt(running);
    if (this.startable(plugin)) await this.launch(plugin);
  }

  /** Change the answer for these plugins, starting or stopping them. */
  async decide(plugins: LoadedPlugin[], allowed: boolean): Promise<void> {
    // Every answer first: a later decision, made while these start, then
    // holds for all of them.
    for (const plugin of plugins)
      recordAnswer(this.repo, plugin.ref.descriptor, plugin.hash, allowed);
    for (const plugin of plugins) {
      const running = this.running.find((r) => r.loaded === plugin);
      if (!allowed) this.dismiss(plugin);
      if (!allowed && running) this.halt(running);
      // One starting stops itself, seeing the answer changed.
      if (allowed && this.startable(plugin)) await this.launch(plugin);
    }
  }

  private async launch(plugin: LoadedPlugin): Promise<void> {
    this.launching.add(plugin);
    try {
      await this.launched(plugin);
    } finally {
      this.launching.delete(plugin);
    }
  }

  /** Whether a plugin starting should still: allowed, its repository open. */
  private wanted(plugin: LoadedPlugin): boolean {
    return (
      !this.stopped &&
      answerFor(this.repo, plugin.ref.descriptor, plugin.hash) === true
    );
  }

  private async launched(plugin: LoadedPlugin): Promise<void> {
    const { descriptor, ref } = plugin;
    const title = descriptor.title;
    // Stopped, or the repository closed, before its turn came.
    if (!this.wanted(plugin)) return;
    let sandbox: SandboxedPlugin;
    try {
      let downloaded = false;
      const resources = await resourcesFor(
        descriptor.resources,
        ref.descriptor,
        ({ loaded, total }) => {
          downloaded = true;
          this.options.say(
            total === null
              ? i18n.t("Downloading {title}'s files: {loaded}…", {
                  title,
                  loaded: megabytes(loaded),
                })
              : i18n.t("Downloading {title}'s files: {loaded} of {total}…", {
                  title,
                  loaded: megabytes(loaded, false),
                  total: megabytes(total),
                }),
          );
        },
        this.fetchFile,
      );
      if (downloaded) this.options.say(null);
      // Stopped, or the repository closed, while its files came.
      if (!this.wanted(plugin)) return;
      sandbox = await startSandboxed(
        plugin.code,
        descriptor.network,
        title,
        resources,
      );
      if (!this.wanted(plugin)) {
        sandbox.stop();
        return;
      }
    } catch (error) {
      if (this.wanted(plugin))
        this.options.say(
          i18n.t("Couldn't start {title}: {reason}", {
            title,
            reason: messageOf(error),
          }),
        );
      return;
    }
    // Its handlers need the record, which needs the client.
    let running: Running | null = null;
    const client = new LSPClient({
      rootUri: this.options.rootUri,
      initializationOptions: ref.settings ?? undefined,
      timeout: REQUEST_TIMEOUT_MS,
      // Answered in `answering`, and sent from `setSetting`.
      extensions: [{ clientCapabilities: CLIENT_CAPABILITIES }],
      workspace: (client) =>
        new PluginWorkspace(client, this.options.project, (path) =>
          matchesGlobs(path, descriptor.files),
        ),
      notificationHandlers: {
        "textDocument/publishDiagnostics": (_client, params) => {
          if (running)
            this.published(running, params as lsp.PublishDiagnosticsParams);
          return true;
        },
        "window/showMessage": (_client, params) => {
          const message = (params as lsp.ShowMessageParams).message;
          this.options.say(
            i18n.t(
              "{title}: {message}",
              { title, message },
              {
                comment:
                  "A plugin's (or its panel's) name, then what it says or what went wrong.",
              },
            ),
          );
          return true;
        },
        // How a command goes, by the token sent with it.
        "$/progress": (_client, params) => {
          if (running) this.progressed(running, params);
          return true;
        },
        // Running, but broken (its WebAssembly crashed, say): Vienna
        // offers to restart it.
        "vienna/failed": (_client, params) => {
          const message = (params as { message?: unknown } | null)?.message;
          if (running && this.running.includes(running))
            this.fail(
              plugin,
              i18n.t("{title}: {message}", {
                title,
                message: String(message ?? ""),
              }),
            );
          return true;
        },
        "vienna/panel/message": (_client, params) => {
          this.toFrame("panel", running, params);
          return true;
        },
        "vienna/view/message": (_client, params) => {
          this.toFrame("view", running, params);
          return true;
        },
      },
    });
    const record: Running = {
      loaded: plugin,
      sandbox,
      client,
      workspace: client.workspace as PluginWorkspace,
      diagnostics: new Map(),
      commands: new Map(),
      registered: new Map(),
      backend: null as unknown as Backend,
    };
    record.backend = this.backendOf(record);
    running = record;
    sandbox.onFailure = (message) => {
      // Stopped, if it's this one that runs: Vienna offers to restart it.
      if (this.running.includes(record))
        this.fail(
          plugin,
          i18n.t("{title} stopped: {message}", { title, message }),
        );
      this.halt(record);
    };
    this.running.push(record);
    // Running now, not starting: stopped by halt(), and run again afresh.
    this.launching.delete(plugin);
    record.client.connect(this.answering(record, sandbox));
    try {
      await record.client.initializing;
    } catch (error) {
      if (this.running.includes(record))
        this.options.say(
          i18n.t("{title} didn't start: {reason}", {
            title,
            reason: messageOf(error),
          }),
        );
      this.halt(record);
      return;
    }
    // Stopped while it answered.
    if (!this.running.includes(record)) return;
    record.client.sync();
    // What Aufbau has said already, for a plugin that asks.
    for (const uri of this.checked.keys()) this.passOn(record, uri);
    this.options.onCapabilitiesChanged?.();
  }

  /** The running plugins, as servers behind the editor's (lsp/proxy.ts). */
  backends(): Backend[] {
    return this.running
      .filter((r) => r.client.serverCapabilities)
      .map((r) => r.backend);
  }

  /**
   * The running plugin that declares the type of the file at `path`
   * (plugin.json `languages`) and sees it: the file's owner, asked first.
   */
  ownerOf(path: string): Backend | null {
    const dot = path.lastIndexOf(".");
    const extension = dot < 0 ? "" : path.slice(dot).toLowerCase();
    const running = this.running.find(
      (r) =>
        r.client.serverCapabilities &&
        r.loaded.descriptor.languages.some((l) =>
          l.extensions.includes(extension),
        ) &&
        matchesGlobs(path, r.loaded.descriptor.files),
    );
    return running?.backend ?? null;
  }

  /**
   * A running plugin as a server: asked about a file only with the text
   * the editor's client sent (so positions agree); asked for suggestions
   * with its own diagnostics on those lines, as a client would send.
   */
  private backendOf(running: Running): Backend {
    return {
      name: running.loaded.descriptor.title,
      capabilities: () => running.client.serverCapabilities,
      sees: (uri, doc) => {
        running.client.sync();
        const sent = running.workspace.sentDoc(uri);
        return !!sent && (sent === doc || sent.eq(doc));
      },
      request: (method, params) => {
        if (method === "textDocument/codeAction") {
          const asked = params as lsp.CodeActionParams;
          const { start, end } = asked.range;
          const diagnostics = (
            running.diagnostics.get(asked.textDocument.uri) ?? []
          ).filter(
            (d) =>
              d.range.start.line <= end.line &&
              start.line <= d.range.end.line,
          );
          params = { ...asked, context: { ...asked.context, diagnostics } };
        }
        return running.client.request(method, params);
      },
    };
  }

  private published(
    running: Running,
    params: lsp.PublishDiagnosticsParams,
  ): void {
    const file = running.workspace.files.find((f) => f.uri === params.uri);
    // About an older text than the plugin has now: a newer report follows.
    if (params.version != null && file && params.version !== file.version)
      return;
    running.diagnostics.set(params.uri, params.diagnostics);
    this.options.onDiagnostics(
      running.loaded.descriptor.title,
      params.uri,
      params.diagnostics,
      file?.doc ?? null,
    );
  }

  /**
   * The plugin's transport, less the requests it sends Vienna: lsp-client
   * answers those "not implemented", so they're answered here.
   */
  private answering(running: Running, sandbox: SandboxedPlugin): Transport {
    const handlers = new Set<(message: string) => void>();
    sandbox.subscribe((message) => {
      let value: {
        id?: unknown;
        method?: unknown;
        params?: unknown;
        result?: unknown;
        error?: unknown;
      };
      try {
        value = JSON.parse(message);
      } catch {
        return;
      }
      if (value.method === undefined && typeof value.id === "string") {
        running.commands.get(value.id)?.settle(value);
        return;
      }
      if (value.id === undefined || typeof value.method !== "string") {
        for (const handler of handlers) handler(message);
        return;
      }
      let answered = false;
      const reply = (answer: { result: unknown } | { error: unknown }) => {
        answered = true;
        sandbox.send(
          JSON.stringify({ jsonrpc: "2.0", id: value.id, ...answer }),
        );
      };
      try {
        this.request(running, value.method, value.params, reply);
      } catch (error) {
        // A request it got wrong, answered, so it isn't left waiting.
        if (answered) throw error;
        reply({ error: { code: -32603, message: messageOf(error) } });
      }
    });
    return {
      send: (message) => sandbox.send(initializing(message)),
      subscribe: (handler) => handlers.add(handler),
      unsubscribe: (handler) => handlers.delete(handler),
    };
  }

  /** A request from a plugin, answered by `reply`. */
  private request(
    running: Running,
    method: string,
    params: unknown,
    reply: (answer: { result: unknown } | { error: unknown }) => void,
  ): void {
    if (method === "window/showDocument") {
      const show = (params ?? {}) as lsp.ShowDocumentParams;
      const shown =
        !show.external &&
        typeof show.uri === "string" &&
        running.workspace.files.some((f) => f.uri === show.uri) &&
        this.options.showDocument(show.uri, show.selection, show.takeFocus);
      reply({ result: { success: shown } });
    } else if (method === "vienna/listFiles") {
      reply({ result: this.listFiles(running) });
    } else if (method === "vienna/saveFile") {
      reply(this.saveFile(running, params));
    } else if (
      method === "vienna/cache/get" ||
      method === "vienna/cache/put"
    ) {
      this.cache(running, method, params).then(
        (result) => reply({ result }),
        (error) =>
          reply({ error: { code: -32602, message: messageOf(error) } }),
      );
    } else if (method.startsWith(GIT)) {
      this.git(running, method, params).then(
        (result) => reply({ result: result ?? null }),
        (error) =>
          reply({ error: { code: -32603, message: messageOf(error) } }),
      );
    } else if (method === "vienna/readFile") {
      this.readFile(running, params).then(
        (result) => reply({ result }),
        (error) =>
          reply({ error: { code: -32603, message: messageOf(error) } }),
      );
    } else if (
      method === "client/registerCapability" ||
      method === "client/unregisterCapability"
    ) {
      const capabilities = running.client.serverCapabilities;
      if (!capabilities) {
        reply({ error: { code: -32002, message: "Not initialized." } });
        return;
      }
      let problem: string | null = null;
      if (method === "client/registerCapability")
        problem = register(capabilities, running.registered, params);
      else unregister(capabilities, running.registered, params);
      reply(
        problem
          ? { error: { code: -32602, message: problem } }
          : { result: null },
      );
      // Its files' editors, the palette and the outline ask again.
      this.options.onCapabilitiesChanged?.();
    } else if (method === "workspace/semanticTokens/refresh") {
      reply({ result: null });
      this.options.onTokensChanged?.();
    } else if (method === "workspace/applyEdit") {
      const result = this.applyEdit(running, params);
      // The plugin has the text as it now is before the answer: the client
      // sends what sync() makes once `initializing` settles, a moment on.
      void running.client.initializing.then(() => reply({ result }));
    } else if (method === "workspace/configuration") {
      const { items } = (params ?? {}) as {
        items?: Array<{ section?: unknown }>;
      };
      const values = this.settingsOf(running.loaded);
      reply({
        result: (Array.isArray(items) ? items : []).map((item) =>
          section(values, item?.section),
        ),
      });
    } else {
      reply({
        error: { code: -32601, message: `Vienna has no ${method}.` },
      });
    }
  }

  /**
   * A plugin's `workspace/applyEdit`: applied if it may edit, and only
   * against the text it has, which must be the text as it is now.
   */
  private applyEdit(
    running: Running,
    params: unknown,
  ): lsp.ApplyWorkspaceEditResult {
    const { title, permissions } = running.loaded.descriptor;
    if (!permissions.includes("edit"))
      return {
        applied: false,
        failureReason: `${title} may only suggest changes: its plugin.json doesn't ask for "edit".`,
      };
    const edits = editsByUri((params as lsp.ApplyWorkspaceEditParams)?.edit);
    for (const uri of edits.keys()) {
      const sent = running.workspace.files.find((f) => f.uri === uri);
      const file = this.options.project().find((f) => f.uri === uri);
      if (!sent || !file)
        return {
          applied: false,
          failureReason: `${uri} isn't a file it sees.`,
        };
      if (sent.doc !== file.currentDoc()) {
        // Send it the text as it is, for it to try again over.
        running.client.sync();
        return {
          applied: false,
          failureReason: `${file.path} has changed since the plugin was sent it.`,
        };
      }
    }
    if (!edits.size) return { applied: true };
    this.options.applyEdits(edits);
    // Sent before the answer (request()).
    running.client.sync();
    return { applied: true };
  }

  /** A plugin's settings as they stand: chosen, the repository's, or default. */
  settingsOf(plugin: LoadedPlugin): Record<string, unknown> {
    return effective(
      plugin.descriptor.configuration,
      plugin.ref.settings,
      choicesFor(plugin.ref.descriptor),
    );
  }

  /**
   * The plugins with settings to show, for the settings dialog: each
   * setting, its value, and whether it's this person's choice; and those
   * that keep files in this browser (pinned resources, or the `cache`
   * permission), whose files can be cleared there.
   */
  configurable(): Array<{
    plugin: LoadedPlugin;
    specs: ConfigSpec[];
    values: Record<string, unknown>;
    chosen: Record<string, unknown>;
    caches: boolean;
  }> {
    return this.loaded
      .map((plugin) => ({
        plugin,
        specs: plugin.descriptor.configuration.filter(
          (s) => s.kind !== "other",
        ),
        values: this.settingsOf(plugin),
        chosen: choicesFor(plugin.ref.descriptor),
        caches:
          plugin.descriptor.permissions.includes("cache") ||
          plugin.descriptor.resources.length > 0,
      }))
      .filter((p) => p.specs.length || p.caches);
  }

  /**
   * How much a plugin keeps in this browser: what it put there
   * (`vienna/cache/put`), and its pinned resources downloaded.
   */
  async cacheSize(
    plugin: LoadedPlugin,
  ): Promise<{ count: number; bytes: number }> {
    const { count, bytes } = await cachedSize(plugin.ref.descriptor);
    const specs = plugin.descriptor.resources;
    const kept = await keptResources(specs.map((s) => s.sha256));
    let more = 0;
    for (const hash of kept) {
      // Its size as pinned, which the download checked; else measured.
      const size =
        specs.find((s) => s.sha256 === hash)?.size ??
        (await getResource(hash))?.byteLength ??
        0;
      more += size;
    }
    return { count: count + kept.size, bytes: bytes + more };
  }

  /**
   * Forget what a plugin keeps, its pinned resources too (another plugin
   * pinning the same file downloads it again). A running plugin may still
   * hold some of it for this visit; it fetches the rest again when it
   * needs it.
   */
  async clearCache(plugin: LoadedPlugin): Promise<void> {
    await clearCached(plugin.ref.descriptor);
    await deleteResources(plugin.descriptor.resources.map((s) => s.sha256));
  }

  /** A person's choice for a setting (undefined: none), told to the plugin. */
  setSetting(plugin: LoadedPlugin, key: string, value: unknown): void {
    setChoice(plugin.ref.descriptor, key, value);
    const running = this.running.find((r) => r.loaded === plugin);
    if (running?.client.connected)
      running.client.notification("workspace/didChangeConfiguration", {
        settings: this.settingsOf(plugin),
      });
  }

  /** The panels the running plugins offer. */
  panels(): PanelOffer[] {
    return this.offers("panel");
  }

  /** The views the running plugins offer. */
  views(): ViewOffer[] {
    return this.offers("view");
  }

  private offers(place: Place): PanelOffer[] {
    const out = [];
    for (const running of this.running)
      for (const spec of specsOf(running.loaded, place)) {
        const open = this.frames.find((f) => f.spec === spec);
        out.push({
          plugin: running.loaded,
          spec,
          open: !!open && !open.window,
          detached: !!open?.window,
        });
      }
    return out;
  }

  /** The panel or view open in Vienna's window, if any. */
  private docked(place: Place): OpenFrame | null {
    return this.frames.find((f) => f.place === place && !f.window) ?? null;
  }

  /** Show a plugin's panel in `parent`, closing the one there was. */
  openPanel(
    plugin: LoadedPlugin,
    spec: PanelSpec,
    parent: HTMLElement,
  ): Promise<void> {
    return this.openFrame("panel", plugin, spec, parent);
  }

  /** Open a plugin's view in `parent`, closing the one there was. */
  openView(
    plugin: LoadedPlugin,
    spec: ViewSpec,
    parent: HTMLElement,
  ): Promise<void> {
    return this.openFrame("view", plugin, spec, parent);
  }

  /**
   * Move the panel or view open in Vienna's window to `window`, opened
   * for it, into `parent` there. It starts again there: its frame can't
   * be moved whole, so the plugin is told it closed, then opened.
   */
  async detach(
    place: Place,
    window: Window,
    parent: HTMLElement,
  ): Promise<void> {
    const open = this.docked(place);
    if (!open) {
      window.close();
      return;
    }
    this.closeFrame(open, true);
    await this.openFrame(
      place,
      open.running.loaded,
      open.spec,
      parent,
      window,
    );
  }

  /** Close a detached panel or view, and its window. */
  closeDetached(spec: PanelSpec): void {
    const open = this.frames.find((f) => f.spec === spec && f.window);
    if (open) this.closeFrame(open, true);
  }

  /** Bring a detached panel or view's window to the front. */
  focusDetached(spec: PanelSpec): void {
    this.frames.find((f) => f.spec === spec)?.window?.focus();
  }

  /** Close every detached window: Vienna's is going. */
  closeAllDetached(): void {
    for (const open of this.frames.filter((f) => f.window))
      this.closeFrame(open, false);
  }

  private async openFrame(
    place: Place,
    plugin: LoadedPlugin,
    spec: PanelSpec,
    parent: HTMLElement,
    window: Window | null = null,
  ): Promise<void> {
    const closed = () => {
      if (window) window.close();
      else if (place === "panel") this.options.onPanelClosed();
      else this.options.onViewClosed();
    };
    const running = this.running.find((r) => r.loaded === plugin);
    const code = codeOf(plugin, place).get(spec.id);
    const elsewhere = this.frames.find((f) => f.spec === spec);
    if (!running || code === undefined || this.detaching.has(spec)) {
      if (!window) this.closeDocked(place, false);
      closed();
      return;
    }
    // Open once: from where it was, it comes here.
    if (elsewhere) this.closeFrame(elsewhere, false);
    const token = {};
    if (window) this.detaching.add(spec);
    else {
      this.closeDocked(place, false);
      this.opening[place] = token;
    }
    const ready = () =>
      window ? this.detaching.has(spec) : this.opening[place] === token;
    const done = () => {
      if (window) this.detaching.delete(spec);
      else if (this.opening[place] === token) this.opening[place] = null;
    };
    const title = plugin.descriptor.title;
    let frame: PanelFrame;
    try {
      frame = await openPanelFrame(
        parent,
        code,
        plugin.descriptor.network,
        i18n.t(
          "{panel} ({title} plugin)",
          { panel: spec.title, title },
          {
            comment: "A panel's title, then the plugin's name.",
          },
        ),
        this.layoutFor(place, window),
      );
    } catch (error) {
      this.options.say(
        i18n.t("Couldn't open {title}: {reason}", {
          title: spec.title,
          reason: messageOf(error),
        }),
      );
      if (ready()) closed();
      done();
      return;
    }
    if (!ready() || !this.running.includes(running) || window?.closed) {
      frame.close();
      if (ready()) closed();
      done();
      return;
    }
    done();
    const stopTheme = onThemeChange(() => frame.setTheme(currentTheme()));
    // A window closed by the person closes what's in it.
    const watch = window
      ? setInterval(() => {
          if (window.closed) this.closeFrame(open, false);
        }, 500)
      : 0;
    const open: OpenFrame = {
      place,
      running,
      spec,
      frame,
      window,
      stop: () => {
        stopTheme();
        clearInterval(watch);
      },
    };
    this.frames.push(open);
    frame.onMessage = (message) =>
      running.client.notification(`vienna/${place}/message`, {
        [place]: spec.id,
        message,
      });
    frame.onFailure = (message) =>
      this.options.say(
        i18n.t(
          "{title}: {message}",
          { title: spec.title, message },
          {
            comment:
              "A plugin's (or its panel's) name, then what it says or what went wrong.",
          },
        ),
      );
    if (place === "view" && !window)
      frame.onEscape = () => this.options.leaveView();
    running.client.notification(`vienna/${place}/didOpen`, {
      [place]: spec.id,
    });
    if (diagnosticsAsked(running) === "project")
      this.options.checkEverything();
    const caret = this.options.caret();
    if (caret) this.caretTo(running, caret.uri, caret.position);
  }

  private layoutFor(place: Place, window: Window | null): FrameLayout {
    if (window) return { split: false, detached: true };
    return place === "view" ? this.options.viewLayout() : { split: false };
  }

  /** Close the panel on screen, if any. */
  closePanel(tell = true): void {
    this.closeDocked("panel", tell);
  }

  /** Tell the open view how it's placed now. */
  setViewLayout(layout: FrameLayout): void {
    this.docked("view")?.frame.setLayout(layout);
  }

  /** Close the view, if one is open. */
  closeView(tell = true): void {
    this.closeDocked("view", tell);
  }

  private closeDocked(place: Place, tell: boolean): void {
    this.opening[place] = null;
    const open = this.docked(place);
    if (open) this.closeFrame(open, tell);
  }

  /**
   * Close a frame and tell its plugin; `tell`, say so to Vienna (or close
   * its window).
   */
  private closeFrame(open: OpenFrame, tell: boolean): void {
    if (!this.frames.includes(open)) return;
    this.frames = this.frames.filter((f) => f !== open);
    open.stop();
    open.frame.close();
    if (open.running.client.connected)
      open.running.client.notification(`vienna/${open.place}/didClose`, {
        [open.place]: open.spec.id,
      });
    if (open.window) open.window.close();
    else if (tell && open.place === "panel") this.options.onPanelClosed();
    else if (tell) this.options.onViewClosed();
  }

  /** A message from a plugin, for its panel or view if it is open. */
  private toFrame(place: Place, running: Running | null, params: unknown) {
    const { [place]: id, message } = (params ?? {}) as Record<
      string,
      unknown
    >;
    for (const open of this.frames)
      if (
        open.place === place &&
        open.running === running &&
        open.spec.id === id
      )
        open.frame.post(message ?? null);
  }

  /**
   * The caret moved: tell each plugin with a panel or view open, once it
   * has the text the position is in.
   */
  caret(uri: string, position: lsp.Position): void {
    for (const running of new Set(this.frames.map((f) => f.running)))
      this.caretTo(running, uri, position);
  }
  private caretTo(
    running: Running,
    uri: string,
    position: lsp.Position,
  ): void {
    running.client.sync();
    const file = running.workspace.files.find((f) => f.uri === uri);
    running.client.notification("vienna/caret", {
      textDocument: { uri, version: file?.version ?? null },
      position,
    } satisfies FromVienna["vienna/caret"]);
  }

  /**
   * Aufbau reported on a file, about the text `doc`: pass it on to the
   * plugins that ask (`vienna/diagnostics`).
   */
  aufbauDiagnostics(
    uri: string,
    diagnostics: lsp.Diagnostic[],
    doc: Text,
  ): void {
    this.checked.set(uri, { diagnostics, doc });
    for (const running of this.running) this.passOn(running, uri);
  }

  /**
   * Aufbau's report on a file, to one plugin if it asks and sees the file:
   * with the plugin's version of the text it is about, or null if the
   * plugin has another text by now (a newer report will follow).
   */
  private passOn(running: Running, uri: string): void {
    const report = this.checked.get(uri);
    if (!report || !diagnosticsAsked(running)) return;
    // The checker may have been sent the text without the plugins (the
    // editor's client syncs on its own): send it now, so the plugin has
    // the text the report is about, unless it has changed since.
    running.client.sync();
    const file = running.workspace.files.find((f) => f.uri === uri);
    if (!file) return;
    running.client.notification("vienna/diagnostics", {
      textDocument: {
        uri,
        version: file.doc === report.doc ? file.version : null,
      },
      diagnostics: report.diagnostics,
    } satisfies FromVienna["vienna/diagnostics"]);
  }

  /** Send every running plugin the files' text as it is now. */
  sync(): void {
    for (const running of this.running) running.client.sync();
  }

  /**
   * `vienna/listFiles`: the files the plugin sees (its `files` globs), any
   * type, by URI: names only, each read on request (`vienna/readFile`).
   */
  private listFiles(running: Running): string[] {
    const files = running.loaded.descriptor.files;
    return (this.options.listFiles?.() ?? [])
      .filter((path) => matchesGlobs(path, files))
      .map((path) => this.options.rootUri + encodePath(path));
  }

  /**
   * `vienna/saveFile { name, base64, type? }`: a file for the person to
   * keep (an exported PDF), downloaded as `name`. Only while a command
   * they ran from the palette is under way, so a plugin can't start
   * downloads of its own accord.
   */
  private saveFile(
    running: Running,
    params: unknown,
  ):
    | { result: { saved: true } }
    | { error: { code: number; message: string } } {
    const { name, base64, type } = (params ?? {}) as Record<string, unknown>;
    if (!running.commands.size)
      return {
        error: {
          code: -32600,
          message: "A plugin saves a file only for a command you ran.",
        },
      };
    if (typeof name !== "string" || typeof base64 !== "string")
      return {
        error: {
          code: -32602,
          message: "vienna/saveFile wants a name and base64.",
        },
      };
    // A file's name, never a path.
    const base = name.split(/[\\/]/).pop()?.trim() || "download";
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(base64, "vienna/saveFile");
    } catch (error) {
      return { error: { code: -32602, message: messageOf(error) } };
    }
    this.options.saveFile?.(
      base,
      bytes,
      typeof type === "string" ? type : "application/octet-stream",
    );
    return { result: { saved: true } };
  }

  /**
   * `vienna/readFile { uri }`: a file the plugin sees (its `files` globs),
   * any type, as `{ base64 }`; null if there's no such file; an error,
   * saying why, for one Vienna won't give.
   */
  private async readFile(
    running: Running,
    params: unknown,
  ): Promise<{ base64: string } | null> {
    const uri = (params as { uri?: unknown } | null)?.uri;
    const root = this.options.rootUri;
    if (typeof uri !== "string" || !uri.startsWith(root))
      throw new Error("vienna/readFile wants the uri of a repository file.");
    const path = uri
      .slice(root.length)
      .split("/")
      .map(decodeURIComponent)
      .join("/");
    if (!matchesGlobs(path, running.loaded.descriptor.files))
      throw new Error(`${path} isn't one of the files the plugin sees.`);
    const bytes = await this.options.readFile?.(path);
    return bytes ? { base64: toBase64(bytes) } : null;
  }

  /**
   * `vienna/cache/get { key }`, answered `{ base64 }` or null, and
   * `vienna/cache/put { key, base64 }`: what a plugin keeps between
   * visits, its sandbox having no storage of its own (packages it
   * fetched, say), if it asks for the `cache` permission. Each plugin has
   * its own, by its plugin.json's URL (so every repository using it shares
   * it, unless it's in the repository itself), and names what it keeps; a key should name fixed contents (a
   * version in it), since nothing is invalidated.
   */
  private async cache(
    running: Running,
    method: string,
    params: unknown,
  ): Promise<{ base64: string } | null> {
    const { key, base64 } = (params ?? {}) as Record<string, unknown>;
    if (!running.loaded.descriptor.permissions.includes("cache"))
      throw new Error(
        `${running.loaded.descriptor.title} keeps nothing: its plugin.json doesn't ask for the "cache" permission.`,
      );
    if (typeof key !== "string" || !key || key.length > MAX_CACHE_KEY)
      throw new Error(
        `${method} wants a key, at most ${MAX_CACHE_KEY} long.`,
      );
    const plugin = running.loaded.ref.descriptor;
    if (method === "vienna/cache/get") {
      const bytes = await getCached(plugin, key);
      return bytes ? { base64: toBase64(bytes) } : null;
    }
    if (typeof base64 !== "string")
      throw new Error("vienna/cache/put wants base64.");
    const tooMuch = `vienna/cache/put keeps at most ${MAX_CACHED / 2 ** 20} MB under a key.`;
    // Refused before it's decoded if too long to be that, and after if it
    // is (a byte over, say).
    if (base64.length > 4 * Math.ceil(MAX_CACHED / 3))
      throw new Error(tooMuch);
    const bytes = fromBase64(base64, method);
    if (bytes.length > MAX_CACHED) throw new Error(tooMuch);
    await putCached(plugin, key, bytes);
    return null;
  }

  /**
   * `vienna/git/…`, for a plugin with the `git` permission. What moves the
   * person or their edits is for while they use it: its panel or view
   * open, or a command of its run.
   */
  private async git(
    running: Running,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const { title, permissions } = running.loaded.descriptor;
    const name = method.slice(GIT.length);
    if (!permissions.includes("git"))
      throw new Error(
        `${title} can't use git: its plugin.json doesn't ask for the "git" permission.`,
      );
    if (
      !GIT_READS.includes(name) &&
      !running.commands.size &&
      !this.frames.some((f) => f.running === running)
    )
      throw new Error(
        `${method} is only for while the plugin's panel is open, or a command you ran.`,
      );
    if (!this.options.git) throw new Error(`Vienna has no ${method}.`);
    return this.options.git(name, (params ?? {}) as Record<string, unknown>);
  }

  /** What `vienna/git/head` answers changed: tell the plugins that ask. */
  gitChanged(): void {
    for (const running of this.running)
      if (
        running.loaded.descriptor.permissions.includes("git") &&
        running.client.connected
      )
        running.client.notification("vienna/git/didChange", {});
  }

  /** The running plugins' commands, for the palette. */
  commands(): Array<{ source: string; command: string; run: () => void }> {
    const out = [];
    for (const running of this.running) {
      const provider =
        running.client.serverCapabilities?.executeCommandProvider;
      for (const command of provider?.commands ?? []) {
        out.push({
          source: running.loaded.descriptor.title,
          command,
          run: () => {
            // On the text as it is now, as code actions are asked.
            running.client.sync();
            this.execute(running, command).catch((error: unknown) =>
              this.options.say(
                i18n.t(
                  "{title}: {message}",
                  {
                    title: running.loaded.descriptor.title,
                    message: messageOf(error),
                  },
                  {
                    comment:
                      "A plugin's (or its panel's) name, then what it says or what went wrong.",
                  },
                ),
              ),
            );
          },
        });
      }
    }
    return out;
  }

  /**
   * Ask a plugin to run a command: not by its client, whose requests all
   * have the one time limit. Its ids are strings, the client's numbers.
   */
  private async execute(running: Running, command: string): Promise<void> {
    // After what the client has to send first (the text, just synced).
    await running.client.initializing;
    const id = `command-${++this.lastCommand}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        running.commands.set(id, {
          settle: ({ error }) => (error ? reject(error) : resolve()),
          progress: null,
        });
        timer = setTimeout(
          () => reject(new Error("Request timed out")),
          COMMAND_TIMEOUT_MS,
        );
        running.sandbox.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "workspace/executeCommand",
            params: { command, arguments: [], workDoneToken: id },
          }),
        );
      });
    } finally {
      clearTimeout(timer);
      // Its progress goes with it, ended or not.
      const said = running.commands.get(id)?.progress;
      running.commands.delete(id);
      if (said) this.options.onWork?.();
    }
  }

  /**
   * `$/progress { token, value }`: how a command goes, LSP's way, the token
   * the command's `workDoneToken`. One that's answered has none.
   */
  private progressed(running: Running, params: unknown): void {
    const { token, value } = (params ?? {}) as {
      token?: unknown;
      value?: Partial<
        | lsp.WorkDoneProgressBegin
        | lsp.WorkDoneProgressReport
        | lsp.WorkDoneProgressEnd
      > | null;
    };
    const command = running.commands.get(String(token));
    if (!command || !value) return;
    if (value.kind === "begin")
      command.progress = {
        kind: "begin",
        title: String(value.title ?? ""),
        ...told(value),
      };
    // What a report leaves out stays as it was.
    else if (value.kind === "report" && command.progress)
      command.progress = { ...command.progress, ...told(value) };
    else if (value.kind === "end") command.progress = null;
    else return;
    this.options.onWork?.();
  }

  /** How the command last run, of those that say, goes. */
  work(): Progress | null {
    const last = this.running
      .flatMap((running) =>
        [...running.commands.values()].map(({ progress }) => ({
          plugin: running.loaded.descriptor.title,
          progress,
        })),
      )
      .filter(({ progress }) => progress)
      .at(-1);
    if (!last?.progress) return null;
    const { title, message, percentage } = last.progress;
    const label = i18n.t(
      "{title}: {message}",
      {
        title: last.plugin,
        message: [title, message].filter(Boolean).join(" "),
      },
      {
        comment:
          "A plugin's (or its panel's) name, then what it says or what went wrong.",
      },
    );
    return percentage === undefined
      ? { label }
      : { label, done: percentage, total: 100, percent: true };
  }

  private halt(running: Running): void {
    if (!this.running.includes(running)) return;
    for (const open of this.frames.filter((f) => f.running === running))
      this.closeFrame(open, true);
    this.running = this.running.filter((r) => r !== running);
    // Its commands end with it: that it stopped is said already.
    for (const command of [...running.commands.values()]) command.settle({});
    const { client, sandbox } = running;
    if (client.connected) {
      client.request("shutdown", null).then(
        () => {
          client.notification("exit", null);
          client.disconnect();
          sandbox.stop();
        },
        () => {
          client.disconnect();
          sandbox.stop();
        },
      );
    } else sandbox.stop();
    this.options.onStopped(running.loaded.descriptor.title);
    if (running.loaded.descriptor.languages.length)
      this.options.onCapabilitiesChanged?.();
  }

  /** Stop every plugin: the repository is closing. */
  stop(): void {
    this.stopped = true;
    for (const running of [...this.running]) this.halt(running);
  }
}

/** Fetch a plugin's plugin.json and code. */
async function load(
  ref: PluginRef,
  fetchFile: FetchFile,
): Promise<LoadedPlugin> {
  const response = await fetchFile(ref.descriptor);
  if (!response.ok)
    throw new Error(
      i18n.t("{url} answered {status}.", {
        url: ref.descriptor,
        status: response.status,
      }),
    );
  const descriptorText = await response.text();
  const descriptor = parseDescriptor(descriptorText, ref.name);
  const main = new URL(descriptor.main, ref.descriptor).href;
  const code = await fetchFile(main);
  if (!code.ok)
    throw new Error(
      i18n.t("{url} answered {status}.", { url: main, status: code.status }),
    );
  const codeText = await code.text();
  const scripts = async (specs: readonly PanelSpec[]) => {
    const out = new Map<string, string>();
    for (const spec of specs) {
      const url = new URL(spec.main, ref.descriptor).href;
      const response = await fetchFile(url);
      if (!response.ok)
        throw new Error(
          i18n.t("{url} answered {status}.", {
            url,
            status: response.status,
          }),
        );
      out.set(spec.id, await response.text());
    }
    return out;
  };
  const panelCode = await scripts(descriptor.panels);
  const viewCode = await scripts(descriptor.views);
  return {
    ref,
    descriptor,
    code: codeText,
    panelCode,
    viewCode,
    // Consent covers every script the plugin runs.
    hash: await codeHash(
      descriptorText,
      [codeText, ...panelCode.values(), ...viewCode.values()].join("\0"),
    ),
  };
}

/**
 * What Aufbau's diagnostics a plugin asks for (`vienna/diagnostics`): as
 * files are checked (true), or every file's once its panel or view opens
 * ("project").
 */
function diagnosticsAsked(running: Running): true | "project" | null {
  const experimental = running.client.serverCapabilities?.experimental as
    | { vienna?: { diagnostics?: unknown } }
    | undefined;
  const asked = experimental?.vienna?.diagnostics;
  return asked === true || asked === "project" ? asked : null;
}

const specsOf = (plugin: LoadedPlugin, place: Place) =>
  place === "panel" ? plugin.descriptor.panels : plugin.descriptor.views;

const codeOf = (plugin: LoadedPlugin, place: Place) =>
  place === "panel" ? plugin.panelCode : plugin.viewCode;

/**
 * What a plugin's client says it can do, beyond lsp-client's own: answer
 * `workspace/configuration`, take features registered later, plain text
 * for completions' documentation, semantic tokens whole.
 */
const CLIENT_CAPABILITIES: lsp.ClientCapabilities = {
  workspace: {
    configuration: true,
    didChangeConfiguration: { dynamicRegistration: false },
    semanticTokens: { refreshSupport: true },
    ...registerable("workspace/"),
  },
  textDocument: {
    ...registerable("textDocument/"),
    completion: {
      completionItem: {
        snippetSupport: false,
        documentationFormat: ["plaintext"],
      },
      contextSupport: true,
    },
    semanticTokens: {
      requests: { full: true },
      tokenTypes: [],
      tokenModifiers: [],
      formats: ["relative"],
      multilineTokenSupport: false,
      overlappingTokenSupport: false,
    },
  },
};

/**
 * `initialize`, as a plugin should have it: with the person's language
 * (`locale`), which lsp-client doesn't send, for a plugin to speak it too,
 * if it can; and with CLIENT_CAPABILITIES' lists as they are. lsp-client
 * merges a list with its own as if both were objects, by index
 * (`documentationFormat` comes out `{"0": "plaintext", "1": "plaintext"}`),
 * which a server that reads LSP strictly (TexLab) refuses.
 */
export function initializing(message: string): string {
  if (!message.includes('"initialize"')) return message;
  const value = JSON.parse(message);
  if (value.method !== "initialize") return message;
  value.params = { ...value.params, locale: i18n.locale };
  if (value.params.capabilities)
    listsOf(CLIENT_CAPABILITIES, value.params.capabilities);
  return JSON.stringify(value);
}

/** `into`'s values where `from` has a list: `from`'s list. */
function listsOf(from: object, into: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(from)) {
    if (Array.isArray(value)) into[key] = value;
    else if (value && typeof value === "object") {
      const inner = into[key];
      if (inner && typeof inner === "object" && !Array.isArray(inner))
        listsOf(value, inner as Record<string, unknown>);
    }
  }
}

/** What a plugin's progress gives of a message and a percentage. */
function told(value: { message?: unknown; percentage?: unknown }): {
  message?: string;
  percentage?: number;
} {
  const { message, percentage } = value;
  return {
    ...(typeof message === "string" && { message }),
    ...(typeof percentage === "number" &&
      Number.isFinite(percentage) && {
        percentage: Math.round(Math.min(100, Math.max(0, percentage))),
      }),
  };
}

/**
 * The features under `prefix` a plugin may offer later (registration.ts),
 * as client capabilities.
 */
function registerable(prefix: string): Record<string, object> {
  return Object.fromEntries(
    Object.keys(REGISTERABLE)
      .filter((method) => method.startsWith(prefix))
      .map((method) => [
        method.slice(prefix.length),
        { dynamicRegistration: true },
      ]),
  );
}
