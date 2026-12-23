import { describe, expect, test } from "bun:test";
import { LSPClient } from "@codemirror/lsp-client";
import { Text } from "@codemirror/state";
import { citationsAt, uncited } from "../plugins/citations/citations";
import { withManifest } from "../src/forge/spec";
import {
  effective,
  parseConfiguration,
  section,
} from "../src/plugins/configuration";
import { initializing, PluginHost } from "../src/plugins/host";
import {
  descriptorUrl,
  matchesGlobs,
  parseDescriptor,
  parseManifest,
} from "../src/plugins/manifest";
import { fetcher, repositoryUrl } from "../src/plugins/repository";
import { resourceUrl } from "../src/plugins/resources";
import { connectSources } from "../src/plugins/sandbox";
import { downloadsText, noteText } from "../src/ui/plugin-dialog";

describe("a plugin's initialize", () => {
  test("its lists as Vienna gives them, not merged by index", () => {
    // As lsp-client sends it: its list and Vienna's merged as objects.
    const sent = JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        capabilities: {
          textDocument: {
            completion: {
              completionItem: {
                snippetSupport: false,
                documentationFormat: { 0: "plaintext", 1: "plaintext" },
                insertReplaceSupport: false,
              },
            },
            semanticTokens: { tokenTypes: { 0: "x" }, formats: ["relative"] },
          },
        },
      },
    });
    const params = JSON.parse(initializing(sent)).params;
    const textDocument = params.capabilities.textDocument;
    expect(textDocument.completion.completionItem).toEqual({
      snippetSupport: false,
      documentationFormat: ["plaintext"],
      insertReplaceSupport: false,
    });
    expect(textDocument.semanticTokens.tokenTypes).toEqual([]);
    expect(typeof params.locale).toBe("string");
    // Anything else, as it was.
    const other = '{"jsonrpc":"2.0","method":"initialized","params":{}}';
    expect(initializing(other)).toBe(other);
  });
});

describe("the manifest", () => {
  test("names plugins by URL, with settings", () => {
    const { plugins, problems } = parseManifest(`
[plugins.fitch]
url = "https://grahamlk.me/Vienna/plugins/fitch/"
settings = { numbering = "per-subproof" }

[plugins.lint]
url = "http://localhost:5173/plugins/lint"
`);
    expect(problems).toEqual([]);
    expect(plugins).toEqual([
      {
        name: "fitch",
        descriptor: "https://grahamlk.me/Vienna/plugins/fitch/plugin.json",
        settings: { numbering: "per-subproof" },
      },
      {
        name: "lint",
        descriptor: "http://localhost:5173/plugins/lint/plugin.json",
        settings: null,
      },
    ]);
  });

  test("says what it can't use, and keeps the rest", () => {
    const { plugins, problems } = parseManifest(`
[plugins.mine]
path = "../elsewhere"
[plugins.plain]
url = "http://example.org/plugin/"
[plugins.nothing]
[plugins.ok]
url = "https://example.org/ok/plugin.json"
`);
    expect(plugins.map((p) => p.name)).toEqual(["ok"]);
    expect(plugins[0]?.descriptor).toBe("https://example.org/ok/plugin.json");
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/"\.\.\/elsewhere" isn't a folder inside/);
    expect(problems[1]).toMatch(/only over https/);
    expect(problems[2]).toMatch(/has no `url` or `path`/);
  });

  test("reports TOML it can't read", () => {
    const { plugins, problems } = parseManifest("[plugins.x\nurl = 1");
    expect(plugins).toEqual([]);
    expect(problems[0]).toMatch(/^vienna\.toml can't be read/);
  });

  test("is optional, and may name no plugins", () => {
    expect(parseManifest("")).toEqual({ plugins: [], problems: [] });
    expect(descriptorUrl("https://a.org/p")).toBe(
      "https://a.org/p/plugin.json",
    );
  });
});

describe("a plugin's plugin.json", () => {
  const good = {
    name: "Uncited lines",
    version: "0.1.0",
    api: 1,
    main: "worker.js",
    files: ["*.auf"],
  };

  test("is read, with defaults", () => {
    expect(parseDescriptor(JSON.stringify(good), "uncited")).toEqual({
      title: "Uncited lines",
      version: "0.1.0",
      api: 1,
      main: "worker.js",
      files: ["*.auf"],
      network: [],
      panels: [],
      views: [],
      permissions: [],
      configuration: [],
      resources: [],
      languages: [],
    });
  });

  test("speaks the person's language where its translations do", () => {
    const json = JSON.stringify({
      ...good,
      views: [{ id: "graph", title: "Graph", main: "view.js" }],
      configuration: {
        properties: {
          edges: {
            type: "string",
            enum: ["a", "b"],
            enumItemLabels: ["Straight", "Curved"],
            title: "Edges",
            description: "How edges are drawn.",
          },
        },
      },
      translations: {
        de: {
          "Uncited lines": "Unzitierte Zeilen",
          Graph: "Graph",
          Straight: "Gerade",
          Edges: "Kanten",
        },
      },
    });
    const de = parseDescriptor(json, "uncited", "de");
    expect(de.title).toBe("Unzitierte Zeilen");
    expect(de.views[0]?.title).toBe("Graph");
    const [edges] = de.configuration;
    expect(edges).toMatchObject({
      title: "Kanten",
      // Untranslated: as written.
      description: "How edges are drawn.",
    });
    expect(
      edges?.kind === "choice" && edges.choices.map((c) => c.label),
    ).toEqual(["Gerade", "Curved"]);
    // By the primary subtag; and as written in a language it hasn't.
    expect(parseDescriptor(json, "uncited", "de-AT").title).toBe(
      "Unzitierte Zeilen",
    );
    expect(parseDescriptor(json, "uncited", "fr").title).toBe(
      "Uncited lines",
    );
    expect(() =>
      parseDescriptor(
        JSON.stringify({ ...good, translations: { de: ["no"] } }),
        "uncited",
        "de",
      ),
    ).toThrow("translations");
  });

  test("may pin resources by hash, and add file types", () => {
    const hash = "AB".repeat(32);
    const read = parseDescriptor(
      JSON.stringify({
        ...good,
        resources: [
          { url: "compiler.wasm", sha256: hash },
          { url: "fonts.tar", sha256: hash, size: 2048 },
        ],
        languages: [{ id: "typst", extensions: [".TYP"] }],
        permissions: ["cache"],
      }),
      "typst",
    );
    expect(read.resources).toEqual([
      { url: "compiler.wasm", sha256: hash.toLowerCase() },
      { url: "fonts.tar", sha256: hash.toLowerCase(), size: 2048 },
    ]);
    expect(read.permissions).toEqual(["cache"]);
    expect(read.languages).toEqual([{ id: "typst", extensions: [".typ"] }]);
    const refused = (extra: object) => () =>
      parseDescriptor(JSON.stringify({ ...good, ...extra }), "typst");
    expect(refused({ resources: [{ url: "x.wasm" }] })).toThrow("sha256");
    expect(
      refused({ resources: [{ url: "x.wasm", sha256: "abc" }] }),
    ).toThrow("sha256");
    expect(
      refused({ resources: [{ url: "x.wasm", sha256: hash, size: "2 MB" }] }),
    ).toThrow("number of bytes");
    expect(
      refused({ languages: [{ id: "typst", extensions: ["typ"] }] }),
    ).toThrow("extensions");
    expect(
      refused({ languages: [{ id: "proofs", extensions: [".auf"] }] }),
    ).toThrow("Aufbau's");
  });

  test("may ask to edit, and nothing this Vienna doesn't know", () => {
    const with_ = (permissions: unknown) =>
      JSON.stringify({ ...good, permissions });
    expect(parseDescriptor(with_(["edit", "edit"]), "x").permissions).toEqual(
      ["edit"],
    );
    expect(() => parseDescriptor(with_(["commit"]), "x")).toThrow(
      /"commit", which this Vienna doesn't have/,
    );
  });

  test("may declare views, read as panels are", () => {
    const views = [{ id: "blueprint", title: "Blueprint", main: "view.js" }];
    expect(
      parseDescriptor(JSON.stringify({ ...good, views }), "x").views,
    ).toEqual(views);
    expect(() =>
      parseDescriptor(
        JSON.stringify({ ...good, views: [...views, ...views] }),
        "x",
      ),
    ).toThrow(/names a view twice/);
  });

  test("may declare panels, each with its script", () => {
    const panels = [
      { id: "fitch", title: "Fitch", main: "panel.js" },
      { id: "tree", main: "tree.js" },
    ];
    expect(
      parseDescriptor(JSON.stringify({ ...good, panels }), "x").panels,
    ).toEqual([
      { id: "fitch", title: "Fitch", main: "panel.js" },
      { id: "tree", title: "tree", main: "tree.js" },
    ]);
    const with_ = (panels: unknown) => JSON.stringify({ ...good, panels });
    expect(() => parseDescriptor(with_({}), "x")).toThrow(/isn't a list/);
    expect(() =>
      parseDescriptor(with_([{ id: "a b", main: "p.js" }]), "x"),
    ).toThrow(/`id`/);
    expect(() => parseDescriptor(with_([{ id: "a" }]), "x")).toThrow(/main/);
    expect(() =>
      parseDescriptor(
        with_([
          { id: "a", main: "p.js" },
          { id: "a", main: "q.js" },
        ]),
        "x",
      ),
    ).toThrow(/twice/);
  });

  test("must speak this API version and name its worker", () => {
    expect(() =>
      parseDescriptor(JSON.stringify({ ...good, api: 2 }), "x"),
    ).toThrow(/version 2/);
    expect(() =>
      parseDescriptor(JSON.stringify({ ...good, main: "" }), "x"),
    ).toThrow(/main/);
    expect(() => parseDescriptor("{", "x")).toThrow(/isn't JSON/);
  });

  test("declares hosts that can't break out of the policy", () => {
    const with_ = (network: string[]) => JSON.stringify({ ...good, network });
    expect(
      parseDescriptor(with_(["packages.typst.org"]), "x").network,
    ).toEqual(["packages.typst.org"]);
    expect(() =>
      parseDescriptor(with_(["a.org; script-src *"]), "x"),
    ).toThrow(/isn't a host/);
    expect(connectSources([])).toBe("'none'");
    expect(connectSources(["a.org", "b.org:8080"])).toBe(
      "https://a.org https://b.org:8080",
    );
    expect(connectSources(["a.org", "*"])).toBe("*");
  });
});

test("globs match names anywhere, or whole paths", () => {
  expect(matchesGlobs("theories/a.auf", ["*.auf"])).toBe(true);
  expect(matchesGlobs("theories/a.mm0", ["*.auf"])).toBe(false);
  expect(matchesGlobs("theories/a.auf", ["theories/*.auf"])).toBe(true);
  expect(matchesGlobs("theories/x/a.auf", ["theories/*.auf"])).toBe(false);
  expect(matchesGlobs("theories/x/a.auf", ["theories/**/*.auf"])).toBe(true);
  expect(matchesGlobs("theories/a.auf", ["theories/**/*.auf"])).toBe(true);
});

test("a listing keeps its manifest and other files apart from the proof files", () => {
  const entries = [
    { path: "spec/vienna.toml" },
    { path: "spec/a.auf" },
    { path: "vienna.toml" },
    { path: "spec/notes.md" },
    { path: "spec/.env" },
    { path: "spec/.github/ci.yml" },
    { path: "elsewhere/b.typ" },
    { path: "spec/.vienna/plugins/x/plugin.json" },
    { path: "spec/.vienna/.git/config" },
    { path: ".vienna/plugins/y/plugin.json" },
  ];
  // Other files, for a plugin to declare a type for; nothing under a dot,
  // but the folder's own plugins, apart.
  expect(withManifest(entries, "spec/")).toEqual({
    files: [{ path: "spec/a.auf" }],
    manifest: { path: "spec/vienna.toml" },
    others: [{ path: "spec/notes.md" }],
    plugins: [{ path: "spec/.vienna/plugins/x/plugin.json" }],
  });
  expect(withManifest(entries).manifest).toEqual({ path: "vienna.toml" });
  expect(withManifest([{ path: "a.mm0" }])).toEqual({
    files: [{ path: "a.mm0" }],
    others: [],
    plugins: [],
  });
});

describe("uncited lines", () => {
  test("are the lines nothing cites, the last line aside", () => {
    const text = `thm
---
l1: $ a $ by ax
l2: $ b $ by ax -- l1 isn't cited here
l3: $ c $ by mp [l2, #1]

other
-----
l1: $ a $ by ax
l2: $ a $ by r [l1]
`;
    expect(uncited(text).map((l) => [l.label, l.first])).toEqual([["l1", 2]]);
  });

  test("span continued lines, and ignore labels in math and bindings", () => {
    const text = `thm
---
l1: $ a
  ∧ l2 $ by ax
l2: $ b $ by r (x := $ l1 $)
  [#1]
l3: $ c $ by s [l2]
`;
    const lines = uncited(text);
    expect(lines.map((l) => [l.label, l.first, l.last])).toEqual([
      ["l1", 2, 3],
    ]);
  });

  test("count inline applications as citing", () => {
    const text = `thm
---
l1: $ a $ by ax
l2: $ b $ by ax
l3: $ c $ by and_intro [l1, imp_elim [l2, #1]]
`;
    expect(uncited(text)).toEqual([]);
  });
});

describe("the line at the caret", () => {
  const text = `thm
---
l1: $ a $ by ax
l2: $ b $ by r [l1]
l3: $ c $ by s [l1,
  l2]
`;
  const labels = (lines: Array<{ label: string }>) =>
    lines.map((l) => l.label);

  test("cites earlier lines, and is cited by later ones", () => {
    const at = citationsAt(text, 3);
    expect(at?.line.label).toBe("l2");
    expect(labels(at?.cites ?? [])).toEqual(["l1"]);
    expect(labels(at?.citedBy ?? [])).toEqual(["l3"]);
    expect(at?.last).toBe(false);
    expect(labels(citationsAt(text, 2)?.citedBy ?? [])).toEqual(["l2", "l3"]);
  });

  test("is found on any of its physical lines; headers aren't lines", () => {
    const at = citationsAt(text, 5);
    expect(at?.line.label).toBe("l3");
    expect(labels(at?.cites ?? [])).toEqual(["l1", "l2"]);
    expect(at?.last).toBe(true);
    expect(citationsAt(text, 0)).toBeNull();
    expect(citationsAt(text, 6)).toBeNull();
  });
});

describe("a plugin's edits", () => {
  const uri = "file:///r/a.auf";
  const doc = Text.of(["l1: $ a $ by ax"]);
  const edit = {
    changes: {
      [uri]: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 2 },
          },
          newText: "k1",
        },
      ],
    },
  };
  const setUp = (
    permissions: string[],
    sent: Text,
    client: object = { sync() {} },
  ) => {
    const applied: unknown[] = [];
    const host = new PluginHost("r", {
      project: () => [{ uri, path: "a.auf", currentDoc: () => doc }] as never,
      rootUri: "file:///r/",
      onDiagnostics() {},
      onStopped() {},
      ask: async () => true,
      say() {},
      caret: () => null,
      showDocument: () => false,
      onPanelClosed() {},
      onViewClosed() {},
      leaveView() {},
      viewLayout: () => ({ split: false }),
      checkEverything() {},
      applyEdits: (edits) => applied.push(edits),
    });
    const running = {
      loaded: { descriptor: { title: "T", permissions } },
      workspace: { files: [{ uri, doc: sent }] },
      client,
    };
    const inner = host as unknown as {
      applyEdit(r: unknown, p: unknown): { applied: boolean };
      request(
        r: unknown,
        method: string,
        p: unknown,
        reply: (answer: unknown) => void,
      ): void;
    };
    const apply = () => inner.applyEdit(running, { edit });
    const request = (reply: (answer: unknown) => void) =>
      inner.request(running, "workspace/applyEdit", { edit }, reply);
    return { apply, applied, request };
  };

  test("a request it got wrong is answered with an error", () => {
    const host = new PluginHost("r", {
      project: () => [],
      rootUri: "file:///r/",
      onDiagnostics() {},
      onStopped() {},
      ask: async () => true,
      say() {},
      caret: () => null,
      showDocument: () => false,
      onPanelClosed() {},
      onViewClosed() {},
      leaveView() {},
      viewLayout: () => ({ split: false }),
      checkEverything() {},
      applyEdits() {},
    });
    const sent: string[] = [];
    let plugin: (message: string) => void = () => {};
    const sandbox = {
      send: (message: string) => sent.push(message),
      subscribe: (handler: (message: string) => void) => {
        plugin = handler;
      },
    };
    const running = {
      loaded: { descriptor: { title: "T", permissions: ["edit"] } },
      workspace: { files: [] },
      client: { sync() {} },
    };
    (
      host as unknown as { answering(r: unknown, s: unknown): unknown }
    ).answering(running, sandbox);
    // documentChanges that aren't a list.
    plugin(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "workspace/applyEdit",
        params: { edit: { documentChanges: 5 } },
      }),
    );
    expect(sent.length).toBe(1);
    expect(JSON.parse(sent[0] as string)).toMatchObject({
      id: 7,
      error: { code: -32603 },
    });
  });

  test("are answered once the plugin has the text they made", async () => {
    // The client as it is: what it sends waits for `initializing`, even
    // when that's long settled.
    const sent: string[] = [];
    let heard: (message: string) => void = () => {};
    const client = new LSPClient();
    client.connect({
      send(message) {
        const { id, method } = JSON.parse(message);
        sent.push(method);
        if (method === "initialize")
          heard(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: { capabilities: {} },
            }),
          );
      },
      subscribe(handler) {
        heard = handler;
      },
      unsubscribe() {},
    });
    await client.initializing;
    await Bun.sleep(0);
    sent.length = 0;
    const { request } = setUp(["edit"], doc, {
      initializing: client.initializing,
      sync: () => client.notification("textDocument/didChange", {}),
    });
    const answer = await new Promise((resolve) =>
      request((said) => {
        sent.push("the answer");
        resolve(said);
      }),
    );
    expect(answer).toEqual({ result: { applied: true } });
    expect(sent).toEqual(["textDocument/didChange", "the answer"]);
  });

  test("are applied if it may edit, against the text as it is", () => {
    const { apply, applied } = setUp(["edit"], doc);
    expect(apply().applied).toBe(true);
    expect(applied).toHaveLength(1);
  });

  test("are refused without the permission, or on a changed text", () => {
    const refused = setUp([], doc);
    expect(refused.apply()).toMatchObject({ applied: false });
    const stale = setUp(["edit"], Text.of(["l1: $ b $ by ax"]));
    expect(stale.apply()).toMatchObject({
      applied: false,
      failureReason: "a.auf has changed since the plugin was sent it.",
    });
    expect([...refused.applied, ...stale.applied]).toEqual([]);
  });
});

describe("a plugin in the repository itself", () => {
  test("is named by a folder under vienna.toml's, and kept by repository", () => {
    const toml = '[plugins.x]\npath = "./.vienna/plugins/my x/"';
    const at = (repo: string, folder: string) =>
      parseManifest(toml, { repo, folder }).plugins[0];
    expect(at("me/proofs", "spec/")).toEqual({
      name: "x",
      descriptor:
        "vienna-repo:///me%2Fproofs/spec/.vienna/plugins/my%20x/plugin.json",
      path: ".vienna/plugins/my x",
      settings: null,
    });
    expect(at("you/proofs", "spec/")?.descriptor).not.toBe(
      at("me/proofs", "spec/")?.descriptor,
    );
    for (const path of ["/etc", "..", "a/../../b", "", "."])
      expect(parseManifest(`[plugins.x]\npath = "${path}"`).plugins).toEqual(
        [],
      );
  });

  test("has its files read from the repository, and no other", async () => {
    const asked: string[] = [];
    const fetchFile = fetcher("me/proofs", async (path) => {
      asked.push(path);
      return new TextEncoder().encode("code");
    });
    const json = repositoryUrl("me/proofs", ".vienna/my x/plugin.json");
    const at = (relative: string) =>
      fetchFile(new URL(relative, json).href).then((r) => r.text());
    expect(await at("worker.js")).toBe("code");
    expect(await at("../lib/a%23b.js")).toBe("code");
    expect(asked).toEqual([".vienna/my x/worker.js", ".vienna/lib/a#b.js"]);
    // Climbed out, or another repository's.
    expect(at("../../../you%2Fproofs/x.js")).rejects.toThrow(/isn't in this/);
    expect(fetchFile(repositoryUrl("you/proofs", "x.js"))).rejects.toThrow(
      /isn't in this repository/,
    );
    expect(asked).toHaveLength(2);
  });

  test("may pin a file in the repository; a plugin elsewhere may not", () => {
    const json = repositoryUrl("me/proofs", ".vienna/x/plugin.json");
    const spec = { url: "add.wasm", sha256: "" };
    expect(resourceUrl(spec, json).href).toBe(
      repositoryUrl("me/proofs", ".vienna/x/add.wasm"),
    );
    expect(() =>
      resourceUrl({ ...spec, url: json }, "https://example.org/plugin.json"),
    ).toThrow(/isn't served over https/);
    expect(() =>
      resourceUrl({ ...spec, url: "http://example.org/a" }, json),
    ).toThrow(/isn't served over https/);
  });
});

describe("a command's progress", () => {
  const setUp = () => {
    let told = 0;
    const sent: Array<{ id: string; params: { workDoneToken: string } }> = [];
    const host = new PluginHost("r", {
      project: () => [],
      rootUri: "file:///r/",
      onDiagnostics() {},
      onStopped() {},
      ask: async () => true,
      say() {},
      onWork: () => told++,
      caret: () => null,
      showDocument: () => false,
      onPanelClosed() {},
      onViewClosed() {},
      leaveView() {},
      viewLayout: () => ({ split: false }),
      checkEverything() {},
      applyEdits() {},
    });
    const running = {
      loaded: { descriptor: { title: "T" } },
      commands: new Map<string, { settle(answer: object): void }>(),
      client: { initializing: Promise.resolve() },
      sandbox: { send: (message: string) => sent.push(JSON.parse(message)) },
    };
    const inner = host as unknown as {
      running: unknown[];
      execute(r: unknown, command: string): Promise<void>;
      progressed(r: unknown, params: unknown): void;
    };
    inner.running = [running];
    return {
      host,
      told: () => told,
      /** Run a command: its token, and its answer. */
      run: async () => {
        const done = inner.execute(running, "Export");
        await Promise.resolve();
        const { id, params } = sent.at(-1) as (typeof sent)[number];
        return {
          token: params.workDoneToken,
          answer: async (answer: object) => {
            running.commands.get(id)?.settle(answer);
            await done;
          },
        };
      },
      say: (token: unknown, value: unknown) =>
        inner.progressed(running, { token, value }),
    };
  };

  test("is said as the plugin tells it, what a report leaves out kept", async () => {
    const { host, run, say } = setUp();
    const { token } = await run();
    expect(host.work()).toBeNull();
    say(token, { kind: "begin", title: "Exporting…" });
    expect(host.work()).toEqual({ label: "T: Exporting…" });
    say(token, { kind: "report", message: "page 3", percentage: 120 });
    say(token, { kind: "report", percentage: 41.6 });
    expect(host.work()).toEqual({
      label: "T: Exporting… page 3",
      done: 42,
      total: 100,
      percent: true,
    });
    say(token, { kind: "end" });
    expect(host.work()).toBeNull();
  });

  test("goes when the command is answered, even with an error", async () => {
    const { host, told, run, say } = setUp();
    for (const answer of [{ result: null }, { error: new Error("no") }]) {
      const { token, answer: settle } = await run();
      say(token, { kind: "begin", title: "Exporting…" });
      const before = told();
      await settle(answer).catch(() => {});
      expect(host.work()).toBeNull();
      expect(told()).toBe(before + 1);
      // Too late.
      say(token, { kind: "begin", title: "Exporting…" });
      expect(host.work()).toBeNull();
    }
  });

  test("is only for a command under way, and never thrown over", async () => {
    const { host, told, run, say } = setUp();
    say("mine", { kind: "begin", title: "Watching you" });
    const { token } = await run();
    say(token, null);
    say(token, { kind: "report", message: "not begun" });
    say(token, { kind: "other" });
    expect(host.work()).toBeNull();
    expect(told()).toBe(0);
  });
});

describe("a plugin's files, read and saved", () => {
  const setUp = (files: string[]) => {
    const saved: Array<[string, string, string]> = [];
    const host = new PluginHost("r", {
      project: () => [],
      rootUri: "file:///r/",
      onDiagnostics() {},
      onStopped() {},
      ask: async () => true,
      say() {},
      caret: () => null,
      showDocument: () => false,
      onPanelClosed() {},
      onViewClosed() {},
      leaveView() {},
      viewLayout: () => ({ split: false }),
      checkEverything() {},
      applyEdits() {},
      readFile: async (path) => {
        if (path === "big.png")
          throw new Error("big.png is 26.0 MB: too large.");
        return path === "fig.png" ? new Uint8Array([1, 2, 3]) : null;
      },
      saveFile: (name, bytes, type) =>
        saved.push([name, new TextDecoder().decode(bytes), type]),
      listFiles: () => ["fig.png", "fonts/My Font.otf", "notes.txt"],
    });
    const running = {
      loaded: { descriptor: { title: "T", files } },
      commands: new Map<string, { settle(): void; progress: unknown }>(),
    };
    const inner = host as unknown as {
      saveFile(r: unknown, p: unknown): { result?: unknown; error?: unknown };
      readFile(r: unknown, p: unknown): Promise<unknown>;
      listFiles(r: unknown): string[];
    };
    return {
      running,
      saved,
      save: (params: unknown) => inner.saveFile(running, params),
      read: (uri: string) => inner.readFile(running, { uri }),
      list: () => inner.listFiles(running),
    };
  };
  const base64 = btoa("%PDF-1.7");

  test("a save is taken only while a command the person ran is under way", () => {
    const { running, saved, save } = setUp(["*"]);
    const params = {
      name: "paper/main.pdf",
      base64,
      type: "application/pdf",
    };
    expect(save(params).error).toMatchObject({
      message: "A plugin saves a file only for a command you ran.",
    });
    running.commands.set("command-1", { settle() {}, progress: null });
    expect(save(params).result).toEqual({ saved: true });
    // A file's name, never a path.
    expect(saved).toEqual([["main.pdf", "%PDF-1.7", "application/pdf"]]);
    // Not base64: said so, not thrown.
    expect(save({ name: "x.pdf", base64: "%%%" }).error).toMatchObject({
      message: "vienna/saveFile wants base64, and was given something else.",
    });
    expect(saved.length).toBe(1);
  });

  test("a listing is of the files the plugin sees, by URI", () => {
    expect(setUp(["*.png", "*.otf"]).list()).toEqual([
      "file:///r/fig.png",
      "file:///r/fonts/My%20Font.otf",
    ]);
  });

  test("a read is of a file the plugin sees, and says why one is refused", async () => {
    const { read } = setUp(["*.png"]);
    expect(await read("file:///r/fig.png")).toEqual({
      base64: btoa("\x01\x02\x03"),
    });
    expect(await read("file:///r/gone.png")).toBeNull();
    await expect(read("file:///r/big.png")).rejects.toThrow("26.0 MB");
    await expect(read("file:///r/notes.txt")).rejects.toThrow(
      "isn't one of the files the plugin sees",
    );
    await expect(read("file:///elsewhere/fig.png")).rejects.toThrow(
      "wants the uri of a repository file",
    );
  });
});

describe("a plugin's cache", () => {
  const host = new PluginHost("r", {
    project: () => [],
    rootUri: "file:///r/",
    onDiagnostics() {},
    onStopped() {},
    ask: async () => true,
    say() {},
    caret: () => null,
    showDocument: () => false,
    onPanelClosed() {},
    onViewClosed() {},
    leaveView() {},
    viewLayout: () => ({ split: false }),
    checkEverything() {},
    applyEdits() {},
  });
  const inner = host as unknown as {
    cache(r: unknown, method: string, p: unknown): Promise<unknown>;
  };
  const plugin = (descriptor: string, permissions = ["cache"]) => ({
    loaded: {
      ref: { descriptor },
      descriptor: { title: "T", permissions, resources: [] },
    },
  });
  const a = plugin("https://example.org/a/plugin.json");
  const b = plugin("https://example.org/b/plugin.json");
  const get = (r: unknown, key: unknown) =>
    inner.cache(r, "vienna/cache/get", { key });
  const put = (r: unknown, key: unknown, base64: unknown) =>
    inner.cache(r, "vienna/cache/put", { key, base64 });

  test("gives back what the plugin kept, and nothing it didn't", async () => {
    expect(await get(a, "tl2026/bussproofs.sty")).toBeNull();
    expect(await put(a, "tl2026/bussproofs.sty", btoa("\\def"))).toBeNull();
    expect(await get(a, "tl2026/bussproofs.sty")).toEqual({
      base64: btoa("\\def"),
    });
  });

  test("is each plugin's own", async () => {
    await put(a, "shared-name", btoa("a's"));
    expect(await get(b, "shared-name")).toBeNull();
  });

  test("can be measured, and cleared, a plugin's alone", async () => {
    const c = plugin("https://example.org/d/plugin.json");
    const d = plugin("https://example.org/e/plugin.json");
    await put(c, "one", btoa("12345"));
    await put(c, "two", btoa("678"));
    await put(d, "one", btoa("x"));
    const sizes = host as unknown as {
      cacheSize(p: unknown): Promise<{ count: number; bytes: number }>;
      clearCache(p: unknown): Promise<void>;
    };
    expect(await sizes.cacheSize(c.loaded)).toEqual({ count: 2, bytes: 8 });
    await sizes.clearCache(c.loaded);
    expect(await sizes.cacheSize(c.loaded)).toEqual({ count: 0, bytes: 0 });
    expect(await get(c, "one")).toBeNull();
    expect(await get(d, "one")).toEqual({ base64: btoa("x") });
  });

  test("is only for a plugin that asks for the permission", async () => {
    const asksNot = plugin("https://example.org/c/plugin.json", []);
    await expect(get(asksNot, "k")).rejects.toThrow('the "cache" permission');
    await expect(put(asksNot, "k", btoa("x"))).rejects.toThrow(
      "keeps nothing",
    );
  });

  test("wants a key, and base64 to keep", async () => {
    await expect(get(a, "")).rejects.toThrow("wants a key");
    await expect(get(a, "x".repeat(513))).rejects.toThrow("at most 512");
    await expect(put(a, "k", 3)).rejects.toThrow("wants base64");
    await expect(put(a, "k", "%%%")).rejects.toThrow("wants base64");
  });

  test("keeps at most 32 MB, refusing more before decoding it", async () => {
    const limit = 4 * Math.ceil((32 * 2 ** 20) / 3);
    // Not base64 at all: had it been decoded, it would say so.
    await expect(put(a, "k", "%".repeat(limit + 1))).rejects.toThrow(
      "at most 32 MB",
    );
    // A byte over, which its length can't show.
    await expect(
      put(a, "k", Buffer.alloc(32 * 2 ** 20 + 1).toString("base64")),
    ).rejects.toThrow("at most 32 MB");
    expect(await get(a, "k")).toBeNull();
  });

  test("is shown in the settings for a plugin with pinned resources too", () => {
    const loaded = (permissions: string[], resources: unknown[]) => ({
      ref: { descriptor: "https://example.org/p/plugin.json" },
      descriptor: { title: "T", permissions, resources, configuration: [] },
    });
    const shown = host as unknown as {
      loaded: unknown[];
      configurable(): Array<{ caches: boolean }>;
    };
    shown.loaded = [
      loaded([], [{ url: "c.wasm", sha256: "0".repeat(64) }]),
      loaded(["cache"], []),
      loaded([], []),
    ];
    expect(shown.configurable().map((p) => p.caches)).toEqual([true, true]);
    shown.loaded = [];
  });
});

describe("plugin settings", () => {
  const configuration = {
    properties: {
      routing: {
        type: "string",
        enum: ["orthogonal", "splines"],
        enumItemLabels: ["Orthogonal", "Splines"],
        default: "orthogonal",
        title: "Edges",
        description: "How edges are drawn.",
      },
      fold: { type: "boolean", default: true },
      depth: { type: "integer", minimum: 1, maximum: 5, default: 2 },
      name: { type: "string" },
      colours: { type: "object", default: { a: 1 } },
    },
  };
  const specs = parseConfiguration(configuration, "x");

  test("are read from the plugin's schema, each kind it knows", () => {
    expect(specs.map((s) => [s.key, s.kind, s.default])).toEqual([
      ["routing", "choice", "orthogonal"],
      ["fold", "boolean", true],
      ["depth", "number", 2],
      ["name", "string", ""],
      // A kind this Vienna doesn't draw is kept, its value passed on.
      ["colours", "other", { a: 1 }],
    ]);
    const routing = specs[0];
    expect(routing?.kind === "choice" && routing.choices[1]?.label).toBe(
      "Splines",
    );
    expect(routing?.title).toBe("Edges");
    expect(() => parseConfiguration([], "x")).toThrow(/isn't an object/);
    expect(() =>
      parseConfiguration({ properties: { "a b": {} } }, "x"),
    ).toThrow(/a b/);
    expect(parseConfiguration(undefined, "x")).toEqual([]);
  });

  test("are the person's, else the repository's, else the default", () => {
    expect(effective(specs, null, {})).toEqual({
      routing: "orthogonal",
      fold: true,
      depth: 2,
      name: "",
      colours: { a: 1 },
    });
    const values = effective(
      specs,
      { routing: "splines", depth: 9, colours: { b: 2 } },
      { depth: 3, fold: "yes" },
    );
    // A value a setting doesn't allow is passed over.
    expect(values).toEqual({
      routing: "splines",
      fold: true,
      depth: 3,
      name: "",
      colours: { b: 2 },
    });
    expect(section(values, "routing")).toBe("splines");
    expect(section(values, undefined)).toBe(values);
    expect(section(values, "missing")).toBe(null);
  });
});

describe("the consent dialog", () => {
  const descriptor = "https://example.org/p/plugin.json";
  const sha256 = "0".repeat(64);

  test("says how much is downloaded, or that a size isn't given", () => {
    expect(
      downloadsText(
        [{ url: "https://cdn.example/c.wasm", sha256, size: 2_000_000 }],
        descriptor,
        true,
      ),
    ).toBe(
      "Has Vienna download c.wasm from cdn.example (2.0 MB), once, each checked against a fixed hash.",
    );
    expect(
      downloadsText(
        [
          { url: "https://cdn.example/c.wasm", sha256, size: 2_000_000 },
          { url: "https://fonts.example/f.otf", sha256 },
        ],
        descriptor,
        true,
      ),
    ).toBe(
      "Has Vienna download c.wasm from cdn.example (2.0 MB); f.otf from fonts.example (size not given), once, each checked against a fixed hash.",
    );
  });

  test('says "once" only where this browser keeps the files', () => {
    const resources = [{ url: "c.wasm", sha256, size: 1_000_000 }];
    expect(downloadsText(resources, descriptor, false)).toBe(
      "Has Vienna download c.wasm from example.org (1.0 MB) on every visit, each checked against a fixed hash.",
    );
    expect(downloadsText(resources, descriptor, null)).toBe(
      "Has Vienna download c.wasm from example.org (1.0 MB), each checked against a fixed hash.",
    );
  });

  test("says edits are only suggestions unless a plugin may edit", () => {
    const asking = (permissions: string[]) =>
      ({ descriptor: { permissions } }) as never;
    expect(noteText([asking([])])).toContain(
      "its edits are only suggestions. ",
    );
    expect(noteText([asking([]), asking(["edit"])])).toContain(
      "its edits are only suggestions unless it may change your files.",
    );
  });
});

describe("a plugin starting while its files download", () => {
  const realFetch = globalThis.fetch;
  const starting = async () => {
    // Its own, not one fetched already this session.
    const bytes = new TextEncoder().encode(`file ${Math.random()}`);
    const said: Array<string | null> = [];
    const host = new PluginHost("starting", {
      project: () => [],
      rootUri: "file:///r/",
      onDiagnostics() {},
      onStopped() {},
      ask: async () => true,
      say: (message) => said.push(message),
      caret: () => null,
      showDocument: () => false,
      onPanelClosed() {},
      onViewClosed() {},
      leaveView() {},
      viewLayout: () => ({ split: false }),
      checkEverything() {},
      applyEdits() {},
    });
    // A file that comes when let: its download under way till then.
    let arrive: () => void = () => {};
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches++;
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return new Response(bytes);
    }) as unknown as typeof fetch;
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes),
    );
    const sha256 = [...digest]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const where = `https://example.org/${Math.random()}/`;
    const plugin = {
      ref: { descriptor: `${where}plugin.json` },
      hash: "h",
      code: "",
      descriptor: {
        title: "Slow",
        permissions: [],
        network: [],
        languages: [],
        resources: [{ url: `${where}big.wasm`, sha256, size: bytes.length }],
      },
    } as never;
    // Its sandbox can't start here (no page): trying to is what's told.
    const tried = () => said.some((m) => m?.startsWith("Couldn't start"));
    return {
      host,
      plugin,
      tried,
      arrive: () => arrive(),
      fetches: () => fetches,
    };
  };
  const tick = () => new Promise((r) => setTimeout(r, 10));

  test("still allowed when they've come, it's started, once", async () => {
    try {
      const { host, plugin, tried, arrive, fetches } = await starting();
      const first = host.decide([plugin], true);
      await tick();
      // Run again meanwhile: the one starting is left to start.
      await host.decide([plugin], true);
      expect(fetches()).toBe(1);
      arrive();
      await first;
      expect(tried()).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("run with another, then stopped: the other doesn't start", async () => {
    try {
      const { host, plugin, tried, arrive } = await starting();
      const other = {
        ...(plugin as object),
        ref: { descriptor: "https://example.org/other/plugin.json" },
        descriptor: {
          ...(plugin as { descriptor: object }).descriptor,
          title: "Other",
          resources: [],
        },
      } as never;
      const first = host.decide([plugin, other], true);
      await tick();
      await host.decide([plugin, other], false);
      arrive();
      await first;
      expect(tried()).toBe(false);
      expect(host.isRunning(other)).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("stopped meanwhile, it gives up once they've come", async () => {
    try {
      const { host, plugin, tried, arrive } = await starting();
      const first = host.decide([plugin], true);
      await tick();
      await host.decide([plugin], false);
      arrive();
      await first;
      expect(tried()).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
