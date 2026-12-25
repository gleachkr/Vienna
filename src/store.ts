// Browser persistence. IndexedDB holds seven things:
//
// - `blobs`: file contents keyed by git blob SHA. Contents for a SHA never
//   change, so entries never need invalidating.
// - `edits`: the person's unsaved edits, keyed by repository and path. Each
//   records the blob SHA it was made against, so a later commit upstream can
//   be noticed.
// - `stashes`: edits set aside (src/git.ts), each a branch's edits as they
//   were in `edits`, moved out of it and back in one transaction.
// - `snapshots`: the last file listing of each opened repository, so it can
//   be reopened without asking its forge (see snapshots.ts).
// - `folders`: folders opened from this computer: a handle to each, or
//   where the browser gives none, a copy of its proof files.
// - `resources`: files plugins pin by SHA-256 (a compiler, say), keyed by
//   that hash, so they're fetched once. Like blobs, never invalidated.
// - `cache`: what plugins keep between visits (`vienna/cache/put`), by
//   plugin (its plugin.json's URL, so shared by every repository using
//   it) and the plugin's own key: packages fetched while compiling, say.
//   Keys name fixed contents (a version in each), so these aren't
//   invalidated either.
//
// Storage can be unavailable (private windows, blocked site data). Every
// operation then falls back to memory for the session, and the person is
// told (onStorageTrouble). Writing an edit throws if it wasn't kept, so the
// caller can say so.

import type { RepoSnapshot } from "./forge/readers";
import { i18n } from "./i18n";

export interface Edit {
  /** The source's key: `owner/repo` on GitHub, `host/owner/repo`, `folder:id`. */
  repo: string;
  path: string;
  text: string;
  /** Blob SHA the edit started from; empty for a file created here. */
  baseSha: string;
  updated: number;
}

/** Edits set aside, to be put back on this branch or another. */
export interface Stash {
  id: string;
  /** The source's key, without the branch. */
  repo: string;
  /** The branch (or tag, or commit) they were made on. */
  ref: string;
  name: string;
  created: number;
  edits: Array<Pick<Edit, "path" | "text" | "baseSha">>;
}

const DB_NAME = "vienna";
const DB_VERSION = 6;

let dbPromise: Promise<IDBDatabase | null> | null = null;
/** Whether storage works, once that's known. */
let working: boolean | null = null;
let trouble: (message: string) => void = () => {};

/** Be told when storage stops working, in words for the person. */
export function onStorageTrouble(report: (message: string) => void): void {
  trouble = report;
}

/**
 * Whether this browser keeps Vienna's data: null until storage is first
 * used (opening a repository uses it).
 */
export function storageWorks(): boolean | null {
  return working;
}

/** How long to wait for other tabs to let go before giving up on storage. */
const BLOCKED_MS = 3000;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      let gaveUp = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("blobs"))
          db.createObjectStore("blobs");
        if (!db.objectStoreNames.contains("snapshots")) {
          db.createObjectStore("snapshots");
        }
        if (!db.objectStoreNames.contains("folders")) {
          db.createObjectStore("folders", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("resources"))
          db.createObjectStore("resources");
        if (!db.objectStoreNames.contains("stashes")) {
          const stashes = db.createObjectStore("stashes", { keyPath: "id" });
          stashes.createIndex("repo", "repo");
        }
        if (!db.objectStoreNames.contains("cache"))
          db.createObjectStore("cache");
        if (!db.objectStoreNames.contains("edits")) {
          const edits = db.createObjectStore("edits", {
            keyPath: ["repo", "path"],
          });
          edits.createIndex("repo", "repo");
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        if (gaveUp) {
          db.close();
          return;
        }
        // A newer Vienna, in another tab, needs the database upgraded:
        // let go, and say this tab's edits now stay in memory.
        db.onversionchange = () => {
          db.close();
          dbPromise = Promise.resolve(null);
          working = false;
          trouble(
            i18n.t(
              "Vienna was updated in another tab: reload this one to keep saving edits.",
            ),
          );
        };
        resolve(db);
      };
      request.onerror = () => {
        trouble(
          i18n.t(
            "This browser isn't keeping Vienna's data, so edits will be lost on reload.",
          ),
        );
        resolve(null);
      };
      // An older Vienna in another tab holds the database open.
      request.onblocked = () => {
        setTimeout(() => {
          if (request.readyState === "done") return;
          gaveUp = true;
          trouble(
            i18n.t(
              "Vienna is open in an older tab: close it and reload this one to keep saving edits.",
            ),
          );
          resolve(null);
        }, BLOCKED_MS);
      };
    } catch {
      resolve(null);
    }
  });
  void dbPromise.then((db) => {
    working = db !== null;
  });
  return dbPromise;
}

/** A request's result, once its transaction has committed. */
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = request.transaction;
    if (!tx) {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      return;
    }
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = tx.onerror = () =>
      reject(
        tx.error ??
          request.error ??
          new Error(
            i18n.t(
              "storage failed",
              {},
              {
                comment:
                  "Why an edit couldn't be kept in the browser, when the browser gives no reason.",
              },
            ),
          ),
      );
  });
}

type StoreName =
  | "blobs"
  | "edits"
  | "stashes"
  | "snapshots"
  | "folders"
  | "resources"
  | "cache";

/** Read from a store; undefined when storage isn't working. */
async function withStore<T>(
  name: StoreName,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  try {
    return await writeStore(name, mode, run);
  } catch {
    return undefined;
  }
}

/** Write to a store; throws if it wasn't kept (a full disk, say). */
async function writeStore<T>(
  name: StoreName,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return done(run(db.transaction(name, mode).objectStore(name)));
}

const memoryBlobs = new Map<string, string>();
const memoryEdits = new Map<string, Edit>();
const editKey = (repo: string, path: string) => `${repo}\u0000${path}`;

export async function getBlob(sha: string): Promise<string | undefined> {
  const hit = memoryBlobs.get(sha);
  if (hit !== undefined) return hit;
  const stored = await withStore<string>("blobs", "readonly", (s) =>
    s.get(sha),
  );
  if (typeof stored === "string") memoryBlobs.set(sha, stored);
  return typeof stored === "string" ? stored : undefined;
}

export async function putBlob(sha: string, text: string): Promise<void> {
  memoryBlobs.set(sha, text);
  await withStore("blobs", "readwrite", (s) => s.put(text, sha));
}

/** A plugin's pinned resource, by its SHA-256 (hex), if kept. */
export async function getResource(
  sha256: string,
): Promise<ArrayBuffer | undefined> {
  const stored = await withStore<ArrayBuffer>("resources", "readonly", (s) =>
    s.get(sha256),
  );
  return stored instanceof ArrayBuffer ? stored : undefined;
}

export async function putResource(
  sha256: string,
  bytes: ArrayBuffer,
): Promise<void> {
  await withStore("resources", "readwrite", (s) => s.put(bytes, sha256));
}

/** Of these resources, by hash, those kept. Without storage, none is. */
export async function keptResources(
  hashes: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const hash of new Set(hashes))
    if (await withStore("resources", "readonly", (s) => s.count(hash)))
      out.add(hash);
  return out;
}

/** Forget these resources. Throws if storage failed to. */
export async function deleteResources(
  hashes: readonly string[],
): Promise<void> {
  const all = [...new Set(hashes)];
  const last = all.pop();
  if (last === undefined) return;
  // One transaction: the last request's result waits for all of it.
  await writeStore("resources", "readwrite", (s) => {
    for (const hash of all) s.delete(hash);
    return s.delete(last);
  });
}

/**
 * Kept for this session instead, where storage isn't working or a write
 * failed; what IndexedDB keeps isn't held here too.
 */
const memoryCache = new Map<string, Uint8Array>();
const cacheKey = (plugin: string, key: string) => `${plugin}\u0000${key}`;

/** What a plugin kept under `key` (`vienna/cache/get`), if anything. */
export async function getCached(
  plugin: string,
  key: string,
): Promise<Uint8Array | undefined> {
  const hit = memoryCache.get(cacheKey(plugin, key));
  if (hit) return hit;
  const stored = await withStore<Uint8Array>("cache", "readonly", (s) =>
    s.get([plugin, key]),
  );
  return stored instanceof Uint8Array ? stored : undefined;
}

/**
 * Keep bytes for a plugin under `key` (`vienna/cache/put`). Throws if
 * storage failed to keep them, which are then kept for this visit only.
 */
export async function putCached(
  plugin: string,
  key: string,
  bytes: Uint8Array,
): Promise<void> {
  if (!(await openDb())) {
    memoryCache.set(cacheKey(plugin, key), bytes);
    return;
  }
  try {
    await writeStore("cache", "readwrite", (s) =>
      s.put(bytes, [plugin, key]),
    );
    memoryCache.delete(cacheKey(plugin, key));
  } catch (error) {
    memoryCache.set(cacheKey(plugin, key), bytes);
    throw new Error(
      `This browser didn't keep it (${error instanceof Error ? error.message : String(error)}), so it's kept for this visit only.`,
    );
  }
}

/** The keys from one plugin's: arrays sort after strings, so `[plugin, []]` ends them. */
const pluginRange = (plugin: string) =>
  IDBKeyRange.bound([plugin], [plugin, []]);

/** How much a plugin keeps: entries, and their bytes. */
export async function cachedSize(
  plugin: string,
): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  for (const [key, value] of memoryCache)
    if (key.startsWith(`${plugin}\u0000`)) {
      count++;
      bytes += value.byteLength;
    }
  const db = await openDb();
  if (!db) return { count, bytes };
  return new Promise((resolve) => {
    try {
      const request = db
        .transaction("cache", "readonly")
        .objectStore("cache")
        .openCursor(pluginRange(plugin));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve({ count, bytes });
        count++;
        const value = cursor.value as unknown;
        if (value instanceof Uint8Array) bytes += value.byteLength;
        cursor.continue();
      };
      request.onerror = () => resolve({ count, bytes });
    } catch {
      resolve({ count, bytes });
    }
  });
}

/** Forget all a plugin keeps. Throws if storage failed to. */
export async function clearCached(plugin: string): Promise<void> {
  for (const key of [...memoryCache.keys()])
    if (key.startsWith(`${plugin}\u0000`)) memoryCache.delete(key);
  await writeStore("cache", "readwrite", (s) =>
    s.delete(pluginRange(plugin)),
  );
}

export async function listEdits(repo: string): Promise<Edit[]> {
  const stored = await withStore<Edit[]>("edits", "readonly", (s) =>
    s.index("repo").getAll(repo),
  );
  if (stored) return stored;
  return [...memoryEdits.values()].filter((edit) => edit.repo === repo);
}

export async function putEdit(edit: Edit): Promise<void> {
  memoryEdits.set(editKey(edit.repo, edit.path), edit);
  await writeStore("edits", "readwrite", (s) => s.put(edit));
}

export async function deleteEdit(repo: string, path: string): Promise<void> {
  memoryEdits.delete(editKey(repo, path));
  await writeStore("edits", "readwrite", (s) => s.delete([repo, path]));
}

/** A repository's stashes, newest first. */
export async function listStashes(repo: string): Promise<Stash[]> {
  const stored = await withStore<Stash[]>("stashes", "readonly", (s) =>
    s.index("repo").getAll(repo),
  );
  return (stored ?? []).sort((a, b) => b.created - a.created);
}

export async function deleteStash(id: string): Promise<void> {
  await writeStore("stashes", "readwrite", (s) => s.delete(id));
}

/**
 * Move edits between `edits`, kept under `key`, and a stash: out, making
 * the stash, or back in, taking it. All of it happens or none, so nothing
 * is lost or left in both. Throws without storage: a stash is only for
 * after a reload.
 */
export async function moveEdits(
  way: "out" | "in",
  key: string,
  stash: Stash,
): Promise<void> {
  const db = await openDb();
  if (!db)
    throw new Error(
      i18n.t(
        "This browser isn't keeping Vienna's data, so edits can't be set aside.",
      ),
    );
  const tx = db.transaction(["edits", "stashes"], "readwrite");
  const edits = tx.objectStore("edits");
  const stashes = tx.objectStore("stashes");
  for (const { path, text, baseSha } of stash.edits)
    if (way === "out") edits.delete([key, path]);
    else
      edits.put({
        repo: key,
        path,
        text,
        baseSha,
        updated: Date.now(),
      } satisfies Edit);
  await (way === "out"
    ? done(stashes.put(stash))
    : done(stashes.delete(stash.id)));
}

/** Ask the browser not to evict our storage. Returns whether it agreed. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

const memorySnapshots = new Map<string, RepoSnapshot>();

export async function getSnapshot(
  key: string,
): Promise<RepoSnapshot | undefined> {
  const hit = memorySnapshots.get(key);
  if (hit) return hit;
  const stored = await withStore<RepoSnapshot>("snapshots", "readonly", (s) =>
    s.get(key),
  );
  return stored && typeof stored === "object" ? stored : undefined;
}

export async function putSnapshot(
  key: string,
  snapshot: RepoSnapshot,
): Promise<void> {
  memorySnapshots.set(key, snapshot);
  await withStore("snapshots", "readwrite", (s) => s.put(snapshot, key));
}

export interface FolderRecord {
  id: string;
  name: string;
  /** A handle to the folder itself, where the browser can give one. */
  handle?: FileSystemDirectoryHandle;
  /**
   * Otherwise, a copy of its proof files, made when it was opened; and its
   * own plugins' files, as `bytes`.
   */
  files?: Array<{
    path: string;
    text: string;
    bytes?: Uint8Array<ArrayBuffer>;
  }>;
  copiedAt?: number;
}

const memoryFolders = new Map<string, FolderRecord>();

export async function getFolder(
  id: string,
): Promise<FolderRecord | undefined> {
  const hit = memoryFolders.get(id);
  if (hit) return hit;
  return withStore<FolderRecord>("folders", "readonly", (s) => s.get(id));
}

export async function putFolder(folder: FolderRecord): Promise<void> {
  memoryFolders.set(folder.id, folder);
  await writeStore("folders", "readwrite", (s) => s.put(folder));
}

// Recently opened repositories and folders, a per-browser convenience in
// localStorage. Each is what a link names (`#<repo>`), and a label if it
// needs one.
const RECENT_KEY = "vienna:recent";

export interface Recent {
  spec: string;
  label?: string;
}

export function recentRepos(): Recent[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): Recent[] => {
      if (typeof item === "string") return [{ spec: item }];
      if (item && typeof item.spec === "string") {
        return [
          typeof item.label === "string"
            ? { spec: item.spec, label: item.label }
            : { spec: item.spec },
        ];
      }
      return [];
    });
  } catch {
    return [];
  }
}

/** Take a repository or folder off the Recent list. */
export function forgetRepo(spec: string): void {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify(recentRepos().filter((item) => item.spec !== spec)),
    );
  } catch {
    // Then it stays listed.
  }
}

export function rememberRepo(spec: string, label?: string): void {
  try {
    const entry: Recent =
      label && label !== spec ? { spec, label } : { spec };
    const list = [
      entry,
      ...recentRepos().filter((item) => item.spec !== spec),
    ].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Not remembering is fine.
  }
}
