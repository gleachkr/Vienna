// A plugin's pinned resources (plugin.json `resources`): files too large to
// send with it, a compiler say, which Vienna fetches for it. Each is pinned
// by its SHA-256, which is in the plugin.json consent covers, so what the
// plugin gets is as fixed as its code. Vienna checks the hash, keeps the
// file by it (store.ts), and fetches it once: the plugin's sandbox, with an
// opaque origin, can keep nothing between visits.

import { i18n } from "../i18n";
import { getResource, putResource } from "../store";
import type { ResourceSpec } from "./manifest";
import { type FetchFile, inRepository } from "./repository";

/** Fetched this session, by hash, so a restarted plugin waits for nothing. */
const fetched = new Map<string, ArrayBuffer>();

/**
 * Downloads under way, by hash, so two plugins starting together fetch a
 * file they share once: the bytes, and who to tell as they come.
 */
interface Downloading {
  key: string;
  bytes: Promise<ArrayBuffer>;
  loaded: number;
  told: Set<(bytes: number) => void>;
  abort: AbortController;
}
const downloading = new Map<string, Downloading>();

/** Where a resource is: its URL, read against its plugin.json's. */
export function resourceUrl(spec: ResourceSpec, descriptor: string): URL {
  const url = new URL(spec.url, descriptor);
  const local = new URL(descriptor).protocol === "http:";
  // In the repository, for a plugin in it.
  if (inRepository(url.href) && inRepository(descriptor)) return url;
  // Over https; over http only for a plugin itself served so (a local one).
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new Error(
      i18n.t("{url} isn't served over https.", { url: spec.url }),
    );
  return url;
}

/** How a plugin's downloads are going: bytes so far, of how many if known. */
export interface Progress {
  loaded: number;
  total: number | null;
}

/** How often progress is told, at most. */
const PROGRESS_MS = 100;

/**
 * A plugin's resources, checked, by the URL as its plugin.json gives it:
 * each a copy of its own, to hand over. Those not kept are fetched
 * together, and `progress` told how that goes (of a total if plugin.json
 * gives every one's size), from 0 to the end; not at all if none is.
 * If one fails, the others are stopped; one another plugin is already
 * fetching is waited for, not fetched again.
 */
export async function resourcesFor(
  specs: readonly ResourceSpec[],
  descriptor: string,
  progress: (progress: Progress) => void = () => {},
  fetchFile: FetchFile = (url, init) => fetch(url, init),
): Promise<Map<string, ArrayBuffer>> {
  const held = new Map<string, ArrayBuffer>();
  const missing = new Map<string, ResourceSpec>();
  for (const spec of specs) {
    if (held.has(spec.sha256) || missing.has(spec.sha256)) continue;
    const kept = fetched.get(spec.sha256) ?? (await getResource(spec.sha256));
    if (kept) held.set(spec.sha256, kept);
    else missing.set(spec.sha256, spec);
  }
  if (missing.size) {
    const wanted = [...missing.values()];
    const total = wanted.every((s) => s.size !== undefined)
      ? wanted.reduce((sum, s) => sum + (s.size ?? 0), 0)
      : null;
    let loaded = 0;
    let told = 0;
    const tell = (force = false) => {
      const now = Date.now();
      if (!force && now - told < PROGRESS_MS) return;
      told = now;
      progress({ loaded, total });
    };
    const received = (n: number) => {
      loaded += n;
      tell();
    };
    const joined = wanted.map((spec) => {
      // Shared only as pinned alike: by its hash, from the same place, of
      // the same size; else each plugin's own URL and size are checked.
      const key = `${spec.sha256} ${resourceUrl(spec, descriptor).href} ${spec.size ?? ""}`;
      let under = downloading.get(key);
      if (!under) {
        const abort = new AbortController();
        const started: Downloading = {
          key,
          bytes: download(
            spec,
            descriptor,
            abort.signal,
            (n) => {
              started.loaded += n;
              for (const tell of started.told) tell(n);
            },
            fetchFile,
          ),
          loaded: 0,
          told: new Set(),
          abort,
        };
        const done = () => {
          if (downloading.get(key) === started) downloading.delete(key);
        };
        started.bytes.then(done, done);
        downloading.set(key, started);
        under = started;
      }
      // Another plugin's download, joined: what it has so far counts too.
      loaded += under.loaded;
      under.told.add(received);
      return under;
    });
    tell(true);
    let got: ArrayBuffer[];
    try {
      got = await Promise.all(joined.map((d) => d.bytes));
    } catch (error) {
      // One fails, the rest are stopped, the plugin can't start anyway:
      // those no other plugin is waiting for.
      for (const d of joined) {
        d.told.delete(received);
        if (d.told.size) continue;
        d.abort.abort();
        // Not to be joined, stopped.
        if (downloading.get(d.key) === d) downloading.delete(d.key);
      }
      throw error;
    } finally {
      for (const d of joined) d.told.delete(received);
    }
    tell(true);
    wanted.forEach((spec, i) => {
      held.set(spec.sha256, got[i] as ArrayBuffer);
    });
  }
  const out = new Map<string, ArrayBuffer>();
  for (const spec of specs) {
    const bytes = held.get(spec.sha256) as ArrayBuffer;
    fetched.set(spec.sha256, bytes);
    out.set(spec.url, bytes.slice(0));
  }
  return out;
}

async function download(
  spec: ResourceSpec,
  descriptor: string,
  signal: AbortSignal,
  received: (bytes: number) => void,
  fetchFile: FetchFile,
): Promise<ArrayBuffer> {
  const url = resourceUrl(spec, descriptor);
  const response = await fetchFile(url.href, { signal });
  if (!response.ok)
    throw new Error(
      i18n.t("{url} answered {status}.", {
        url: url.href,
        status: response.status,
      }),
    );
  const { size } = spec;
  const wrongSize = (bytes: number | null) =>
    new Error(
      bytes === null
        ? i18n.t(
            "{url} isn't the file the plugin pins: it's over {size} bytes.",
            { url: url.href, size },
          )
        : i18n.t(
            "{url} isn't the file the plugin pins: it's {bytes} bytes, not {size} bytes.",
            { url: url.href, bytes, size },
          ),
    );
  // Too large by its length, refused before any of it comes. (A
  // compressed response's length isn't the file's: then it's counted.)
  const length = Number(response.headers.get("content-length"));
  if (
    size !== undefined &&
    length > size &&
    !response.headers.get("content-encoding")
  ) {
    void response.body?.cancel();
    throw wrongSize(length);
  }
  let bytes: Uint8Array;
  const reader = response.body?.getReader();
  if (!reader) {
    bytes = new Uint8Array(await response.arrayBuffer());
    if (size !== undefined && bytes.byteLength !== size)
      throw wrongSize(bytes.byteLength);
    received(bytes.byteLength);
  } else if (size !== undefined) {
    // Its size known: read into place, and stop as soon as there's more.
    bytes = new Uint8Array(size);
    let at = 0;
    for (let part = await reader.read(); !part.done; ) {
      if (at + part.value.byteLength > size) {
        void reader.cancel();
        throw wrongSize(null);
      }
      bytes.set(part.value, at);
      at += part.value.byteLength;
      received(part.value.byteLength);
      part = await reader.read();
    }
    if (at !== size) throw wrongSize(at);
  } else {
    const chunks: Uint8Array[] = [];
    for (let part = await reader.read(); !part.done; ) {
      chunks.push(part.value);
      received(part.value.byteLength);
      part = await reader.read();
    }
    bytes = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
  }
  const hash = await sha256(bytes.buffer as ArrayBuffer);
  if (hash !== spec.sha256)
    throw new Error(
      i18n.t(
        "{url} isn't the file the plugin pins: its SHA-256 is {hash}, not {expected}.",
        { url: url.href, hash, expected: spec.sha256 },
      ),
    );
  void putResource(spec.sha256, bytes.buffer as ArrayBuffer);
  return bytes.buffer as ArrayBuffer;
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
