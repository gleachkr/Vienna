// The editor's one language server: Aufbau's and the running plugins'
// together, behind the transport the editor's client connects to. The
// client speaks to one server, as @codemirror/lsp-client expects (one per
// editor), and every feature it has (hover, completion, go to definition,
// rename, …) works in every file, answered by whichever servers have it.
//
// Aufbau's server is behind it as it was before: what the client sends
// goes to it unchanged (its files' sync, its own requests), and what it
// sends back comes through unchanged, unless a request about a file is
// one the proxy shares out. Those, by kind (POLICY):
//
// - all: everyone's answers together (completion, hover, references,
//   suggestions), merged by merge.ts;
// - first: the first useful answer, the file's owner asked first (go to
//   definition and the like, highlights, the outline, signature help,
//   highlighting);
// - owner: the file's owner alone (rename, formatting): an untrusted
//   plugin doesn't rename in a proof, and two renamers would collide.
//
// Names across the files (`workspace/symbol`), about no one file, are
// everyone's who offers them, joined.
//
// A completion item resolved (`completionItem/resolve`: its documentation
// fetched when it's chosen) is asked of the server that gave it, with the
// item as that server gave it: the items shared out are tagged
// (`data.viennaCompletion`), and the last list's kept. What it adds
// (documentation, detail) goes into the item as the client has it.
//
// A file's owner is Aufbau for a theory or proof file, the plugin that
// declares its type (plugin.json `languages`) for another; the other
// plugins that see the file are asked after. A server is asked only for
// what it offers, and a plugin only when it has the file with the text
// the client sent
// (not while Aufbau is shown a probe, say), so positions mean the same.
// Only Aufbau's files' sync goes to Aufbau: the plugins mirror the files
// themselves (plugins/workspace.ts). Diagnostics don't pass through here:
// each server's go to Vienna's store, against the text it had.
//
// Where only Aufbau is asked, its request and answer pass through as they
// are. Answers put together wait for Aufbau however long it takes (a
// search can take a while), but not on a slow plugin once there's
// something to show: past PATIENCE_MS, and Aufbau's answer, it's left out.

import type { Transport } from "@codemirror/lsp-client";
import type { Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";
import {
  asLocations,
  type CompletionOrigin,
  joinLocations,
  mergeCapabilities,
  mergeCompletions,
  mergeHovers,
  remapTokens,
  type SourcedCompletions,
  tokensLegendOf,
} from "./merge";

/** A server behind the proxy, besides Aufbau's: a running plugin. */
export interface Backend {
  /** Its name, shown beside what it suggests. */
  readonly name: string;
  /** What it offers, once it's started. */
  capabilities(): lsp.ServerCapabilities | null;
  /** Whether it has `uri` with the text `doc` (brought up to date first). */
  sees(uri: string, doc: Text): boolean;
  request(method: string, params: unknown): Promise<unknown>;
}

export interface ProxyOptions {
  /** Whether a file is Aufbau's: a theory or a proof file. */
  isAufbaus(uri: string): boolean;
  /** A file's text as the editor's client last sent it (or would). */
  sentDoc(uri: string): Text | null;
  /** The running plugins. */
  plugins(): readonly Backend[];
  /** The plugin that declares the type of this file, if any. */
  ownerOf(uri: string): Backend | null;
  /**
   * How long, in milliseconds, answers put together wait on a slow plugin
   * once another's is in (PATIENCE_MS by default).
   */
  patience?: number;
}

/**
 * How long answers put together wait on a slow plugin: a merged hover or
 * completion isn't held up past this by one plugin when another has
 * answered. Aufbau is always waited for (a search can take a while), and
 * a plugin is until Aufbau has answered.
 */
export const PATIENCE_MS = 1000;

type Kind = "all" | "first" | "owner";

/** The requests shared out, their kind and the capability that offers them. */
const POLICY: Record<string, [Kind, keyof lsp.ServerCapabilities]> = {
  "textDocument/completion": ["all", "completionProvider"],
  "textDocument/hover": ["all", "hoverProvider"],
  "textDocument/references": ["all", "referencesProvider"],
  "textDocument/codeAction": ["all", "codeActionProvider"],
  "textDocument/definition": ["first", "definitionProvider"],
  "textDocument/declaration": ["first", "declarationProvider"],
  "textDocument/typeDefinition": ["first", "typeDefinitionProvider"],
  "textDocument/implementation": ["first", "implementationProvider"],
  "textDocument/documentHighlight": ["first", "documentHighlightProvider"],
  "textDocument/documentSymbol": ["first", "documentSymbolProvider"],
  "textDocument/signatureHelp": ["first", "signatureHelpProvider"],
  "textDocument/semanticTokens/full": ["first", "semanticTokensProvider"],
  "textDocument/selectionRange": ["first", "selectionRangeProvider"],
  "textDocument/documentLink": ["first", "documentLinkProvider"],
  "textDocument/foldingRange": ["first", "foldingRangeProvider"],
  "textDocument/rename": ["owner", "renameProvider"],
  "textDocument/prepareRename": ["owner", "renameProvider"],
  "textDocument/formatting": ["owner", "documentFormattingProvider"],
  "textDocument/rangeFormatting": [
    "owner",
    "documentRangeFormattingProvider",
  ],
};

/** The notifications that carry a file's text: Aufbau's files' only. */
const SYNC = new Set([
  "textDocument/didOpen",
  "textDocument/didChange",
  "textDocument/didClose",
  "textDocument/didSave",
]);

interface Message {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: {
    textDocument?: { uri?: string };
    position?: lsp.Position;
    context?: lsp.CompletionContext;
  };
  result?: unknown;
  error?: unknown;
}

/** One server's answer: its result, or why it gave none. */
type Answer = { ok: true; result: unknown } | { ok: false; error: unknown };

/** Who's asked: Aufbau (null) or a plugin. */
type Asked = Backend | null;

const empty = (result: unknown) =>
  result == null || (Array.isArray(result) && !result.length);

/**
 * The servers' answers, each in its place, as many as come in time:
 * everyone's, or, once `patience` has passed and someone has answered
 * usefully, Aufbau's (if asked) and whichever plugins' are in (undefined
 * for the rest).
 */
function gather<T>(
  asked: readonly Asked[],
  answers: readonly Promise<T>[],
  patience: number,
  useful: (answer: T) => boolean,
): Promise<Array<T | undefined>> {
  return new Promise((resolve) => {
    const got: Array<T | undefined> = asked.map(() => undefined);
    let pending = answers.length;
    let aufbauPending = asked.includes(null);
    let someIn = false;
    let late = false;
    let done = false;
    const settle = () => {
      if (done) return;
      if (pending && !(late && someIn && !aufbauPending)) return;
      done = true;
      clearTimeout(timer);
      resolve(got);
    };
    const timer = setTimeout(() => {
      late = true;
      settle();
    }, patience);
    answers.forEach((answer, i) => {
      void answer.then((value) => {
        if (done) return;
        got[i] = value;
        pending--;
        if (useful(value)) someIn = true;
        if (asked[i] === null) aufbauPending = false;
        settle();
      });
    });
    settle();
  });
}

export class LanguageProxy implements Transport {
  private handlers = new Set<(message: string) => void>();
  /** Requests of the client's put to Aufbau for the proxy, by id. */
  private waiting = new Map<number | string, (answer: Answer) => void>();
  /** The id of the client's `initialize`, until Aufbau answers it. */
  private initializeId: number | string | null = null;
  /** What Aufbau offers, once it has said. */
  private aufbau: lsp.ServerCapabilities | null = null;
  /** Whose each item of the last completion list shared out was. */
  private lastCompletion: {
    /** Its number, in its items' tags. */
    serial: number;
    uri: string;
    position: lsp.Position;
    sources: (string | null)[];
    /** Its items as the client has them, tagged. */
    items: lsp.CompletionItem[];
    /** As each server gave them. */
    origins: CompletionOrigin<Asked>[];
  } | null = null;
  private completions = 0;

  constructor(
    /** Aufbau's server. */
    private server: Transport,
    private options: ProxyOptions,
  ) {
    server.subscribe((message) => this.fromAufbau(message));
  }

  // ------------------------------------------------------------ transport

  send(message: string): void {
    let value: Message;
    try {
      value = JSON.parse(message);
    } catch {
      this.server.send(message);
      return;
    }
    const uri = value.params?.textDocument?.uri;
    if (value.method && SYNC.has(value.method)) {
      if (uri && this.options.isAufbaus(uri)) this.server.send(message);
      return;
    }
    if (value.method === "initialize") this.initializeId = value.id ?? null;
    if (value.method === "workspace/symbol" && value.id !== undefined) {
      this.symbols(value, message);
      return;
    }
    if (value.method === "completionItem/resolve" && value.id !== undefined) {
      void this.resolveCompletion(value, message);
      return;
    }
    // A selection to format, where the file's server formats only whole
    // files: the whole file, as Shift-Alt-F has it.
    if (
      value.method === "textDocument/rangeFormatting" &&
      uri &&
      !this.askedFor(uri, value).length
    ) {
      const { range: _, ...params } = value.params as { range: unknown };
      value = { ...value, method: "textDocument/formatting", params };
      message = JSON.stringify(value);
    }
    const policy = value.method ? POLICY[value.method] : undefined;
    if (!policy || value.id === undefined || !uri) {
      this.server.send(message);
      return;
    }
    const asked = this.askedFor(uri, value);
    // A renamer that doesn't check first: the client's own check (the
    // word at the caret), as LSP has it.
    if (value.method === "textDocument/prepareRename" && asked.length) {
      const by = asked[0] as Asked;
      const rename = (by === null ? this.aufbau : by.capabilities())
        ?.renameProvider;
      if (!(typeof rename === "object" && rename.prepareProvider)) {
        this.answer(value.id, {
          ok: true,
          result: { defaultBehavior: true },
        });
        return;
      }
    }
    // Aufbau's alone: as before, untouched.
    if (asked.length === 1 && asked[0] === null) {
      this.server.send(message);
      return;
    }
    void this.share(policy[0], value, message, uri, asked).then(
      (answer) => this.answer(value.id as number | string, answer),
      (error) =>
        this.answer(value.id as number | string, {
          ok: false,
          error: { code: -32603, message: String(error) },
        }),
    );
  }

  subscribe(handler: (message: string) => void): void {
    this.handlers.add(handler);
  }

  unsubscribe(handler: (message: string) => void): void {
    this.handlers.delete(handler);
  }

  private emit(value: unknown): void {
    const message = JSON.stringify(value);
    for (const handler of this.handlers) handler(message);
  }

  private answer(id: number | string, answer: Answer): void {
    this.emit(
      answer.ok
        ? { jsonrpc: "2.0", id, result: answer.result }
        : { jsonrpc: "2.0", id, error: answer.error },
    );
  }

  private fromAufbau(message: string): void {
    if (!this.waiting.size && this.initializeId === null) {
      for (const handler of this.handlers) handler(message);
      return;
    }
    let value: Message;
    try {
      value = JSON.parse(message);
    } catch {
      for (const handler of this.handlers) handler(message);
      return;
    }
    const isAnswer = value.id !== undefined && !value.method;
    const waiting = isAnswer ? this.waiting.get(value.id as number) : null;
    if (waiting) {
      this.waiting.delete(value.id as number);
      waiting(
        value.error
          ? { ok: false, error: value.error }
          : { ok: true, result: value.result },
      );
      return;
    }
    if (isAnswer && value.id === this.initializeId) {
      this.initializeId = null;
      const result = value.result as lsp.InitializeResult | undefined;
      if (result?.capabilities) {
        this.aufbau = result.capabilities;
        this.emit({
          ...value,
          result: { ...result, capabilities: this.capabilities() },
        });
        return;
      }
    }
    for (const handler of this.handlers) handler(message);
  }

  private get patience(): number {
    return this.options.patience ?? PATIENCE_MS;
  }

  // ---------------------------------------------------------------- what's on

  /**
   * What the servers offer together, for the client: Aufbau's, with the
   * plugins' features (merge.ts). Changes as plugins start and stop.
   */
  capabilities(): lsp.ServerCapabilities {
    return mergeCapabilities(
      this.aufbau ?? {},
      this.options
        .plugins()
        .map((p) => p.capabilities())
        .filter((c) => c !== null),
    );
  }

  /** Whether any server offers this feature for this file. */
  offers(uri: string, capability: keyof lsp.ServerCapabilities): boolean {
    if (this.options.isAufbaus(uri) && this.aufbau?.[capability]) return true;
    const doc = this.options.sentDoc(uri);
    return (
      !!doc &&
      this.options
        .plugins()
        .some((p) => p.capabilities()?.[capability] && p.sees(uri, doc))
    );
  }

  /**
   * Of the completions last shared out at `position` in `uri`, in the
   * order given: whose each item was (null for Aufbau's), and the items as
   * the client has them (to resolve); null if not those.
   */
  completionSources(
    uri: string,
    position: lsp.Position,
  ): { sources: (string | null)[]; items: lsp.CompletionItem[] } | null {
    const last = this.lastCompletion;
    return last &&
      last.uri === uri &&
      last.position.line === position.line &&
      last.position.character === position.character
      ? { sources: last.sources, items: last.items }
      : null;
  }

  // ------------------------------------------------------------- sharing out

  /**
   * Names across the files (`workspace/symbol`), about no one file: every
   * server that offers it, their answers joined.
   */
  private symbols(value: Message, message: string): void {
    const asked: Asked[] = [
      ...(this.aufbau?.workspaceSymbolProvider ? [null] : []),
      ...this.options
        .plugins()
        .filter((p) => p.capabilities()?.workspaceSymbolProvider),
    ];
    const id = value.id as number | string;
    if (!asked.length) {
      this.answer(id, { ok: true, result: [] });
      return;
    }
    if (asked.length === 1 && asked[0] === null) {
      this.server.send(message);
      return;
    }
    void this.share("all", value, message, "", asked).then(
      (answer) => this.answer(id, answer),
      (error) =>
        this.answer(id, {
          ok: false,
          error: { code: -32603, message: String(error) },
        }),
    );
  }

  /** Who's asked about `uri`, the owner first. */
  private askedFor(uri: string, value: Message): Asked[] {
    const [kind, capability] = POLICY[value.method as string] as [
      Kind,
      keyof lsp.ServerCapabilities,
    ];
    const aufbaus = this.options.isAufbaus(uri);
    const doc = this.options.sentDoc(uri);
    const plugins = doc
      ? this.options
          .plugins()
          .filter((p) => p.capabilities()?.[capability] && p.sees(uri, doc))
      : [];
    // Aufbau, for what it declares (which depends on what the client says
    // it supports: the outline only with hierarchical symbols).
    const owner: Asked | undefined = aufbaus
      ? this.aufbau?.[capability]
        ? null
        : undefined
      : plugins.find((p) => p === this.options.ownerOf(uri));
    if (kind === "owner") return owner === undefined ? [] : [owner];
    return [
      ...(owner === undefined ? [] : [owner]),
      ...plugins.filter((p) => p !== owner),
    ];
  }

  /** Ask one server; Aufbau with the client's own message. */
  private ask(
    asked: Asked,
    value: Message,
    message: string,
    params: unknown = value.params,
  ): Promise<Answer> {
    if (asked === null) {
      return new Promise((resolve) => {
        this.waiting.set(value.id as number | string, resolve);
        this.server.send(message);
      });
    }
    return asked.request(value.method as string, params).then(
      (result): Answer => ({ ok: true, result }),
      (error): Answer => ({ ok: false, error }),
    );
  }

  private async share(
    kind: Kind,
    value: Message,
    message: string,
    uri: string,
    asked: Asked[],
  ): Promise<Answer> {
    const method = value.method as string;
    if (method === "textDocument/completion")
      return this.complete(value, message, uri, asked);
    if (kind === "all") {
      const answers = (
        await gather(
          asked,
          asked.map((a) => this.ask(a, value, message)),
          this.patience,
          (a) => a.ok && !empty(a.result),
        )
      ).map((a): Answer => a ?? { ok: true, result: null });
      const results = answers.flatMap((answer, i) =>
        answer.ok && !empty(answer.result)
          ? [{ by: asked[i] as Asked, result: answer.result }]
          : [],
      );
      if (!results.length) {
        const failed = answers.find((a) => !a.ok);
        return failed && answers.every((a) => !a.ok)
          ? failed
          : { ok: true, result: null };
      }
      return { ok: true, result: this.together(method, results) };
    }
    // The first useful answer, the owner's first.
    let failed: Answer | null = null;
    for (const one of asked) {
      const answer = await this.ask(one, value, message);
      if (!answer.ok) {
        failed ??= answer;
        continue;
      }
      if (empty(answer.result)) continue;
      return { ok: true, result: this.adapted(method, one, answer.result) };
    }
    return failed ?? { ok: true, result: null };
  }

  /** Answers of the "all" kind, as one. */
  private together(
    method: string,
    results: Array<{ by: Asked; result: unknown }>,
  ): unknown {
    switch (method) {
      case "textDocument/hover":
        return mergeHovers(results.map((r) => r.result as lsp.Hover));
      case "textDocument/references":
        return joinLocations(results.map((r) => r.result));
      case "workspace/symbol":
        return results.flatMap(({ result }) =>
          Array.isArray(result) ? result : [],
        );
      case "textDocument/codeAction":
        // A plugin's suggestions say whose they are; only those that
        // edit are taken (a command's effect can't be previewed).
        return results.flatMap(({ by, result }) =>
          !Array.isArray(result)
            ? []
            : by === null
              ? result
              : (result as lsp.CodeAction[])
                  .filter((a) => a && typeof a.title === "string" && a.edit)
                  .map((a) => ({ ...a, viennaSource: by.name })),
        );
      default:
        return results[0]?.result ?? null;
    }
  }

  /** A "first" answer, made the client's: locations, tokens' legend. */
  private adapted(method: string, by: Asked, result: unknown): unknown {
    if (
      method === "textDocument/definition" ||
      method === "textDocument/declaration" ||
      method === "textDocument/typeDefinition" ||
      method === "textDocument/implementation"
    )
      return asLocations(result);
    if (method === "textDocument/semanticTokens/full") {
      const from = tokensLegendOf(
        by === null ? this.aufbau : by.capabilities(),
      );
      const to = tokensLegendOf(this.capabilities());
      const tokens = result as lsp.SemanticTokens;
      if (!from || !to || !Array.isArray(tokens?.data)) return result;
      return { ...tokens, data: remapTokens(tokens.data, from, to) };
    }
    return result;
  }

  /**
   * Completions from everyone asked: each server asked as the client asks,
   * but for a trigger character not its own, which only a server whose
   * names it continues is asked about (as invoked); merged (merge.ts).
   */
  private async complete(
    value: Message,
    message: string,
    uri: string,
    asked: Asked[],
  ): Promise<Answer> {
    const params = value.params as lsp.CompletionParams;
    const context = params.context;
    const trigger =
      context?.triggerKind === 2 ? (context.triggerCharacter ?? "") : null;
    const answers = await gather(
      asked,
      asked.map(async (one): Promise<SourcedCompletions<Asked> | null> => {
        const capabilities = one === null ? this.aufbau : one.capabilities();
        let sent = params;
        if (trigger !== null) {
          const own =
            capabilities?.completionProvider?.triggerCharacters ?? [];
          if (!own.includes(trigger)) {
            if (!/[\p{L}\p{N}_]/u.test(trigger)) return null;
            sent = { ...params, context: { triggerKind: 1 } };
          }
        }
        const answer =
          one === null && sent !== params
            ? await this.ask(
                null,
                value,
                JSON.stringify({ ...value, params: sent }),
              )
            : await this.ask(one, value, message, sent);
        return answer.ok
          ? {
              source: one === null ? null : one.name,
              result: answer.result as SourcedCompletions["result"],
              by: one,
            }
          : null;
      }),
      this.patience,
      (a) =>
        !!a && !empty(Array.isArray(a.result) ? a.result : a.result?.items),
    );
    const doc = this.options.sentDoc(uri);
    const line =
      doc && params.position.line < doc.lines
        ? doc.line(params.position.line + 1).text
        : "";
    const { result, sources, origins } = mergeCompletions(
      answers.filter((a) => a != null),
      params.position,
      line,
    );
    const serial = ++this.completions;
    const tagged = result && {
      ...result,
      items: result.items.map((item, i) => ({
        ...item,
        data: { viennaCompletion: [serial, i] },
      })),
    };
    this.lastCompletion = {
      serial,
      uri,
      position: params.position,
      sources,
      items: tagged?.items ?? [],
      origins,
    };
    return { ok: true, result: tagged };
  }

  /**
   * An item resolved by the server that gave it, as it gave it; what that
   * adds, in the client's. An item not shared out (Aufbau's, passed on as
   * it was) is Aufbau's to resolve, if it does; one whose server doesn't,
   * or that's no longer known, comes back as it is.
   */
  private async resolveCompletion(
    value: Message,
    message: string,
  ): Promise<void> {
    const id = value.id as number | string;
    const item = value.params as unknown as lsp.CompletionItem;
    const tag = (item?.data as { viennaCompletion?: unknown } | undefined)
      ?.viennaCompletion;
    if (!Array.isArray(tag)) {
      if (this.aufbau?.completionProvider?.resolveProvider)
        this.server.send(message);
      else this.answer(id, { ok: true, result: item });
      return;
    }
    const [serial, index] = tag as [number, number];
    const last = this.lastCompletion;
    const origin = last?.serial === serial ? last.origins[index] : undefined;
    const by = origin?.by;
    const offers =
      origin &&
      by !== undefined &&
      (by === null ? this.aufbau : by.capabilities())?.completionProvider
        ?.resolveProvider;
    if (!origin || by === undefined || !offers) {
      this.answer(id, { ok: true, result: item });
      return;
    }
    const answer = await this.ask(
      by,
      value,
      JSON.stringify({ ...value, params: origin.item }),
      origin.item,
    );
    const resolved = answer.ok
      ? (answer.result as lsp.CompletionItem | null)
      : null;
    this.answer(id, {
      ok: true,
      result: {
        ...item,
        ...(resolved?.documentation
          ? { documentation: resolved.documentation }
          : {}),
        ...(resolved?.detail ? { detail: resolved.detail } : {}),
      },
    });
  }
}
