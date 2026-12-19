// The LaTeX plugin's engine: GlyphTeX in a worker of its own, started by
// the plugin's worker (worker.ts), so that a compile that never ends (a
// macro calling itself, say) can be stopped by ending the worker, and the
// language features answer while TeX works. Its script is bundled into
// worker.js as text (`./engine.ts?worker`, scripts/plugins.ts).
//
// It's asked, by messages (EngineRequest, answered by EngineReply):
// start, with the pinned resources and what was found since; take the
// project's files; take package sets for files a compile missed; take a
// file from TeX Live; compile. The engine has one namespace of files: the
// bundle's, the package sets', TeX Live's and the project's. A project
// file may stand in for one of the others (its own fancyhdr.sty); when it
// goes, the one it stood in for comes back.

import {
  defaultPacks,
  EngineError,
  EnginePoisonedError,
  gunzip,
  type InstalledPack,
  type PackIndex,
  parsePackIndex,
  resolveMissing,
  TexEngine,
  unpackTarGz,
} from "glyphtex-engine";
import type { TexDiagnostic } from "./project";

export type EngineRequest =
  | {
      op: "start";
      /** The pinned resources, by file name (`pack-boxes.tar.gz`). */
      resources: Map<string, Uint8Array>;
      /** Package sets installed before, by id, besides the default ones. */
      packs: string[];
      /** Files from TeX Live, by name. */
      remote: Array<[string, Uint8Array]>;
    }
  | {
      op: "files";
      add: Array<[string, string | Uint8Array]>;
      remove: string[];
    }
  | { op: "missing"; files: string[] }
  | { op: "remote"; name: string; bytes: Uint8Array }
  | { op: "compile"; entry: string; document: string };

export interface Compiled {
  status: string;
  message: string | null;
  missingFiles: string[];
  diagnostics: TexDiagnostic[];
  /** Only from a compile that didn't fail: one that did may leave a PDF begun. */
  pdf?: Uint8Array;
  /** The SyncTeX, as text, with the PDF. */
  synctex?: string;
  log: string;
  /** The files the compile wrote (`main.aux`, `chapter.aux`). */
  outputs: string[];
}

export type EngineReply =
  | { id: number; result: unknown }
  | {
      id: number;
      error: string;
      /** Unusable now, whatever is asked next: a new one is wanted. */
      poisoned: boolean;
    };

let tex: TexEngine | null = null;
let index: PackIndex | null = null;
let resources = new Map<string, Uint8Array>();
const installed: InstalledPack[] = [];
/** Where each file not the project's came from: an archive, or TeX Live. */
const origin = new Map<string, string | Uint8Array>();
/** The project's files given, by the engine's name for them. */
const given = new Set<string>();
/** The document compiled last, whose outputs (.aux) the engine keeps. */
let document: string | null = null;

function engine(): TexEngine {
  if (!tex) throw new Error("The engine isn't started.");
  return tex;
}

async function install(archive: string): Promise<string[]> {
  const bytes = resources.get(archive);
  if (!bytes) throw new Error(`plugin.json doesn't pin ${archive}.`);
  const files = await unpackTarGz(bytes);
  // The project's own copies stay in front.
  const names: string[] = [];
  for (const [name, contents] of files) {
    origin.set(name, archive);
    names.push(name);
    if (!given.has(name)) engine().addFile(name, contents);
  }
  return names;
}

/** Put back the file a project file stood in for, if there was one. */
async function restore(name: string): Promise<void> {
  const from = origin.get(name);
  if (from instanceof Uint8Array) engine().addFile(name, from);
  else if (from) {
    const bytes = (
      await unpackTarGz(resources.get(from) ?? new Uint8Array())
    ).get(name);
    if (bytes) engine().addFile(name, bytes);
  }
}

async function handle(request: EngineRequest): Promise<unknown> {
  switch (request.op) {
    case "start": {
      resources = request.resources;
      const need = (name: string) => {
        const bytes = resources.get(name);
        if (!bytes) throw new Error(`plugin.json doesn't pin ${name}.`);
        return bytes;
      };
      tex = await TexEngine.load(need("tectonic_wasm.wasm"));
      const names = await install("tectonic-bundle.tar.gz");
      index = parsePackIndex(
        JSON.parse(new TextDecoder().decode(need("packs-index.json"))),
      );
      const packs = [
        ...defaultPacks(index),
        ...index.packs.filter((p) => request.packs.includes(p.id)),
      ];
      for (const pack of packs)
        if (!installed.some((p) => p.id === pack.id)) {
          names.push(...(await install(`pack-${pack.id}.tar.gz`)));
          installed.push({ id: pack.id, hash: pack.hash });
        }
      // TeX Live's, for what the rest don't have.
      for (const [name, bytes] of request.remote)
        if (!origin.has(name)) {
          origin.set(name, bytes);
          tex.addFile(name, bytes);
          names.push(name);
        }
      return { names };
    }
    case "files": {
      for (const name of request.remove) {
        engine().removeFile(name);
        given.delete(name);
        await restore(name);
      }
      for (const [name, contents] of request.add) {
        engine().addFile(name, contents);
        given.add(name);
      }
      return null;
    }
    case "missing": {
      if (!index) throw new Error("The engine isn't started.");
      const { packs } = resolveMissing(index, request.files, installed);
      const ids: string[] = [];
      const names: string[] = [];
      for (const pack of packs) {
        if (!resources.has(`pack-${pack.id}.tar.gz`)) continue;
        names.push(...(await install(`pack-${pack.id}.tar.gz`)));
        installed.push({ id: pack.id, hash: pack.hash });
        ids.push(pack.id);
      }
      return { packs: ids, names };
    }
    case "remote": {
      origin.set(request.name, request.bytes);
      if (!given.has(request.name))
        engine().addFile(request.name, request.bytes);
      return null;
    }
    case "compile": {
      const tex = engine();
      if (document !== request.document) {
        tex.clearOutputs();
        document = request.document;
      }
      const result = tex.compile({
        entry: request.entry,
        synctex: true,
        keepIntermediates: true,
      });
      const job = request.entry.replace(/\.tex$/, "");
      const failed = result.status === "failed";
      const pdf = failed ? undefined : tex.pdf();
      const gz = pdf?.length ? tex.output(`${job}.synctex.gz`) : undefined;
      let synctex: string | undefined;
      try {
        if (gz?.length) synctex = new TextDecoder().decode(await gunzip(gz));
      } catch {
        // Without it, the PDF is still good.
      }
      const compiled: Compiled = {
        status: result.status,
        message: result.message ?? null,
        missingFiles: result.missingFiles,
        diagnostics: result.diagnostics as TexDiagnostic[],
        pdf: pdf?.length ? pdf : undefined,
        synctex,
        log: tex.log() ?? "",
        outputs: result.outputs.map((o) => o.name),
      };
      return compiled;
    }
  }
}

const port = self as unknown as {
  postMessage(message: EngineReply, transfer?: Transferable[]): void;
  onmessage:
    | ((event: MessageEvent<EngineRequest & { id: number }>) => void)
    | null;
};

// One at a time, in order: each may wait (unpacking), and the engine's
// state is what the ones before left.
let queue: Promise<void> = Promise.resolve();

port.onmessage = (event) => {
  const { id, ...request } = event.data;
  queue = queue.then(async () => {
    try {
      const result = await handle(request as EngineRequest);
      const pdf = (result as Compiled | null)?.pdf;
      port.postMessage({ id, result }, pdf ? [pdf.buffer] : []);
    } catch (error) {
      const poisoned =
        error instanceof EnginePoisonedError ||
        !(error instanceof EngineError);
      port.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
        poisoned,
      });
    }
  });
};
