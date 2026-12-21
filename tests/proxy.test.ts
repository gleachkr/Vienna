import { expect, test } from "bun:test";
import type { Transport } from "@codemirror/lsp-client";
import { Text } from "@codemirror/state";
import type * as lsp from "vscode-languageserver-protocol";
import {
  asLocations,
  joinLocations,
  mergeCapabilities,
  mergeCompletions,
  mergeHovers,
  remapTokens,
} from "../src/lsp/merge";
import { type Backend, LanguageProxy } from "../src/lsp/proxy";

// ------------------------------------------------------------------ merge

test("capabilities: Aufbau's, with the plugins' features and triggers", () => {
  const merged = mergeCapabilities(
    {
      textDocumentSync: 2,
      hoverProvider: true,
      completionProvider: { triggerCharacters: ["\\"] },
    },
    [
      {
        textDocumentSync: 1,
        renameProvider: true,
        completionProvider: { triggerCharacters: ['"'] },
        semanticTokensProvider: {
          legend: { tokenTypes: ["heading"], tokenModifiers: [] },
          full: true,
        },
      },
    ],
  );
  expect(merged.textDocumentSync).toBe(2);
  expect(merged.hoverProvider).toBe(true);
  expect(merged.renameProvider).toBe(true);
  expect(merged.completionProvider?.triggerCharacters).toEqual(["\\", '"']);
  expect(merged.semanticTokensProvider).toEqual({
    legend: { tokenTypes: ["heading"], tokenModifiers: [] },
    full: true,
  });
});

test("tokens are renumbered into the merged legend", () => {
  const from = { tokenTypes: ["b", "a"], tokenModifiers: ["y", "x"] };
  const to = { tokenTypes: ["a", "b"], tokenModifiers: ["x", "z", "y"] };
  // One token of type b (0) with modifier x (bit 1).
  expect(remapTokens([0, 0, 3, 0, 2], from, to)).toEqual([0, 0, 3, 1, 1]);
  // Type a (1) with y (bit 0): a is 0, y is bit 2.
  expect(remapTokens([1, 2, 1, 1, 1], from, to)).toEqual([1, 2, 1, 0, 4]);
});

test("hovers: one passes as it is; several are ruled apart", () => {
  const a: lsp.Hover = { contents: { kind: "markdown", value: "**a**" } };
  const b: lsp.Hover = { contents: { kind: "plaintext", value: "b_c" } };
  expect(mergeHovers([a])).toBe(a);
  expect(mergeHovers([a, b])).toEqual({
    contents: { kind: "markdown", value: "**a**\n\n---\n\nb\\_c" },
  });
});

test("links become locations, and joined locations come once each", () => {
  const range = {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 10 },
  };
  expect(
    asLocations([
      {
        targetUri: "file:///a.typ",
        targetRange: range,
        targetSelectionRange: range,
      },
    ]),
  ).toEqual([{ uri: "file:///a.typ", range }]);
  const here = { uri: "file:///a", range };
  expect(
    joinLocations([[here], [here, { ...here, uri: "file:///b" }]]),
  ).toEqual([here, { ...here, uri: "file:///b" }]);
});

test("completions: one server's pass as they are", () => {
  const list = { isIncomplete: false, items: [{ label: "abs" }] };
  const { result, sources } = mergeCompletions(
    [{ source: "Typst", result: list }],
    { line: 0, character: 7 },
    "#calc.a",
  );
  expect(result).toBe(list);
  expect(sources).toEqual(["Typst"]);
});

test("completions together share one range, the text between carried", () => {
  // `#thm("ch|`: the plugin's item replaces `ch`; Aufbau's, the word.
  const line = '#thm("ch';
  const { result, sources } = mergeCompletions(
    [
      { source: null, result: [{ label: "chalk" }] },
      {
        source: "Typst",
        result: [
          {
            label: "chain",
            textEdit: {
              newText: "chain",
              range: {
                start: { line: 3, character: 4 },
                end: { line: 3, character: 8 },
              },
            },
          },
        ],
      },
    ],
    { line: 3, character: 8 },
    line,
  );
  expect(sources).toEqual([null, "Typst"]);
  const [chalk, chain] = result?.items ?? [];
  const range = {
    start: { line: 3, character: 4 },
    end: { line: 3, character: 8 },
  };
  expect(chain?.textEdit).toEqual({ newText: "chain", range });
  expect(chalk?.textEdit).toEqual({ newText: '("chalk', range });
  expect(chalk?.filterText).toBe('("chalk');
});

// ------------------------------------------------------------------ proxy

/** A fake Aufbau: answers each request with `answer(message)`. */
function fakeAufbau(
  answer: (value: { method: string; params: unknown }) => unknown,
  /** How long it takes over a request other than `initialize`, in ms. */
  slow = 0,
) {
  const handlers = new Set<(m: string) => void>();
  const sent: Array<{ id?: unknown; method?: string; params?: unknown }> = [];
  const transport: Transport = {
    send(message) {
      const value = JSON.parse(message);
      sent.push(value);
      if (value.id === undefined || !value.method) return;
      const result = answer(value);
      const reply = () => {
        for (const h of handlers)
          h(JSON.stringify({ jsonrpc: "2.0", id: value.id, result }));
      };
      if (slow && value.method !== "initialize") setTimeout(reply, slow);
      else queueMicrotask(reply);
    },
    subscribe: (h) => handlers.add(h),
    unsubscribe: (h) => handlers.delete(h),
  };
  return { transport, sent };
}

function plugin(
  name: string,
  capabilities: lsp.ServerCapabilities,
  answer: (method: string, params: unknown) => unknown,
  sees = true,
  /** How long it takes over a request, in ms. */
  slow = 0,
): Backend & { asked: string[] } {
  const asked: string[] = [];
  return {
    name,
    asked,
    capabilities: () => capabilities,
    sees: () => sees,
    request: async (method, params) => {
      asked.push(method);
      if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
      return answer(method, params);
    },
  };
}

/** A proxy over `aufbau`, the client's side: send, and await the answer. */
function proxyOver(
  aufbau: Transport,
  plugins: Backend[],
  ownerOf: (uri: string) => Backend | null = () => null,
  patience?: number,
) {
  const proxy = new LanguageProxy(aufbau, {
    isAufbaus: (uri) => uri.endsWith(".auf"),
    sentDoc: () => Text.of(['#thm("ch', "x"]),
    plugins: () => plugins,
    ownerOf,
    ...(patience !== undefined ? { patience } : {}),
  });
  const answers = new Map<unknown, (value: unknown) => void>();
  proxy.subscribe((message) => {
    const value = JSON.parse(message);
    answers.get(value.id)?.(value);
  });
  let id = 0;
  const ask = (method: string, params: unknown) =>
    new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
      answers.set(++id, resolve as (v: unknown) => void);
      proxy.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  return { proxy, ask };
}

const at = (uri: string) => ({
  textDocument: { uri },
  position: { line: 0, character: 1 },
});

test("initialize: Aufbau's capabilities, the plugins' features added", async () => {
  const { transport } = fakeAufbau(() => ({
    capabilities: { textDocumentSync: 2, hoverProvider: true },
  }));
  const typst = plugin("Typst", { renameProvider: true }, () => null);
  const { ask } = proxyOver(transport, [typst]);
  const { result } = await ask("initialize", {});
  expect((result as lsp.InitializeResult).capabilities).toMatchObject({
    textDocumentSync: 2,
    hoverProvider: true,
    renameProvider: true,
  });
});

test("Aufbau's files' sync goes to Aufbau; other files' doesn't", async () => {
  const { transport, sent } = fakeAufbau(() => ({ capabilities: {} }));
  const { proxy } = proxyOver(transport, []);
  for (const uri of ["file:///a.auf", "file:///p.typ"])
    proxy.send(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: { uri, languageId: "x", version: 0, text: "" },
        },
      }),
    );
  const uris = sent.map(
    (m) => (m.params as { textDocument: { uri: string } }).textDocument.uri,
  );
  expect(uris).toEqual(["file:///a.auf"]);
});

test("hover in a proof: Aufbau's and a plugin's, together", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { hoverProvider: true } }
      : { contents: { kind: "markdown", value: "Aufbau" } },
  );
  const fitch = plugin("Fitch", { hoverProvider: true }, () => ({
    contents: { kind: "markdown", value: "Fitch" },
  }));
  const { ask } = proxyOver(transport, [fitch]);
  await ask("initialize", {});
  const { result } = await ask("textDocument/hover", at("file:///a.auf"));
  expect((result as lsp.Hover).contents).toEqual({
    kind: "markdown",
    value: "Aufbau\n\n---\n\nFitch",
  });
});

test("definition: the owner first, then the others", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { definitionProvider: true } }
      : null,
  );
  const location = {
    uri: "file:///p.typ",
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 1 },
    },
  };
  const other = plugin("Other", { definitionProvider: true }, () => [
    location,
  ]);
  const typst = plugin("Typst", { definitionProvider: true }, () => null);
  const { ask } = proxyOver(transport, [other, typst], (uri) =>
    uri.endsWith(".typ") ? typst : null,
  );
  await ask("initialize", {});
  const { result } = await ask(
    "textDocument/definition",
    at("file:///p.typ"),
  );
  expect(result).toEqual([location]);
  expect(typst.asked).toEqual(["textDocument/definition"]);
  // Aufbau never hears of a file not its own.
  expect(sent.map((m) => m.method)).toEqual(["initialize"]);
});

test("rename: the owner's alone", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { renameProvider: true } }
      : { changes: { "file:///a.auf": [] } },
  );
  const fitch = plugin("Fitch", { renameProvider: true }, () => ({
    changes: {},
  }));
  const { ask } = proxyOver(transport, [fitch]);
  await ask("initialize", {});
  const { result } = await ask("textDocument/rename", {
    ...at("file:///a.auf"),
    newName: "b",
  });
  expect(result).toEqual({ changes: { "file:///a.auf": [] } });
  expect(fitch.asked).toEqual([]);
});

test("a selection formatted by a server that formats only whole files: the whole file", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize" ? { capabilities: {} } : null,
  );
  const edit = { range: at("x").position, newText: "" };
  const asked: Array<[string, unknown]> = [];
  const latex = plugin(
    "LaTeX",
    { documentFormattingProvider: true },
    (method, params) => {
      asked.push([method, params]);
      return [edit];
    },
  );
  const typst = plugin(
    "Typst",
    { documentRangeFormattingProvider: true },
    () => {
      throw new Error("not the owner");
    },
  );
  const { ask } = proxyOver(transport, [latex, typst], () => latex);
  await ask("initialize", {});
  const options = { tabSize: 2, insertSpaces: true };
  const { result } = await ask("textDocument/rangeFormatting", {
    textDocument: { uri: "file:///a.tex" },
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 1 },
    },
    options,
  });
  expect(result).toEqual([edit]);
  expect(asked).toEqual([
    [
      "textDocument/formatting",
      { textDocument: { uri: "file:///a.tex" }, options },
    ],
  ]);
  expect(typst.asked).toEqual([]);
});

test("prepare rename: the owner checks, if it says it does", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { renameProvider: true } }
      : null,
  );
  const range = {
    start: { line: 0, character: 5 },
    end: { line: 0, character: 11 },
  };
  const typst = plugin(
    "Typst",
    { renameProvider: { prepareProvider: true } },
    () => ({ range, placeholder: "my-name" }),
  );
  const { ask } = proxyOver(transport, [typst], (uri) =>
    uri.endsWith(".typ") ? typst : null,
  );
  await ask("initialize", {});
  // Aufbau doesn't check: the client's own check, without asking it.
  const mine = await ask("textDocument/prepareRename", at("file:///a.auf"));
  expect(mine.result).toEqual({ defaultBehavior: true });
  expect(sent.map((m) => m.method)).toEqual(["initialize"]);
  const theirs = await ask("textDocument/prepareRename", at("file:///a.typ"));
  expect(theirs.result).toEqual({ range, placeholder: "my-name" });
  expect(typst.asked).toEqual(["textDocument/prepareRename"]);
});

test("names across the files: every plugin's, joined; Aufbau's not asked", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { hoverProvider: true } }
      : null,
  );
  const location = (uri: string) => ({
    uri,
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 1 },
    },
  });
  const typst = plugin("Typst", { workspaceSymbolProvider: true }, () => [
    { name: "double", kind: 12, location: location("file:///a.typ") },
  ]);
  const latex = plugin("LaTeX", { workspaceSymbolProvider: true }, () => [
    { name: "doubled", kind: 12, location: location("file:///b.tex") },
  ]);
  const quiet = plugin("Fitch", {}, () => []);
  const { ask } = proxyOver(transport, [typst, latex, quiet]);
  await ask("initialize", {});
  const { result } = await ask("workspace/symbol", { query: "dou" });
  expect((result as lsp.SymbolInformation[]).map((s) => s.name)).toEqual([
    "double",
    "doubled",
  ]);
  expect(quiet.asked).toEqual([]);
  expect(sent.map((m) => m.method)).toEqual(["initialize"]);
});

test("a plugin without the file's text isn't asked", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { hoverProvider: true } }
      : { contents: "Aufbau" },
  );
  const behind = plugin("Behind", { hoverProvider: true }, () => "x", false);
  const { ask } = proxyOver(transport, [behind]);
  await ask("initialize", {});
  const { result } = await ask("textDocument/hover", at("file:///a.auf"));
  expect(result).toEqual({ contents: "Aufbau" });
  expect(behind.asked).toEqual([]);
});

test("suggestions: a plugin's marked with its name, only those that edit", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { codeActionProvider: true } }
      : [{ title: "Aufbau's", edit: {} }],
  );
  const cite = plugin("Citations", { codeActionProvider: true }, () => [
    { title: "Cite", edit: { changes: {} } },
    { title: "Command only", command: { title: "x", command: "x" } },
  ]);
  const { ask } = proxyOver(transport, [cite]);
  await ask("initialize", {});
  const { result } = await ask("textDocument/codeAction", {
    textDocument: { uri: "file:///a.auf" },
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
    context: { diagnostics: [] },
  });
  expect(result).toEqual([
    { title: "Aufbau's", edit: {} },
    { title: "Cite", edit: { changes: {} }, viennaSource: "Citations" },
  ]);
});

test("completion: a trigger character asks only the servers it's theirs", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? {
          capabilities: { completionProvider: { triggerCharacters: ["\\"] } },
        }
      : [{ label: "aufbau" }],
  );
  const typst = plugin(
    "Typst",
    { completionProvider: { triggerCharacters: ['"'] } },
    () => [{ label: "chain" }],
  );
  const { proxy, ask } = proxyOver(transport, [typst]);
  await ask("initialize", {});
  const params = {
    textDocument: { uri: "file:///a.auf" },
    position: { line: 0, character: 6 },
    context: { triggerKind: 2, triggerCharacter: '"' },
  };
  const { result } = await ask("textDocument/completion", params);
  expect((result as lsp.CompletionList).items.map((i) => i.label)).toEqual([
    "chain",
  ]);
  expect(sent.map((m) => m.method)).toEqual(["initialize"]);
  expect(
    proxy.completionSources("file:///a.auf", params.position)?.sources,
  ).toEqual(["Typst"]);
});

test("a completion item resolved by the server that gave it", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { completionProvider: {} } }
      : [{ label: "aufbau", data: 1 }],
  );
  const latex = plugin(
    "LaTeX",
    { completionProvider: { resolveProvider: true } },
    (method, params) =>
      method === "completionItem/resolve"
        ? {
            ...(params as lsp.CompletionItem),
            documentation: `resolved ${(params as lsp.CompletionItem).data}`,
          }
        : [{ label: "knuth", data: "its own" }],
  );
  const { proxy, ask } = proxyOver(transport, [latex]);
  const init = await ask("initialize", {});
  expect(
    (init.result as lsp.InitializeResult).capabilities.completionProvider
      ?.resolveProvider,
  ).toBe(true);
  const params = at("file:///a.auf");
  const { result } = await ask("textDocument/completion", params);
  const items = (result as lsp.CompletionList).items;
  expect(items.map((i) => i.label)).toEqual(["aufbau", "knuth"]);
  // Tagged, as given: what the editor sends back.
  expect(
    proxy.completionSources("file:///a.auf", params.position)?.items,
  ).toEqual(items);
  // The plugin's, with its own data; what it adds, in the client's item.
  const knuth = await ask("completionItem/resolve", items[1]);
  expect(knuth.result).toEqual({
    ...items[1],
    documentation: "resolved its own",
  });
  expect(latex.asked).toContain("completionItem/resolve");
  // Aufbau's, which doesn't resolve: as it is, Aufbau not asked.
  const aufbau = await ask("completionItem/resolve", items[0]);
  expect(aufbau.result).toEqual(items[0]);
  expect(sent.filter((m) => m.method === "completionItem/resolve")).toEqual(
    [],
  );
  // A list since: the old item comes back as it is.
  await ask("textDocument/completion", params);
  const stale = await ask("completionItem/resolve", items[1]);
  expect(stale.result).toEqual(items[1]);
});

test("Aufbau isn't asked for what it doesn't offer", async () => {
  const { transport, sent } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { hoverProvider: true } }
      : null,
  );
  const { ask } = proxyOver(transport, []);
  await ask("initialize", {});
  const { result } = await ask("textDocument/formatting", {
    textDocument: { uri: "file:///a.auf" },
    options: { tabSize: 2, insertSpaces: true },
  });
  expect(result).toBeNull();
  expect(sent.map((m) => m.method)).toEqual(["initialize"]);
});

// ---------------------------------------------------------------- patience

const hovering = (text: string): lsp.Hover => ({
  contents: { kind: "markdown", value: text },
});

/** A fake Aufbau that hovers, taking `slow` ms. */
function hoveringAufbau(slow = 0) {
  return fakeAufbau(
    ({ method }) =>
      method === "initialize"
        ? { capabilities: { hoverProvider: true } }
        : hovering("Aufbau"),
    slow,
  ).transport;
}

test("a slow plugin is left out once Aufbau has answered and time's up", async () => {
  const slow = plugin(
    "Slow",
    { hoverProvider: true },
    () => hovering("Slow"),
    true,
    300,
  );
  const { ask } = proxyOver(hoveringAufbau(), [slow], () => null, 20);
  await ask("initialize", {});
  const { result } = await ask("textDocument/hover", at("file:///a.auf"));
  expect((result as lsp.Hover).contents).toEqual(hovering("Aufbau").contents);
});

test("a slow Aufbau is waited for, and plugins answering meanwhile kept", async () => {
  const fitch = plugin(
    "Fitch",
    { hoverProvider: true },
    () => hovering("Fitch"),
    true,
    60,
  );
  const { ask } = proxyOver(hoveringAufbau(150), [fitch], () => null, 20);
  await ask("initialize", {});
  const { result } = await ask("textDocument/hover", at("file:///a.auf"));
  expect((result as lsp.Hover).contents).toEqual({
    kind: "markdown",
    value: "Aufbau\n\n---\n\nFitch",
  });
});

test("a slow plugin is waited for while nobody else has anything", async () => {
  const quick = plugin("Quick", { hoverProvider: true }, () => null);
  const typst = plugin(
    "Typst",
    { hoverProvider: true },
    () => hovering("Typst"),
    true,
    60,
  );
  const { ask } = proxyOver(
    hoveringAufbau(),
    [quick, typst],
    () => typst,
    20,
  );
  await ask("initialize", {});
  const { result } = await ask("textDocument/hover", at("file:///p.typ"));
  expect((result as lsp.Hover).contents).toEqual(hovering("Typst").contents);
});

test("completion doesn't wait on a slow plugin past its time", async () => {
  const { transport } = fakeAufbau(({ method }) =>
    method === "initialize"
      ? { capabilities: { completionProvider: {} } }
      : [{ label: "chain" }],
  );
  const slow = plugin(
    "Slow",
    { completionProvider: {} },
    () => [{ label: "slowly" }],
    true,
    300,
  );
  const { ask } = proxyOver(transport, [slow], () => null, 20);
  await ask("initialize", {});
  const { result } = await ask(
    "textDocument/completion",
    at("file:///a.auf"),
  );
  const items = (result as lsp.CompletionList).items.map((i) => i.label);
  expect(items).toEqual(["chain"]);
});
