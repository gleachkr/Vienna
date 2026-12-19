// The LaTeX plugin's worker: a language server for .tex files that compiles
// each document (a .tex file with a \documentclass, project.ts) after
// edits, reports TeX's errors and warnings on the files, and draws the one
// reaching the caret's file in the Preview view. It answers the editor's
// requests too (features.ts): outline, labels, citations, completion,
// highlighting.
//
// The engine is GlyphTeX (glyphtex-engine): Tectonic, so XeTeX, xdvipdfmx
// and BibTeX, compiled to WebAssembly, with its TeX bundle and package
// sets pinned in plugin.json. A file the engine misses is looked for, in
// turn: in a package set; among the project's files (an image, say, read
// from Vienna, `vienna/readFile`); in Vienna's cache for this plugin
// (`vienna/cache/get`); and else at TeXlyre's TeX Live 2026 server, one
// file at a time, kept in that cache (found or not), so it's fetched once.
// Then the document is compiled again. The engine runs in a worker of its
// own (engine.ts), so the features answer while it works, and a compile
// that seems never to end (a macro calling itself) is stopped: by ending
// that worker, after a while, or sooner when an edit comes.

import type { WorkerVienna } from "@aufbau/vienna-plugin";
import type * as lsp from "vscode-languageserver-protocol";
import type { Compiled, EngineReply, EngineRequest } from "./engine";
import engineSource from "./engine.ts?worker";
import {
  completion,
  definition,
  hover,
  Index,
  LEGEND,
  prepareRename,
  references,
  rename,
  symbols,
  tokens,
} from "./features";
import type { FromView, ToView } from "./messages";
import {
  diagnosticsOf,
  documentFor,
  documentsOf,
  engineName,
  folderOf,
  isTex,
  isTexInput,
  neededOf,
  pathOf,
  projectPath,
  rootProblem,
  rootsOf,
  type TexDiagnostic,
  uriOf,
  wantedOf,
} from "./project";
import {
  parseSynctex,
  placeOf,
  type Synctex,
  sourceAt,
  tagsFromLog,
} from "./synctex";

declare const vienna: WorkerVienna;

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

/** Where files the engine doesn't have are fetched, by name. */
const TEXLIVE = "https://texlive2026.texlyre.org/26/";
/** The cache's keys for them: the server's TeX Live, and the name. */
const cacheKey = (name: string) => `texlive2026/${name}`;
/** Fetch-and-compile rounds for one compile, at most. */
const ROUNDS = 8;
/**
 * A compile stopped, in ms: after LIMIT, or four times as long as the
 * document's took before; and when an edit comes, after INTERRUPT, or
 * twice as long as it took. Not knowing how long it takes, after UNKNOWN.
 * A document only slow isn't one that never ends: stopped, it's tried
 * again once, at once, with four times as long (at most LONGEST); once it
 * compiles, how long it took sets the limit.
 */
const LIMIT = 20_000;
const INTERRUPT = 3_000;
const UNKNOWN = 30_000;
const LONGEST = 300_000;

let root = "file:///";
/** The text files, by project path. */
const files = new Map<string, { text: string; version: number }>();
/** Changed since last compiled. */
const dirty = new Set<string>();
/**
 * What each document's last compile said, by file; and the versions of
 * the files it compiled, which the diagnostics are about.
 */
const reports = new Map<
  string,
  { files: Map<string, lsp.Diagnostic[]>; versions: Map<string, number> }
>();
/** Each document's last PDF. */
const pdfs = new Map<string, Uint8Array>();
/** Documents that don't compile as they are now. */
const failing = new Set<string>();
/** Files given diagnostics, to clear when they have none. */
const marked = new Set<string>();
const views = new Set<string>();
let caret: string | null = null;
/** The .tex file last edited: what "Export PDF" exports, failing a caret. */
let edited: string | null = null;
const EXPORT_PDF = "Export PDF";
/** What the view shows. */
let shown: { document: string; pdf?: Uint8Array; stale: boolean } | null =
  null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** The engine's worker (engine.ts), as this one keeps track of it. */
interface Engine {
  worker: Worker;
  calls: Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: unknown) => void }
  >;
  next: number;
  /** The project's files given to it, by its name for them. */
  given: Map<string, string | Uint8Array>;
  /** The names of the files it has from the bundle, packs and TeX Live. */
  names: Set<string>;
  /** Why it was ended, once it is. */
  ended: Error | null;
}

/** The engine's own failure; `poisoned` if it's no use now. */
class EngineFailure extends Error {
  constructor(
    message: string,
    readonly poisoned: boolean,
  ) {
    super(message);
  }
}

/** An engine ended here: replaced, or its compile stopped. */
class Stopped extends Error {}
/** A compile stopped for taking too long. */
class TimedOut extends Stopped {}
/** A compile stopped for an edit: compiled again, as edited. */
class Interrupted extends Stopped {}

let engine: Promise<Engine> | null = null;
let failure: string | null = null;
/** Package sets installed besides the default ones: a new engine has them. */
const packs = new Set<string>();
/** The longest pass of each document's last compile, in ms. */
const took = new Map<string, number>();
/** The compile under way: to stop, if it seems it won't end. */
let compiling: { engine: Engine; document: string; since: number } | null =
  null;

/** Files from TeX Live, by name: their bytes, or null where there's none. */
const remote = new Map<string, Uint8Array | null>();
/** The project's other files (not text), by path: bytes, or null. */
const binaries = new Map<string, Uint8Array | null>();
/** The project's files of any type, by path, as last listed. */
let listing = new Set<string>();

let nextId = 1;
const waiting = new Map<
  string,
  { resolve: (result: unknown) => void; reject: (error: unknown) => void }
>();

function request(method: string, params: unknown): Promise<unknown> {
  const id = `latex-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve, reject) =>
    waiting.set(id, { resolve, reject }),
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const fromBase64 = (base64: string) =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** The pinned resources, by file name (`pack-boxes.tar.gz`). */
let pinned: Promise<Map<string, Uint8Array>> | null = null;
let engineUrl: string | null = null;

function call<T>(engine: Engine, request: EngineRequest): Promise<T> {
  if (engine.ended) return Promise.reject(engine.ended);
  const id = engine.next++;
  engine.worker.postMessage({ id, ...request });
  return new Promise((resolve, reject) =>
    engine.calls.set(id, {
      resolve: resolve as (result: unknown) => void,
      reject,
    }),
  );
}

/** End an engine's worker: what was asked of it fails with `why`. */
function end(engine: Engine, why: Error): void {
  if (engine.ended) return;
  engine.ended = why;
  engine.worker.terminate();
  for (const { reject } of engine.calls.values()) reject(why);
  engine.calls.clear();
}

async function start(): Promise<Engine> {
  pinned ??= vienna
    .resources()
    .then(
      (all) =>
        new Map(
          [...all].map(([url, bytes]) => [
            url.split("/").pop() ?? url,
            new Uint8Array(bytes),
          ]),
        ),
    );
  const resources = await pinned;
  engineUrl ??= URL.createObjectURL(
    new Blob([engineSource], { type: "text/javascript" }),
  );
  const started: Engine = {
    worker: new Worker(engineUrl),
    calls: new Map(),
    next: 1,
    given: new Map(),
    names: new Set(),
    ended: null,
  };
  started.worker.onmessage = (event: MessageEvent<EngineReply>) => {
    const reply = event.data;
    const then = started.calls.get(reply.id);
    started.calls.delete(reply.id);
    if ("error" in reply)
      then?.reject(new EngineFailure(reply.error, reply.poisoned));
    else then?.resolve(reply.result);
  };
  started.worker.onerror = (event) => {
    event.preventDefault();
    end(started, new EngineFailure(event.message || "LaTeX failed.", true));
  };
  try {
    const { names } = await call<{ names: string[] }>(started, {
      op: "start",
      resources,
      packs: [...packs],
      remote: [...remote].flatMap(([name, bytes]) =>
        bytes ? [[name, bytes] as [string, Uint8Array]] : [],
      ),
    });
    started.names = new Set(names);
    return started;
  } catch (error) {
    end(started, error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}

/** A fresh engine, in place of one that's no use. */
function renew(): Promise<Engine> {
  drop();
  engine = start();
  return engine;
}

/** No engine: a fresh one when one's next wanted. */
function drop(): void {
  void engine?.then(
    (old) => end(old, new Stopped("Replaced.")),
    () => {},
  );
  engine = null;
}

/** A file from TeX Live, from the cache or else the server; null if none. */
async function fromTexLive(name: string): Promise<Uint8Array | null> {
  const known = remote.get(name);
  if (known !== undefined) return known;
  let bytes: Uint8Array | null = null;
  const kept = (await request("vienna/cache/get", {
    key: cacheKey(name),
  }).catch(() => null)) as { base64: string } | null;
  if (kept) {
    // An empty entry: looked for before, and not there.
    const got = fromBase64(kept.base64);
    bytes = got.length ? got : null;
  } else {
    try {
      const response = await fetch(TEXLIVE + encodeURIComponent(name));
      if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
      // Not there is kept too; a server that's down isn't.
      if (response.ok || response.status === 404)
        void request("vienna/cache/put", {
          key: cacheKey(name),
          base64: bytes ? toBase64(bytes) : "",
        }).catch(() => {});
      else return null;
    } catch {
      // Offline, say: missed this time, asked again next time.
      return null;
    }
  }
  remote.set(name, bytes);
  return bytes;
}

/** A project file that isn't text, read from Vienna; null if there's none. */
async function fromProject(path: string): Promise<Uint8Array | null> {
  const known = binaries.get(path);
  if (known !== undefined) return known;
  let bytes: Uint8Array | null = null;
  try {
    const answer = (await request("vienna/readFile", {
      uri: uriOf(path, root),
    })) as { base64: string } | null;
    bytes = answer ? fromBase64(answer.base64) : null;
  } catch {
    // One Vienna won't give (too large): as if there were none.
  }
  binaries.set(path, bytes);
  return bytes;
}

async function list(): Promise<void> {
  try {
    const uris = (await request("vienna/listFiles", {})) as string[];
    listing = new Set(
      uris.flatMap((uri) => {
        const path = pathOf(uri, root);
        return path === null ? [] : [path];
      }),
    );
    // Files gone: not given to the engine as they were.
    for (const path of binaries.keys())
      if (!listing.has(path)) binaries.delete(path);
  } catch {
    // Kept as it was.
  }
}

/** A time in words: `30 s`, `5 min`. */
const duration = (ms: number) =>
  ms < 120_000
    ? `${Math.round(ms / 1000)} s`
    : `${Math.round(ms / 60_000)} min`;

/** Give the engine the project's files, named against `document`'s folder. */
async function giveFiles(engine: Engine, document: string): Promise<void> {
  const wanted = new Map<string, string | Uint8Array>();
  for (const [path, file] of files)
    wanted.set(engineName(document, path), file.text);
  for (const [path, bytes] of binaries) {
    const name = engineName(document, path);
    if (bytes && !wanted.has(name)) wanted.set(name, bytes);
  }
  const remove: string[] = [];
  const add: Array<[string, string | Uint8Array]> = [];
  for (const name of engine.given.keys())
    if (!wanted.has(name)) {
      remove.push(name);
      engine.given.delete(name);
    }
  for (const [name, contents] of wanted)
    if (engine.given.get(name) !== contents) {
      add.push([name, contents]);
      engine.given.set(name, contents);
    }
  if (add.length || remove.length)
    await call(engine, { op: "files", add, remove });
}

/**
 * Find what a compile missed, in turn: in a package set, among the
 * project's files, and in TeX Live, for what it said it needed. True if
 * anything new was found, so compiling again may get further.
 */
async function supply(
  engine: Engine,
  document: string,
  result: Compiled,
): Promise<boolean> {
  const installed = await call<{ packs: string[]; names: string[] }>(engine, {
    op: "missing",
    files: result.missingFiles,
  });
  for (const id of installed.packs) packs.add(id);
  for (const name of installed.names) engine.names.add(name);
  if (installed.packs.length) return true;
  let found = false;
  const ours = wantedOf(result.missingFiles).flatMap((name) => {
    const path = projectPath(document, name);
    return path !== null &&
      listing.has(path) &&
      !files.has(path) &&
      !binaries.has(path)
      ? [path]
      : [];
  });
  if (ours.length) {
    for (const bytes of await Promise.all(ours.map(fromProject)))
      if (bytes) found = true;
    await giveFiles(engine, document);
    if (found) return true;
  }
  // TeX Live's files are named without folders; each is asked for once.
  const theirs = neededOf(result.diagnostics, result.log, (file) => {
    const path = projectPath(document, file);
    return path !== null && files.has(path);
  }).filter((name) => !name.includes("/") && !remote.has(name));
  const fetched = await Promise.all(theirs.map(fromTexLive));
  for (const [i, name] of theirs.entries()) {
    const bytes = fetched[i];
    if (!bytes) continue;
    await call(engine, { op: "remote", name, bytes });
    engine.names.add(name);
    found = true;
  }
  return found;
}

/** Each document's SyncTeX, from its last good compile, and its tags' files. */
const syncs = new Map<
  string,
  {
    sync: Synctex;
    files: Map<number, string>;
    tags: Map<string, Set<number>>;
  }
>();

/** Read the compile's SyncTeX, its tags named as project paths (synctex.ts). */
function readSynctex(
  engine: Engine,
  document: string,
  entry: string,
  result: Compiled,
): void {
  if (!result.synctex) {
    syncs.delete(document);
    return;
  }
  const sync = parseSynctex(result.synctex);
  const job = entry.replace(/\.tex$/, "");
  const outputs = new Set(result.outputs);
  const known = (name: string) =>
    engine.names.has(name) ||
    engine.given.has(name) ||
    outputs.has(name) ||
    name.startsWith(`${job}.`);
  const names =
    tagsFromLog(result.log, sync.inputs, entry, known) ??
    new Map([[1, entry]]);
  const files = new Map<number, string>();
  const tags = new Map<string, Set<number>>();
  for (const [tag, name] of names) {
    const path = projectPath(document, name);
    // The project's files only: packages' lines aren't the person's.
    if (path === null || !textMap.has(path)) continue;
    files.set(tag, path);
    tags.set(path, (tags.get(path) ?? new Set()).add(tag));
  }
  syncs.set(document, { sync, files, tags });
}

/**
 * Compile one document, fetching what it misses between rounds; with the
 * versions of the files it compiled.
 *
 * glyphtex-engine 0.1.7 traps (WebAssembly's `unreachable`) on the
 * compile after one that failed outright (xdvipdfmx unable to include an
 * image, say), outputs cleared or not, and a trapped engine is unusable.
 * So an engine whose compile failed is replaced before it compiles again,
 * and one that traps anyway is replaced and asked once more.
 */
async function compileOne(document: string): Promise<{
  pdf?: Uint8Array;
  diagnostics: TexDiagnostic[];
  versions: Map<string, { text: string; version: number }>;
}> {
  let current = await (engine ?? renew());
  const entry = engineName(document, document);
  const before = took.get(document);
  let limit = before === undefined ? UNKNOWN : Math.max(LIMIT, 4 * before);
  let retried = false;
  let longest = 0;
  let trapped = false;
  for (let round = 1; ; round++) {
    await giveFiles(current, document);
    const versions = new Map(files);
    const since = Date.now();
    const stopped = current;
    compiling = { engine: current, document, since };
    const timer = setTimeout(
      () =>
        end(
          stopped,
          new TimedOut(
            `LaTeX stopped after ${duration(limit)}: does a macro call itself without end?`,
          ),
        ),
      limit,
    );
    let result: Compiled;
    try {
      result = await call<Compiled>(current, {
        op: "compile",
        entry,
        document,
      });
    } catch (error) {
      if (error instanceof EngineFailure && error.poisoned && !trapped) {
        trapped = true;
        current = await renew();
        continue;
      }
      // Slow, maybe, not endless: once more, for longer.
      if (error instanceof TimedOut && !retried) {
        retried = true;
        limit = Math.min(4 * limit, LONGEST);
        current = await renew();
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      compiling = null;
    }
    longest = Math.max(longest, Date.now() - since);
    const failed = result.status === "failed";
    if (round < ROUNDS && (await supply(current, document, result))) {
      if (failed) current = await renew();
      continue;
    }
    took.set(document, longest);
    if (failed) drop();
    else readSynctex(current, document, entry, result);
    const diagnostics = [...result.diagnostics];
    if (failed && result.message)
      diagnostics.push({
        severity: "error",
        file: null,
        line: null,
        message: result.message,
        package: null,
      });
    return { pdf: result.pdf, diagnostics, versions };
  }
}

/** Stop the compile under way, for an edit, if it's taking too long. */
function interrupt(): void {
  if (!compiling) return;
  const before = took.get(compiling.document);
  const after =
    before === undefined ? UNKNOWN / 3 : Math.max(INTERRUPT, 2 * before);
  if (Date.now() - compiling.since > after)
    end(compiling.engine, new Interrupted("Edited."));
}

/** The text files' texts, by path, kept with `files`. */
const textMap = new Map<string, string>();
const texts = () => textMap;
/** The files scanned for the language features (features.ts). */
const index = new Index(texts);

let busy: Promise<void> | null = null;
let again = false;

function schedule(delay = 300): void {
  clearTimeout(timer);
  timer = setTimeout(() => void update(), delay);
}

/** Compile what changed, one update at a time. */
async function update(): Promise<void> {
  if (busy) {
    again = true;
    return busy;
  }
  busy = (async () => {
    try {
      do {
        again = false;
        await compile();
      } while (again);
    } finally {
      busy = null;
    }
  })();
  return busy;
}

async function compile(): Promise<void> {
  const documents = documentsOf(texts());
  // What's kept of documents gone.
  for (const document of new Set([...reports.keys(), ...pdfs.keys()]))
    if (!documents.has(document)) {
      reports.delete(document);
      pdfs.delete(document);
      failing.delete(document);
      syncs.delete(document);
      took.delete(document);
    }
  if (!documents.size || failure) {
    publish();
    if (views.size) show();
    return;
  }
  engine ??= start();
  try {
    await engine;
  } catch (error) {
    engine = null;
    failure = `LaTeX didn't start: ${error instanceof Error ? error.message : error}`;
    if (views.size) show();
    return;
  }
  const changed = new Set(dirty);
  dirty.clear();
  await list();
  // The document shown first, so the preview waits least.
  const first = documentFor(documents, caret ?? edited, rootsOf(texts()));
  const order = [...documents.keys()].sort(
    (a, b) => Number(b === first) - Number(a === first),
  );
  for (const document of order) {
    // A file it may read: one it reaches, one it read last time, one in
    // its folder, or a TeX file anywhere (a .bib, a .sty, read by `..`).
    const folder = folderOf(document);
    const reached = documents.get(document) ?? new Set();
    const read = syncs.get(document)?.tags;
    if (
      reports.has(document) &&
      ![...changed].some(
        (p) =>
          reached.has(p) ||
          read?.has(p) ||
          p.startsWith(folder) ||
          isTexInput(p),
      )
    )
      continue;
    let out: Awaited<ReturnType<typeof compileOne>>;
    try {
      out = await compileOne(document);
    } catch (error) {
      if (error instanceof Interrupted) {
        // Edited while it compiled: compiled again, as it is now.
        drop();
        dirty.add(document);
        again = true;
        return;
      }
      if (
        error instanceof Stopped ||
        (error instanceof EngineFailure && error.poisoned)
      )
        drop();
      out = {
        diagnostics: [
          {
            severity: "error",
            file: null,
            line: null,
            message: String(error instanceof Error ? error.message : error),
            package: null,
          },
        ],
        versions: new Map(files),
      };
    }
    const errors = out.diagnostics.some((d) => d.severity === "error");
    if (out.pdf) pdfs.set(document, out.pdf);
    if (errors || !out.pdf) failing.add(document);
    else failing.delete(document);
    // About the texts compiled: if they've changed since, the host drops
    // them, and the compile that follows says again.
    reports.set(document, {
      files: diagnosticsOf(
        out.diagnostics,
        document,
        (p) => out.versions.get(p)?.text,
      ),
      versions: new Map(
        [...out.versions].map(([path, file]) => [path, file.version]),
      ),
    });
    publish();
    if (views.size) show();
  }
}

function publish(): void {
  // By file: the newest version any report is about, and what those say.
  const all = new Map<
    string,
    { version: number | undefined; diagnostics: lsp.Diagnostic[] }
  >();
  const add = (
    path: string,
    version: number | undefined,
    list: lsp.Diagnostic[],
  ) => {
    const had = all.get(path);
    if (!had || (version ?? -1) > (had.version ?? -1))
      all.set(path, { version, diagnostics: [...list] });
    else if (version === had.version) had.diagnostics.push(...list);
  };
  for (const report of reports.values())
    for (const [path, list] of report.files)
      add(path, report.versions.get(path), list);
  // Root comments naming no document.
  for (const [path, text] of textMap) {
    if (!isTex(path)) continue;
    const problem = rootProblem(path, text, textMap);
    if (!problem) continue;
    const lines = index.texFile(path)?.lines;
    if (!lines) continue;
    add(path, files.get(path)?.version, [
      {
        range: lines.range(problem),
        severity: 2,
        source: "LaTeX",
        message: problem.message,
      },
    ]);
  }
  for (const path of new Set([...marked, ...all.keys()])) {
    const found = all.get(path);
    const diagnostics = found?.diagnostics ?? [];
    send({
      method: "textDocument/publishDiagnostics",
      params: {
        uri: uriOf(path, root),
        version: found ? found.version : files.get(path)?.version,
        diagnostics,
      },
    });
    if (diagnostics.length) marked.add(path);
    else marked.delete(path);
  }
}

/** Show the document reaching the caret's file, if that's changed. */
function show(): void {
  if (failure) {
    shown = null;
    post({ kind: "waiting", message: failure });
    return;
  }
  const documents = documentsOf(texts());
  const document = documentFor(documents, caret ?? edited, rootsOf(texts()));
  if (!document) {
    shown = null;
    post({
      kind: "waiting",
      message: documents.size
        ? "Which document? Open one of its files."
        : "No LaTeX document (a .tex file with a \\documentclass) to show.",
    });
    return;
  }
  const pdf = pdfs.get(document);
  const stale = failing.has(document);
  const before = shown;
  shown = { document, pdf, stale };
  if (
    before?.document === document &&
    before.pdf === pdf &&
    before.stale === stale
  )
    return;
  if (!pdf) {
    post({
      kind: "waiting",
      message: reports.has(document)
        ? `${document} doesn't compile yet.`
        : `Compiling ${document}…`,
    });
    return;
  }
  if (before?.document !== document || before.pdf !== pdf) {
    post({ kind: "pdf", base64: toBase64(pdf), document });
    // A new drawing: the caret's line marked in it again.
    lastMark = null;
  }
  if (stale) post({ kind: "stale", document });
}

function post(message: ToView): void {
  for (const view of views)
    send({ method: "vienna/view/message", params: { view, message } });
}

/** The line last shown in the preview, so as not to show it again. */
let lastMark: string | null = null;

/** Show in the preview where a line of a file went (SyncTeX), if it's changed. */
function forward(path: string, line: number): void {
  const document = shown?.document;
  const synced = document ? syncs.get(document) : undefined;
  const tags = synced?.tags.get(path);
  if (!synced || !tags) return;
  const key = `${document}:${path}:${line}`;
  if (key === lastMark) return;
  lastMark = key;
  const mark = placeOf(synced.sync, tags, line);
  if (mark) post({ kind: "mark", ...mark });
}

/** A place double-clicked in the preview: its source, in the editor. */
function fromView(message: FromView): void {
  const document = shown?.document;
  const synced = document ? syncs.get(document) : undefined;
  // About pages drawn from another document's PDF: not this SyncTeX's.
  if (!synced || !message?.sync || message.sync.document !== document) return;
  const { page, x, y } = message.sync;
  const found = sourceAt(synced.sync, page, x, y, (tag) =>
    synced.files.has(tag),
  );
  const path = found ? synced.files.get(found.tag) : undefined;
  if (!found || !path) return;
  const at = { line: Math.max(0, found.line - 1), character: 0 };
  lastMark = `${document}:${path}:${found.line}`;
  void request("window/showDocument", {
    uri: uriOf(path, root),
    selection: { start: at, end: at },
    takeFocus: true,
  }).catch(() => {});
}

/** A language feature's answer, about a file (features.ts). */
function feature(
  method: string,
  path: string,
  params: {
    position: lsp.Position;
    context?: { includeDeclaration?: boolean };
    newName?: string;
  },
): unknown {
  switch (method) {
    case "textDocument/documentSymbol":
      return symbols(index, path);
    case "textDocument/definition":
      return definition(index, root, path, params.position);
    case "textDocument/references":
      return references(
        index,
        root,
        path,
        params.position,
        params.context?.includeDeclaration ?? true,
      );
    case "textDocument/prepareRename":
      return prepareRename(index, path, params.position);
    case "textDocument/rename":
      return rename(index, root, path, params.position, params.newName ?? "");
    case "textDocument/hover":
      return hover(index, path, params.position);
    case "textDocument/completion":
      return completion(index, path, params.position);
    case "textDocument/semanticTokens/full":
      return tokens(index, path);
  }
  return null;
}

/** "Export PDF": the PDF of the document reaching the caret's file. */
async function exportPdf(): Promise<void> {
  await update();
  const document = documentFor(
    documentsOf(texts()),
    caret ?? edited,
    rootsOf(texts()),
  );
  if (!document) throw new Error("There's no document to export.");
  const pdf = pdfs.get(document);
  if (!pdf || failing.has(document)) {
    const first = reports
      .get(document)
      ?.files.get(document)
      ?.find((d) => d.severity === 1);
    throw new Error(
      `${document} doesn't compile${first ? `: ${String(first.message).replace(/[.?!]$/, "")}` : ""}.`,
    );
  }
  await request("vienna/saveFile", {
    name: (document.split("/").pop() ?? "document.tex").replace(
      /\.tex$/,
      ".pdf",
    ),
    base64: toBase64(pdf),
    type: "application/pdf",
  });
}

port.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const { id, method, params } = message;
  if (!method) {
    const then = waiting.get(id);
    waiting.delete(id);
    if (message.error) then?.reject(message.error);
    else then?.resolve(message.result);
    return;
  }
  switch (method) {
    case "initialized":
      return;
    case "initialize":
      if (typeof params?.rootUri === "string") root = params.rootUri;
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            executeCommandProvider: { commands: [EXPORT_PDF] },
            documentSymbolProvider: true,
            definitionProvider: true,
            referencesProvider: true,
            renameProvider: { prepareProvider: true },
            hoverProvider: true,
            completionProvider: { triggerCharacters: ["\\", "{", ","] },
            semanticTokensProvider: { legend: LEGEND, full: true },
          },
          serverInfo: { name: "latex", version: "0.1.0" },
        },
      });
      return;
    case "textDocument/didOpen": {
      const { uri, text, version } = params.textDocument;
      const path = pathOf(uri, root);
      if (path === null) return;
      files.set(path, { text, version });
      textMap.set(path, text);
      index.changed();
      dirty.add(path);
      schedule();
      return;
    }
    case "textDocument/didChange": {
      const path = pathOf(params.textDocument.uri, root);
      const changes = params.contentChanges as Array<{ text: string }>;
      const text = changes[changes.length - 1]?.text;
      if (path === null || typeof text !== "string") return;
      files.set(path, { text, version: params.textDocument.version });
      textMap.set(path, text);
      index.changed();
      dirty.add(path);
      if (isTex(path)) edited = path;
      interrupt();
      schedule();
      return;
    }
    case "textDocument/didClose": {
      const path = pathOf(params.textDocument.uri, root);
      if (path === null) return;
      files.delete(path);
      textMap.delete(path);
      index.changed();
      dirty.add(path);
      schedule();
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
    case "textDocument/documentSymbol":
    case "textDocument/definition":
    case "textDocument/references":
    case "textDocument/prepareRename":
    case "textDocument/rename":
    case "textDocument/hover":
    case "textDocument/completion":
    case "textDocument/semanticTokens/full": {
      const path = pathOf(params.textDocument.uri, root);
      try {
        send({
          id,
          result: path === null ? null : feature(method, path, params),
        });
      } catch (error) {
        send({
          id,
          error: {
            code: -32603,
            message: String(error instanceof Error ? error.message : error),
          },
        });
      }
      return;
    }
    case "vienna/view/didOpen":
      views.add(params.view);
      shown = null;
      lastMark = null;
      post({ kind: "waiting", message: failure ?? "Starting LaTeX…" });
      void update().then(() => show());
      return;
    case "vienna/view/message":
      fromView(params.message as FromView);
      return;
    case "vienna/view/didClose":
      views.delete(params.view);
      return;
    case "vienna/caret": {
      const path = pathOf(params.textDocument.uri, root);
      if (path === null || !isTex(path)) return;
      const line = (params.position?.line ?? 0) + 1;
      if (path !== caret) {
        caret = path;
        if (views.size) show();
      }
      if (views.size) forward(path, line);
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
