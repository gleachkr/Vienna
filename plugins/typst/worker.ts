// "Typst": a Vienna plugin for writing about the project in Typst. It
// declares .typ files (plugin.json `languages`), so they're listed and
// edited as plain text; compiles each document a moment after it changes,
// with typst.ts (Typst's compiler built for the web), and publishes the
// compiler's diagnostics on the files; and draws the document beside the
// editor in its Preview view (view.ts).
//
// The compiler is WebAssembly, too large to send with the plugin, so
// plugin.json pins it, the renderer and the fonts as resources (fetched
// by Vienna from a CDN, checked against their hashes, kept); only typst.ts'
// small JavaScript glue is bundled here. Packages (`@preview/...`) come
// from Typst's registry, the one host plugin.json declares.
//
// A document is a .typ file no other includes or imports (project.ts):
// each is compiled when a file it reaches, or reads, changes. The view
// shows the one reaching the file at the caret.
//
// The plugin sees every file (plugin.json `files`): text files come as
// they change, as to any plugin; anything else (an image, a .bib) it asks
// Vienna for (`vienna/readFile`). The compiler reads mid-compile, while
// asking is asynchronous, so files a document names (its string literals
// that look like file names) are asked for before it's compiled; a file
// it reads that wasn't foreseen (a computed path) is asked for after, and
// the document compiled again. A document waiting for files keeps its
// last report meanwhile. The compiler keeps a failed read, so files are
// given to it as shadows (`map_shadow`), which it doesn't.
//
// The project's theorems are cited by the package `@vienna/project`
// (cite.ts), given the same way: its data, the theorems as the Blueprint
// plugin's reader reads them from the .mm0 and .auf files and Aufbau's
// reports (`vienna/diagnostics`, "project"), is written again when they
// change, and the documents importing it compiled again. A click on a
// cited theorem in the preview shows it in the editor.

import type { WorkerVienna } from "@aufbau/vienna-plugin";
import initRenderer, {
  type RenderSession,
  type TypstRenderer,
  TypstRendererBuilder,
} from "@myriaddreamin/typst-ts-renderer";
import initCompiler, {
  type TypstCompiler,
  TypstCompilerBuilder,
} from "@myriaddreamin/typst-ts-web-compiler";
import type * as lsp from "vscode-languageserver-protocol";
import {
  type Blueprint,
  type BlueprintNode,
  blueprint,
  type Notation,
  notationOf,
  type Report,
  reportOf,
} from "../blueprint/graph";
import {
  type Citations,
  citationProblems,
  citationsOf,
  LIBRARY,
  MANIFEST,
  PACKAGE_DIR,
} from "./cite";
import { shownStatement } from "./display";
import type { FromView, ToView } from "./messages";
import {
  diagnosticsOf,
  documentFor,
  documentsOf,
  includesComputed,
  lineStarts,
  pathOf,
  pathsNamedIn,
  type TypstDiagnostic,
  uriOf,
} from "./project";
import { Tinymist, toBase64 } from "./tinymist";

declare const vienna: WorkerVienna;

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

let root = "file:///";
/** The text files, by Typst path: the .typ files, and others it may read. */
const files = new Map<string, { text: string; version: number }>();
const isTyp = (path: string) => path.endsWith(".typ");
/** The .typ files' texts, by path. */
const typTexts = () =>
  new Map(
    [...files].filter(([path]) => isTyp(path)).map(([p, f]) => [p, f.text]),
  );
/** Changed since last compiled. */
const dirty = new Set<string>();
/**
 * What each document's last compile said, by file, and the version of each
 * file it was said of: published with that, so Vienna drops what's about
 * an older text than it has (a document waiting for files keeps its last).
 */
const reports = new Map<
  string,
  {
    said: Map<string, lsp.Diagnostic[]>;
    versions: Map<string, number | undefined>;
  }
>();
/** The files each document reached when last compiled. */
const reaches = new Map<string, ReadonlySet<string>>();
/** Each document's last good compile. */
const artifacts = new Map<string, Uint8Array>();
/** Documents that don't compile as they are now. */
const failing = new Set<string>();
/** Files given diagnostics, to clear when they have none. */
const marked = new Set<string>();
const views = new Set<string>();
let caret: string | null = null;
/** The .typ file last edited: what "Export PDF" exports, failing a caret. */
let edited: string | null = null;
const EXPORT_PDF = "Export PDF";
/** What the view shows (document "": that there's no .typ file). */
let shown: {
  document: string;
  artifact: Uint8Array | undefined;
  stale: boolean;
} | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

interface Engine {
  compiler: TypstCompiler;
  renderer: TypstRenderer;
  session: RenderSession;
  /** The sources the compiler has, by path. */
  given: Map<string, string>;
  /** The compiler's token types, by its index: their index in LEGEND. */
  tokenTypes: number[];
}

/**
 * The semantic tokens legend: typst.ts' own (Typst's parser names them).
 * Declared before the compiler loads; tokens are mapped onto it by name.
 */
const LEGEND = {
  tokenTypes: [
    "comment",
    "string",
    "keyword",
    "operator",
    "number",
    "function",
    "decorator",
    "bool",
    "punctuation",
    "escape",
    "link",
    "raw",
    "label",
    "ref",
    "heading",
    "marker",
    "term",
    "delim",
    "pol",
    "error",
    "text",
  ],
  tokenModifiers: ["strong", "emph", "math"],
};
let engine: Promise<Engine> | null = null;
let failure: string | null = null;

/** Aufbau's reports on the .mm0 and .auf files, by URI. */
const checked = new Map<string, Report>();
/** The project's theorems as last read, and as the package has them. */
let print: Blueprint | null = null;
let citations: Citations | null = null;
let citationsJson = "";
/** The reading the compiler was last given. */
let givenCitations: Citations | null = null;
/** The theory or a report changed since the theorems were read. */
let theoriesChanged = true;
const PACKAGE_DATA = `${PACKAGE_DIR}/data.json`;
const isTheory = (path: string) => /\.(mm0|auf)$/.test(path);
const citesProject = (text: string) => text.includes("@vienna/project");

/** Files' bytes from Vienna (`vienna/readFile`), null where there's none. */
const fetched = new Map<string, Uint8Array | null>();
/** Asked for, not yet answered: each the one question under way. */
const fetching = new Map<string, Promise<void>>();
/** Why Vienna wouldn't give a file (too large, say), by path. */
const refused = new Map<string, string>();
/** What the compiler was given as each shadow: a text, or bytes. */
const shadowed = new Map<string, string | Uint8Array>();
/** Read by the compile under way, and not to be had. */
const missed = new Set<string>();
/** The files each document reads, beyond those it includes. */
const reads = new Map<string, Set<string>>();

let nextId = 1;
/** Answers awaited to our requests, by id. */
const waiting = new Map<
  string,
  { resolve: (result: unknown) => void; reject: (error: unknown) => void }
>();

/**
 * How long an answer is waited for, in seconds; then the request fails (a
 * file not read is as if there were none, saying so).
 */
const PATIENCE = 60;

function request(method: string, params: unknown): Promise<unknown> {
  const id = `typst-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      waiting.delete(id);
      reject(
        new Error(`Vienna didn't answer ${method} in ${PATIENCE} seconds.`),
      );
    }, PATIENCE * 1000);
    waiting.set(id, {
      resolve: (result) => {
        clearTimeout(timeout);
        resolve(result);
      },
      reject: (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    });
  });
}

/** Bytes from base64. */
const fromBase64 = (base64: string) =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

const encoder = new TextEncoder();

/**
 * Make a file the compiler may read ready, if it can be: a text file this
 * plugin has, or one fetched. False if it's neither (yet).
 */
function provide(typst: Engine, path: string): boolean {
  const file = isTyp(path) ? undefined : files.get(path);
  const given: string | Uint8Array | null | undefined =
    file?.text ?? fetched.get(path);
  if (given == null) return false;
  if (shadowed.get(path) !== given) {
    typst.compiler.map_shadow(
      path,
      typeof given === "string" ? encoder.encode(given) : given,
    );
    shadowed.set(path, given);
  }
  return true;
}

/**
 * Ask Vienna for files (or wait for the answers already asked for, by
 * Tinymist say); then compile what reads them again, a document waiting
 * for them, whatever the answer. (Files asked again on the chance
 * there's one now: `lookFor`.)
 */
function ask(paths: Iterable<string>): void {
  const fresh = [...paths].filter((p) => !fetched.has(p));
  if (!fresh.length) return;
  void Promise.all(fresh.map(fetchFile)).then(() => {
    for (const path of fresh) dirty.add(path);
    schedule(0);
  });
}

/**
 * A file's bytes asked of Vienna, kept in `fetched` (null: none); asked
 * once while a question is under way.
 */
function fetchFile(path: string): Promise<void> {
  if (fetched.has(path)) return Promise.resolve();
  let asked = fetching.get(path);
  if (asked) return asked;
  asked = (async () => {
    try {
      const answer = (await request("vienna/readFile", {
        uri: uriOf(path, root),
      })) as { base64: string } | null;
      fetched.set(path, answer ? fromBase64(answer.base64) : null);
    } catch (error) {
      // Not one Vienna will give: as if there were none, saying why.
      fetched.set(path, null);
      const why = (error as { message?: unknown } | null)?.message;
      if (typeof why === "string") refused.set(path, why);
    } finally {
      fetching.delete(path);
    }
  })();
  fetching.set(path, asked);
  return asked;
}

/**
 * Tinymist, Typst's language server (tinymist.ts), if the setting asks:
 * its completions answer outside a citation's name, and it answers the
 * features below in .typ files, offered (registered with Vienna) while
 * it runs. Its diagnostics are left out: the build pinned has no fonts,
 * and can be given none, so it reports every formula ("no font could be
 * found") and font.
 */
let useTinymist = false;
let tinymist: Promise<Tinymist> | null = null;
/** Tinymist once started: the files' sync goes straight to it. */
let running: Tinymist | null = null;
/** Counts the starts and stops: a start no longer the last is let go. */
let tinymistTurns = 0;

/** Tinymist's features, which Vienna's editor asks for in .typ files. */
const TINYMIST_FEATURES: Record<string, object> = {
  "textDocument/hover": {},
  "textDocument/definition": {},
  "textDocument/references": {},
  "textDocument/rename": {},
  "textDocument/formatting": {},
  "textDocument/documentSymbol": {},
  "textDocument/signatureHelp": {
    triggerCharacters: ["(", ","],
    retriggerCharacters: [")"],
  },
};

/** Whether its features are registered with Vienna. */
let offered = false;

/** The plugin's own completion triggers: a citation's name. */
const TRIGGERS = ['"'];

function offerTinymist(on: boolean, server?: Tinymist): void {
  if (on === offered) return;
  offered = on;
  // Completion too: Tinymist's trigger characters (`.` after `#calc`,
  // say) with the plugin's own.
  const triggers = new Set([
    ...TRIGGERS,
    ...(server?.capabilities.completionProvider?.triggerCharacters ?? []),
  ]);
  const features: Record<string, object> = {
    ...TINYMIST_FEATURES,
    "textDocument/completion": { triggerCharacters: [...triggers] },
  };
  const methods = Object.keys(features);
  void (
    on
      ? request("client/registerCapability", {
          registrations: methods.map((method) => ({
            id: method,
            method,
            registerOptions: features[method],
          })),
        })
      : request("client/unregisterCapability", {
          unregisterations: methods.map((method) => ({ id: method, method })),
        })
  ).catch(() => {});
}

function setSettings(raw: unknown): void {
  const on = (raw as { tinymist?: unknown } | null)?.tinymist === true;
  if (on === useTinymist) return;
  useTinymist = on;
  if (on) startTinymist();
  else {
    // Stopped, and freed once it has started.
    void tinymist?.then(
      (server) => server.dispose(),
      () => {},
    );
    tinymist = null;
    running = null;
    tinymistTurns++;
    offerTinymist(false);
  }
}

function startTinymist(): void {
  if (tinymist) return;
  const turn = ++tinymistTurns;
  const started = (async () => {
    const all = await vienna.resources();
    let wasm: ArrayBuffer | undefined;
    for (const [url, bytes] of all)
      if (url.endsWith("tinymist_bg.wasm")) wasm = bytes;
    if (!wasm) throw new Error("plugin.json pins no tinymist_bg.wasm.");
    const server = await Tinymist.start(wasm, root, {
      read: readForTinymist,
      resolvePackage: (spec, context) =>
        fetchPackage(spec, context as Parameters<typeof fetchPackage>[1]),
      publish: () => {},
    });
    // Turned off while it started: setSettings frees it.
    if (turn !== tinymistTurns) return server;
    // The .typ files as they are now; their sync goes straight to it from
    // here, so what came while it started isn't passed on too, older.
    for (const [path, file] of files)
      if (isTyp(path))
        server.notify("textDocument/didOpen", {
          textDocument: {
            uri: uriOf(path, root),
            languageId: "typst",
            version: file.version,
            text: file.text,
          },
        });
    running = server;
    offerTinymist(true, server);
    return server;
  })();
  tinymist = started;
  started.catch((error) => {
    if (tinymist !== started) return;
    send({
      method: "window/showMessage",
      params: {
        type: 1,
        message: `Tinymist didn't start: ${error instanceof Error ? error.message : error}`,
      },
    });
  });
}

/** Pass a notification on to Tinymist, if it has started. */
function toTinymist(method: string, params: unknown): void {
  running?.notify(method, params);
}

/**
 * A file for Tinymist, by URI: the package's own (@vienna/project) and
 * packages fetched, in memory; a text file this plugin has; else asked of
 * Vienna. Or why it can't be had.
 */
async function readForTinymist(
  uri: string,
): Promise<Uint8Array | { error: string }> {
  const none = { error: "There's no such file in the repository." };
  if (uri.startsWith("file:///@memory/")) {
    const path = decodeURIComponent(uri.slice("file://".length));
    if (path === `${PACKAGE_DIR}/typst.toml`) return encoder.encode(MANIFEST);
    if (path === `${PACKAGE_DIR}/lib.typ`) return encoder.encode(LIBRARY);
    if (path === PACKAGE_DATA)
      return encoder.encode(JSON.stringify(currentCitations()));
    return packageFiles.get(path) ?? none;
  }
  const path = pathOf(uri, root);
  if (!path) return none;
  const text = files.get(path)?.text;
  if (text !== undefined) return encoder.encode(text);
  await fetchFile(path);
  const bytes = fetched.get(path);
  if (bytes) return bytes;
  const why = refused.get(path);
  return why ? { error: why } : none;
}

/** Packages' files, as the registry gave them, by path. */
const packageFiles = new Map<string, Uint8Array>();
const packageDirs = new Map<string, string | undefined>();

/**
 * A package, fetched (synchronously: the compiler asks mid-compile) and
 * unpacked into memory; its folder there, or undefined if there's none.
 */
function fetchPackage(
  spec: { namespace: string; name: string; version: string },
  context: {
    untar(
      data: Uint8Array,
      cb: (path: string, data: Uint8Array) => void,
    ): void;
  },
): string | undefined {
  // The project's theorems: the package this plugin gives (cite.ts).
  if (spec.namespace === "vienna")
    return spec.name === "project" && spec.version === "0.1.0"
      ? PACKAGE_DIR
      : undefined;
  if (spec.namespace !== "preview") return undefined;
  const key = `${spec.name}-${spec.version}`;
  if (packageDirs.has(key)) return packageDirs.get(key);
  const dir = `/@memory/packages/preview/${spec.name}/${spec.version}`;
  let found: string | undefined;
  try {
    const request = new XMLHttpRequest();
    request.open(
      "GET",
      `https://packages.typst.org/preview/${key}.tar.gz`,
      false,
    );
    request.responseType = "arraybuffer";
    request.send();
    if (request.status === 200) {
      context.untar(
        new Uint8Array(request.response as ArrayBuffer),
        (path: string, data: Uint8Array) =>
          packageFiles.set(`${dir}/${path}`, data),
      );
      found = dir;
    }
  } catch {
    // Offline, say: the compiler reports the package missing.
  }
  packageDirs.set(key, found);
  return found;
}

/**
 * `make()`, with `Function` making only the few functions typst.ts' builder
 * makes from strings: placeholders, replaced once the access model and
 * registry are set. The sandbox doesn't evaluate strings ('unsafe-eval'),
 * so the real `Function` would throw; any other string still does.
 */
function withoutEval<T>(make: () => T): T {
  const real = globalThis.Function;
  const made: Record<string, (...args: unknown[]) => unknown> = {
    "return 0": () => 0,
    "return true": () => true,
    "path\0return path": (path) => path,
  };
  globalThis.Function = ((...args: string[]) => {
    const known = made[args.join("\0")];
    if (known) return known;
    const thrown = /^throw new Error\('([^']*)'\)$/.exec(args.join(""));
    if (thrown)
      return () => {
        throw new Error(thrown[1]);
      };
    throw new EvalError(
      `typst.ts asked to evaluate ${JSON.stringify(args)}.`,
    );
  }) as unknown as FunctionConstructor;
  try {
    return make();
  } finally {
    globalThis.Function = real;
  }
}

const FONT = /\.(otf|ttf|ttc|otc)$/i;

/** The repository's font files' bytes; any it won't give, left out. */
async function repositoryFonts(): Promise<Uint8Array[]> {
  const fonts = await Promise.all(
    [...(await listed())]
      .filter((path) => FONT.test(path))
      .map(async (path) => {
        try {
          const answer = (await request("vienna/readFile", {
            uri: uriOf(path, root),
          })) as {
            base64: string;
          } | null;
          return answer ? fromBase64(answer.base64) : null;
        } catch {
          return null;
        }
      }),
  );
  return fonts.filter((f) => f !== null);
}

async function start(): Promise<Engine> {
  const all = await vienna.resources();
  const ending = (end: string) => {
    for (const [url, bytes] of all) if (url.endsWith(end)) return bytes;
    throw new Error(`plugin.json pins no ${end}.`);
  };
  await initCompiler({
    module_or_path: ending("typst_ts_web_compiler_bg.wasm"),
  });
  await initRenderer({ module_or_path: ending("typst_ts_renderer_bg.wasm") });
  const builder = withoutEval(() => new TypstCompilerBuilder());
  await builder.set_access_model(
    {},
    (path: string) => (packageFiles.has(path) ? 1 : 0),
    () => true,
    (path: string) => path,
    // Reached only for what isn't a shadow: a package's file, or a miss.
    (path: string) => {
      const data = packageFiles.get(path);
      if (!data && !path.startsWith("/@memory/")) missed.add(path);
      return data;
    },
  );
  await builder.set_package_registry(
    {},
    function (
      this: {
        untar(
          data: Uint8Array,
          cb: (path: string, data: Uint8Array) => void,
        ): void;
      },
      spec: { namespace: string; name: string; version: string },
    ) {
      return fetchPackage(spec, this);
    },
  );
  for (const [url, bytes] of all)
    if (FONT.test(url)) await builder.add_raw_font(new Uint8Array(bytes));
  // The repository's own fonts too (a `fonts/` folder, say), as the Typst
  // CLI takes `--font-path`: read once, when the compiler starts.
  for (const font of await repositoryFonts())
    await builder.add_raw_font(font);
  const compiler = await builder.build();
  const renderer = await withoutEval(
    () => new TypstRendererBuilder(),
  ).build();
  const legend = compiler.get_semantic_token_legend() as {
    tokenTypes: string[];
    tokenModifiers: string[];
  };
  if (legend.tokenModifiers.join() !== LEGEND.tokenModifiers.join())
    throw new Error("typst.ts' token modifiers aren't the ones declared.");
  compiler.map_shadow(`${PACKAGE_DIR}/typst.toml`, encoder.encode(MANIFEST));
  compiler.map_shadow(`${PACKAGE_DIR}/lib.typ`, encoder.encode(LIBRARY));
  compiler.map_shadow(
    PACKAGE_DATA,
    encoder.encode(JSON.stringify({ theorems: {}, names: {} })),
  );
  return {
    compiler,
    renderer,
    session: renderer.create_session(),
    given: new Map(),
    tokenTypes: legend.tokenTypes.map((name) =>
      LEGEND.tokenTypes.indexOf(name),
    ),
  };
}

/** Give the compiler a file's text, if it hasn't it. */
function give(typst: Engine, path: string, text: string): void {
  if (typst.given.get(path) === text) return;
  typst.compiler.add_source(path, text);
  typst.given.set(path, text);
}

/** A file's semantic tokens, by Typst's parser, in LEGEND's terms. */
async function tokens(
  path: string | null,
): Promise<{ data: number[] } | null> {
  const file = path && isTyp(path) ? files.get(path) : undefined;
  if (!path || !file || failure) return null;
  // The text as it is now, which the request is about, whatever follows.
  const { text: source } = file;
  engine ??= start();
  const typst = await engine;
  give(typst, path, source);
  const out = typst.compiler.get_semantic_tokens("utf-16", path, null) as {
    data: ArrayLike<number>;
  };
  const data = Array.from(out.data);
  // A type typst.ts names that LEGEND doesn't: plain text.
  const text = LEGEND.tokenTypes.indexOf("text");
  for (let i = 3; i < data.length; i += 5) {
    const type = typst.tokenTypes[data[i] as number] ?? -1;
    data[i] = type < 0 ? text : type;
  }
  return { data };
}

function schedule(delay = 200): void {
  clearTimeout(timer);
  timer = setTimeout(() => void update(), delay);
}

/** Forget what a document's compiles said: it's one no longer. */
function forget(document: string): void {
  reports.delete(document);
  reaches.delete(document);
  artifacts.delete(document);
  failing.delete(document);
  reads.delete(document);
}

async function update(): Promise<void> {
  if (![...files.keys()].some(isTyp)) {
    // None left: nothing said of them, nothing to show.
    for (const document of [...reports.keys(), ...reaches.keys()])
      forget(document);
    publish();
    if (views.size && shown?.document !== "") {
      shown = { document: "", artifact: undefined, stale: false };
      post({ kind: "waiting", message: "No .typ file to show." });
    }
    return;
  }
  if (failure) return;
  engine ??= start();
  let typst: Engine;
  try {
    typst = await engine;
  } catch (error) {
    failure = `Typst didn't start: ${error instanceof Error ? error.message : error}`;
    post({ kind: "waiting", message: failure });
    return;
  }
  compile(typst);
  show(typst);
}

/** The project's theorems as they stand: read again if they may have changed. */
function currentCitations(): Citations {
  if (citations && !theoriesChanged) return citations;
  theoriesChanged = false;
  const theories = new Map(
    [...files]
      .filter(([path]) => isTheory(path))
      .map(([path, f]) => [uriOf(path, root), f.text]),
  );
  print = blueprint(theories, checked, root);
  const read = (uri: string) => theories.get(uri);
  // A lemma reads with the theory its .auf pairs with.
  const theoryOf = (node: BlueprintNode) =>
    node.stated.uri.replace(/\.auf$/, ".mm0");
  const notations = new Map<string, Notation>();
  const notationFor = (uri: string) => {
    let notation = notations.get(uri);
    if (!notation) {
      notation = notationOf(theories, root, uri);
      notations.set(uri, notation);
    }
    return notation;
  };
  citations = citationsOf(
    print,
    (node) => notationFor(theoryOf(node)),
    (node) => shownStatement(theoryOf(node), node.name, read, root),
  );
  return citations;
}

/**
 * The package's data written again, if a document cites the theorems and
 * they have changed since the compiler was given them.
 */
function readTheorems(typst: Engine, texts: ReadonlyMap<string, string>) {
  if (![...texts.values()].some(citesProject)) return;
  const now = currentCitations();
  if (now === givenCitations) return;
  givenCitations = now;
  const json = JSON.stringify(now);
  if (json === citationsJson) return;
  citationsJson = json;
  typst.compiler.map_shadow(PACKAGE_DATA, encoder.encode(json));
  dirty.add(PACKAGE_DATA);
  running?.refresh([`file://${PACKAGE_DATA}`]);
}

const CITING = /(?<![\p{L}\p{N}_-])(theorem|thm)\(\s*"([^"\n]*)$/u;
const LAYING =
  /(?<![\p{L}\p{N}_-])(?:theorem-layout\(|layout:)\s*"([^"\n]*)$/u;

/**
 * Completions in a .typ file: a theorem's name inside `theorem("` or
 * `thm("`, a layout's after `layout: "`; null elsewhere.
 */
function completions(
  uri: string,
  position: lsp.Position,
): lsp.CompletionItem[] | null {
  const path = typPath(uri);
  const text = path ? files.get(path)?.text : undefined;
  const start =
    text === undefined ? undefined : lineStarts(text)[position.line];
  if (text === undefined || start === undefined) return null;
  const before = text.slice(start, start + position.character);
  const edit = (typed: string, newText: string) => ({
    range: {
      start: {
        line: position.line,
        character: position.character - typed.length,
      },
      end: position,
    },
    newText,
  });
  const laying = LAYING.exec(before);
  if (laying)
    return ["rule", "list", "inline"].map((name) => ({
      label: name,
      kind: 12,
      detail: "layout",
      textEdit: edit(laying[1] as string, name),
    }));
  const citing = CITING.exec(before);
  if (!citing) return null;
  const typed = citing[2] as string;
  const { theorems, names } = currentCitations();
  const nodes = new Map(print?.nodes.map((n) => [n.id, n]));
  const items: lsp.CompletionItem[] = [];
  for (const [name, ids] of Object.entries(names))
    for (const id of ids) {
      const t = theorems[id];
      if (!t) continue;
      const node = nodes.get(id);
      // A name had by more than one: each by its id.
      const label = ids.length === 1 ? name : id;
      items.push({
        label,
        kind: t.kind === "Definition" ? 12 : 3,
        detail: t.kind,
        documentation: [
          t.doc,
          node?.statement ? `$ ${node.statement} $` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        textEdit: edit(typed, label),
      });
    }
  return items;
}

/** Compile the documents reaching what changed; publish what they say. */
function compile(typst: Engine): void {
  const texts = typTexts();
  readTheorems(typst, texts);
  for (const [path, text] of texts) give(typst, path, text);
  for (const path of typst.given.keys())
    if (!texts.has(path)) {
      typst.compiler.unmap_shadow(path);
      typst.given.delete(path);
    }
  // Text files read before: as they are now, or gone.
  for (const [path, given] of shadowed)
    if (typeof given === "string" && !files.has(path)) {
      typst.compiler.unmap_shadow(path);
      shadowed.delete(path);
    } else provide(typst, path);
  const documents = documentsOf(texts);
  for (const document of [...reports.keys(), ...reaches.keys()])
    if (!documents.has(document)) forget(document);
  const pending = new Set<string>();
  /** Files there's none of, still read: to look for in Vienna's listing. */
  const unseen = new Set<string>();
  for (const [document, reached] of documents) {
    const before = reads.get(document) ?? new Set<string>();
    // What it reached before too: a file included, deleted or renamed
    // since; and the files its last report spoke of (one a computed name
    // included, say).
    let edited = [
      ...reached,
      ...(reaches.get(document) ?? []),
      ...(reports.get(document)?.said.keys() ?? []),
    ].some((p) => dirty.has(p));
    // Including a computed name, it may reach any .typ file.
    if (!edited && [...dirty].some((p) => isTyp(p) && !reached.has(p)))
      edited = [...reached].some((p) => includesComputed(texts.get(p) ?? ""));
    if (
      reports.has(document) &&
      !edited &&
      ![...before].some((p) => dirty.has(p))
    )
      continue;
    reaches.set(document, reached);
    // What it names (a .typ file, say, included by a computed name), and
    // what it read before that's still to be had (not a name typed on the
    // way to another): ready, or asked for first.
    const read = new Set<string>();
    for (const path of before)
      if (
        !path.startsWith("/@memory/") &&
        !isTyp(path) &&
        fetched.get(path) !== null
      )
        read.add(path);
    for (const path of reached) {
      const text = texts.get(path) ?? "";
      for (const named of pathsNamedIn(path, text)) read.add(named);
      if (citesProject(text)) read.add(PACKAGE_DATA);
    }
    reads.set(document, read);
    // Edited: a name written since that there was none of is asked for
    // again; the others there are none of are looked for in the listing
    // (an image added since, which Vienna doesn't announce).
    const recheck = (paths: Iterable<string>) => {
      if (edited)
        for (const path of paths)
          if (!before.has(path)) again([path]);
          else if (fetched.get(path) === null) unseen.add(path);
    };
    recheck(read);
    const wanted = [...read].filter(
      (p) =>
        !p.startsWith("/@memory/") &&
        !texts.has(p) &&
        !provide(typst, p) &&
        !fetched.has(p),
    );
    if (wanted.length) {
      ask(wanted);
      pending.add(document);
      continue;
    }
    let out = compileOne(typst, document);
    // Read, unforeseen: a text file this plugin has is given and compiled
    // again; anything else asked for, the document compiled once it comes.
    for (let round = 0; missed.size && round < 8; round++) {
      const late = [...missed];
      recheck(late);
      for (const path of late) read.add(path);
      const ready = late.filter((p) => provide(typst, p));
      const unknown = late.filter(
        (p) => !ready.includes(p) && !fetched.has(p),
      );
      if (unknown.length) {
        ask(unknown);
        pending.add(document);
        break;
      }
      if (!ready.length) break;
      out = compileOne(typst, document);
    }
    if (pending.has(document)) continue;
    const { artifact, diagnostics } = out;
    if (artifact) {
      artifacts.set(document, artifact);
      failing.delete(document);
    } else failing.add(document);
    const said = diagnosticsOf(
      diagnostics,
      document,
      (p) => files.get(p)?.text,
      (path) => {
        if (path) return refused.get(path);
        // At a computed name: the one file it read that was refused.
        const why = [...read].flatMap((p) => refused.get(p) ?? []);
        return why.length === 1 ? why[0] : undefined;
      },
    );
    reports.set(document, {
      said,
      versions: new Map(
        [...new Set([...reached, ...said.keys()])].map((p) => [
          p,
          files.get(p)?.version,
        ]),
      ),
    });
  }
  dirty.clear();
  if (unseen.size) lookFor(unseen);
  publish();
}

/**
 * The repository's files, by path, as Vienna listed them (`vienna/listFiles`):
 * asked once, and again only after a file new to the listing is opened
 * (a pull, say, which may bring images too). The listing is the whole
 * repository's, made on Vienna's UI thread, so not asked for each edit.
 */
let listing: Promise<Set<string>> | null = null;
/** The listing once had. */
let listedNow: Set<string> | null = null;
/** Counts the listings asked for: an answer no longer the last is let go. */
let listings = 0;
/** Listed, yet none when asked again: not asked again till listed again. */
const retried = new Set<string>();

function listed(): Promise<Set<string>> {
  if (listing) return listing;
  retried.clear();
  listedNow = null;
  const turn = ++listings;
  listing = (async () => {
    try {
      const uris =
        ((await request("vienna/listFiles", {})) as string[]) ?? [];
      const paths = new Set(uris.flatMap((uri) => pathOf(uri, root) ?? []));
      if (turn === listings) listedNow = paths;
      return paths;
    } catch {
      // Asked again next time.
      if (turn === listings) listing = null;
      return new Set<string>();
    }
  })();
  return listing;
}

/**
 * Look for files there was none of in Vienna's listing: those there now
 * are asked for again, and what reads them compiled again if there's one
 * now. One Vienna wouldn't give isn't asked again.
 */
function lookFor(paths: Iterable<string>): void {
  const looked = [...paths].filter((p) => !refused.has(p) && !retried.has(p));
  if (!looked.length) return;
  void listed().then((there) => {
    const found = looked.filter(
      (p) => there.has(p) && !retried.has(p) && fetched.get(p) === null,
    );
    if (!found.length) return;
    for (const path of found) retried.add(path);
    again(found);
    void Promise.all(found.map(fetchFile)).then(() => {
      // None again: nothing changed, nothing to compile.
      const now = found.filter(
        (p) => fetched.get(p) !== null || refused.has(p),
      );
      if (!now.length) return;
      for (const path of now) dirty.add(path);
      schedule(0);
    });
  });
}

/** Files there was none of (or Vienna wouldn't give), to be asked again. */
function again(paths: Iterable<string>): void {
  for (const path of paths)
    if (fetched.get(path) === null) {
      fetched.delete(path);
      refused.delete(path);
    }
}

function compileOne(
  typst: Engine,
  document: string,
): { artifact?: Uint8Array; diagnostics: TypstDiagnostic[] } {
  missed.clear();
  try {
    const world = typst.compiler.snapshot("/", document, null);
    try {
      const out = world.get_artifact(0, 3) as {
        result?: Uint8Array;
        diagnostics?: TypstDiagnostic[];
      };
      return { artifact: out.result, diagnostics: out.diagnostics ?? [] };
    } finally {
      world.free();
    }
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    return {
      diagnostics: [
        {
          package: "",
          path: document,
          severity: "error",
          range: "0:0-0:0",
          message,
        },
      ],
    };
  }
}

function publish(): void {
  const all = new Map<string, lsp.Diagnostic[]>();
  /** Each file's newest version a report was made from. */
  const versions = new Map<string, number | undefined>();
  const seen = new Map<string, Set<string>>();
  const add = (path: string, list: readonly lsp.Diagnostic[]) => {
    const out = all.get(path) ?? [];
    const known = seen.get(path) ?? new Set<string>();
    // A file two documents reach: what both say of it, once.
    for (const d of list) {
      const key = JSON.stringify([d.severity, d.message, d.range]);
      if (known.has(key)) continue;
      known.add(key);
      out.push(d);
    }
    all.set(path, out);
    seen.set(path, known);
  };
  // Of each file, only what the reports made from its newest text say,
  // stamped with that text's version: a report about an older one (a
  // document waiting for files keeps its last) doesn't hold back what a
  // newer says, and else is dropped by Vienna, which keeps what it has.
  for (const { versions: made } of reports.values())
    for (const [path, version] of made)
      if (!versions.has(path) || (version ?? -1) > (versions.get(path) ?? -1))
        versions.set(path, version);
  for (const { said, versions: made } of reports.values())
    for (const [path, list] of said)
      if (made.get(path) === versions.get(path)) add(path, list);
  // Names cited that name no theorem, or more than one.
  if (citations)
    for (const [path, text] of typTexts()) {
      const problems = citationProblems(text, citations);
      if (problems.length) add(path, problems);
    }
  for (const path of new Set([...marked, ...all.keys()])) {
    const diagnostics = all.get(path) ?? [];
    send({
      method: "textDocument/publishDiagnostics",
      params: {
        uri: uriOf(path, root),
        version: versions.has(path)
          ? versions.get(path)
          : files.get(path)?.version,
        diagnostics,
      },
    });
    if (diagnostics.length) marked.add(path);
    else marked.delete(path);
  }
}

/** Draw the document reaching the caret's file, if that's changed. */
function show(typst: Engine): void {
  if (!views.size) return;
  const document = documentFor(documentsOf(typTexts()), caret);
  if (!document) {
    shown = null;
    post({ kind: "waiting", message: "No .typ file to show." });
    return;
  }
  const artifact = artifacts.get(document);
  const stale = failing.has(document);
  const before = shown;
  shown = { document, artifact, stale };
  if (
    before?.document === document &&
    before.artifact === artifact &&
    before.stale === stale
  )
    return;
  if (!artifact) {
    post({
      kind: "waiting",
      message: `${document.slice(1)} doesn't compile yet.`,
    });
    return;
  }
  if (
    before?.document !== document ||
    before.artifact !== artifact ||
    !stale
  ) {
    typst.renderer.manipulate_data(typst.session, "reset", artifact);
    post({
      kind: "pages",
      svg: typst.renderer.svg_data(typst.session),
      document,
    });
  }
  if (stale) post({ kind: "stale", document });
}

/**
 * "Export PDF": the document reaching the caret's file (or the file last
 * edited), compiled to PDF and handed to Vienna to download.
 */
async function exportPdf(): Promise<void> {
  if (![...files.keys()].some(isTyp))
    throw new Error("There's no .typ file.");
  engine ??= start();
  const typst = await engine;
  // As the preview has it: the theorems read, the files it reads given
  // (waiting for any still being fetched, a few seconds at most).
  await update();
  for (let i = 0; i < 50 && fetching.size; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  await update();
  const document = documentFor(documentsOf(typTexts()), caret ?? edited);
  if (!document) throw new Error("There's no document to export.");
  const world = typst.compiler.snapshot("/", document, null);
  let out: { result?: Uint8Array; diagnostics?: TypstDiagnostic[] };
  try {
    out = world.get_artifact(1, 3);
  } finally {
    world.free();
  }
  if (!out.result) {
    const first = out.diagnostics?.find((d) => d.severity === "error");
    throw new Error(
      `${document.slice(1)} doesn't compile${first ? `: ${first.message}` : ""}.`,
    );
  }
  await request("vienna/saveFile", {
    name: (document.split("/").pop() ?? "document.typ").replace(
      /\.typ$/,
      ".pdf",
    ),
    base64: toBase64(out.result),
    type: "application/pdf",
  });
}

/** A cited theorem, clicked in the preview: shown in the editor. */
function fromView(message: FromView): void {
  const node = print?.nodes.find((n) => n.id === message.show);
  if (!node) return;
  const at = { line: node.stated.line, character: 0 };
  void request("window/showDocument", {
    uri: node.stated.uri,
    selection: { start: at, end: at },
    takeFocus: true,
  }).catch(() => {});
}

/** A message to the views, or to one. */
function post(message: ToView, to: Iterable<string> = views): void {
  for (const view of to)
    send({ method: "vienna/view/message", params: { view, message } });
}

/** The file's Typst path, if it's a .typ file. */
const typPath = (uri: string) => {
  const path = pathOf(uri, root);
  return path && isTyp(path) ? path : null;
};

port.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const { id, method, params } = message;
  if (!method) {
    // An answer to a request of ours.
    const then = waiting.get(id);
    waiting.delete(id);
    if (message.error) then?.reject(message.error);
    else then?.resolve(message.result);
    return;
  }
  switch (method) {
    case "initialized":
      void request("workspace/configuration", { items: [{}] }).then(
        (result) => setSettings(Array.isArray(result) ? result[0] : null),
        () => {},
      );
      return;
    case "workspace/didChangeConfiguration":
      setSettings(params?.settings);
      return;
    case "initialize":
      if (typeof params?.rootUri === "string") root = params.rootUri;
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            semanticTokensProvider: { legend: LEGEND, full: true },
            executeCommandProvider: { commands: [EXPORT_PDF] },
            // Theorems' names in a citation, layouts' after `layout:`.
            completionProvider: { triggerCharacters: TRIGGERS },
            // Aufbau's reports on every file, for how cited theorems stand.
            experimental: { vienna: { diagnostics: "project" } },
          },
          serverInfo: { name: "typst", version: "0.1.0" },
        },
      });
      return;
    case "textDocument/didOpen": {
      const { uri, text, version } = params.textDocument;
      const path = pathOf(uri, root);
      if (!path) return;
      files.set(path, { text, version });
      dirty.add(path);
      // There's one now (made since it was asked for); and others with it,
      // maybe, not text, which Vienna doesn't announce.
      again([path]);
      if (listedNow && !listedNow.has(path)) listing = listedNow = null;
      if (isTheory(path)) theoriesChanged = true;
      if (isTyp(path))
        toTinymist("textDocument/didOpen", {
          textDocument: { uri, languageId: "typst", version, text },
        });
      else running?.refresh([uri]);
      schedule();
      return;
    }
    case "textDocument/didChange": {
      const path = pathOf(params.textDocument.uri, root);
      const changes = params.contentChanges as Array<{ text: string }>;
      const text = changes[changes.length - 1]?.text;
      if (!path || typeof text !== "string") return;
      files.set(path, { text, version: params.textDocument.version });
      dirty.add(path);
      if (isTyp(path)) {
        edited = path;
        toTinymist("textDocument/didChange", {
          textDocument: params.textDocument,
          contentChanges: [{ text }],
        });
        // A file it reads (`#read`), given again.
      } else running?.refresh([params.textDocument.uri]);
      if (isTheory(path)) theoriesChanged = true;
      schedule();
      return;
    }
    case "textDocument/didClose": {
      const path = pathOf(params.textDocument.uri, root);
      if (!path) return;
      files.delete(path);
      if (isTyp(path))
        toTinymist("textDocument/didClose", {
          textDocument: { uri: params.textDocument.uri },
        });
      else running?.refresh([params.textDocument.uri]);
      dirty.add(path);
      if (isTheory(path)) {
        theoriesChanged = true;
        checked.delete(params.textDocument.uri);
      }
      schedule();
      return;
    }
    case "vienna/diagnostics": {
      const { uri, version } = params.textDocument;
      const path = pathOf(uri, root);
      const file = path ? files.get(path) : undefined;
      // About a text this plugin no longer has: a newer report follows.
      if (!path || !file || !isTheory(path) || version !== file.version)
        return;
      checked.set(uri, reportOf(file.text, uri, params.diagnostics));
      theoriesChanged = true;
      schedule();
      return;
    }
    case "textDocument/completion": {
      const ours = completions(params.textDocument.uri, params.position);
      // A citation's name or a layout: ours; else Tinymist's, if it runs.
      if (ours || !tinymist || !typPath(params.textDocument.uri)) {
        send({ id, result: ours });
        return;
      }
      tinymist
        .then((server) => server.request("textDocument/completion", params))
        .then(
          (result) => send({ id, result }),
          () => send({ id, result: null }),
        );
      return;
    }
    case "textDocument/hover":
    case "textDocument/definition":
    case "textDocument/references":
    case "textDocument/rename":
    case "textDocument/formatting":
    case "textDocument/documentSymbol":
    case "textDocument/signatureHelp": {
      // Tinymist's, while it runs, in .typ files.
      const server = typPath(params.textDocument.uri) ? tinymist : null;
      if (!server) {
        send({ id, result: null });
        return;
      }
      server
        .then((running) => running.request(method, params))
        .then(
          (result) => send({ id, result }),
          (error) =>
            send({
              id,
              error: {
                code: -32603,
                message: String(error?.message ?? error),
              },
            }),
        );
      return;
    }
    case "workspace/executeCommand":
      if (params?.command !== EXPORT_PDF) {
        send({
          id,
          error: { code: -32602, message: `No ${params?.command} here.` },
        });
        return;
      }
      exportPdf().then(
        () => send({ id, result: null }),
        (error) =>
          send({
            id,
            error: { code: -32603, message: String(error?.message ?? error) },
          }),
      );
      return;
    case "vienna/view/message":
      fromView(params.message as FromView);
      return;
    case "vienna/view/didOpen": {
      const view = params.view as string;
      views.add(view);
      shown = null;
      // To the new view only: the others show what they did.
      post(
        {
          kind: "waiting",
          message:
            failure ??
            ([...files.keys()].some(isTyp)
              ? "Starting Typst…"
              : "No .typ file to show."),
        },
        [view],
      );
      schedule(0);
      return;
    }
    case "vienna/view/didClose":
      views.delete(params.view);
      // The caret is told only while a view is open: "Export PDF" goes by
      // the file last edited then.
      if (!views.size) caret = null;
      return;
    case "textDocument/semanticTokens/full":
      tokens(typPath(params.textDocument.uri)).then(
        (result) => send({ id, result }),
        (error) =>
          send({
            id,
            error: { code: -32603, message: String(error?.message ?? error) },
          }),
      );
      return;
    case "vienna/caret": {
      const path = typPath(params.textDocument.uri);
      if (path === caret || !path) return;
      caret = path;
      if (views.size) schedule(0);
      return;
    }
    case "shutdown":
      send({ id, result: null });
      return;
    default:
      if (id !== undefined)
        send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
};
