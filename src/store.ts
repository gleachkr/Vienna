// Browser persistence. IndexedDB holds four things:
//
// - `blobs`: file contents keyed by git blob SHA. Contents for a SHA never
//   change, so entries never need invalidating.
// - `edits`: the person's unsaved edits, keyed by repository and path. Each
//   records the blob SHA it was made against, so a later commit upstream can
//   be noticed.
// - `snapshots`: the last file listing of each opened repository, so it can
//   be reopened without asking its forge (see snapshots.ts).
// - `folders`: folders opened from this computer: a handle to each, or
//   where the browser gives none, a copy of its proof files.
//
// Storage can be unavailable (private windows, blocked site data). Every
// operation then falls back to memory for the session, and the person is
// told (onStorageTrouble). Writing an edit throws if it wasn't kept, so the
// caller can say so.

import type { RepoSnapshot } from "./forge/readers";

export interface Edit {
  /** The source's key: `owner/repo` on GitHub, `host/owner/repo`, `folder:id`. */
  repo: string;
  path: string;
  text: string;
  /** Blob SHA the edit started from; empty for a file created here. */
  baseSha: string;
  updated: number;
}

const DB_NAME = "vienna";
const DB_VERSION = 3;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let trouble: (message: string) => void = () => {};

/** Be told when storage stops working, in words for the person. */
export function onStorageTrouble(report: (message: string) => void): void {
  trouble = report;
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
          trouble(
            "Vienna was updated in another tab: reload this one to keep saving edits.",
          );
        };
        resolve(db);
      };
      request.onerror = () => {
        trouble(
          "This browser isn't keeping Vienna's data, so edits will be lost on reload.",
        );
        resolve(null);
      };
      // An older Vienna in another tab holds the database open.
      request.onblocked = () => {
        setTimeout(() => {
          if (request.readyState === "done") return;
          gaveUp = true;
          trouble(
            "Vienna is open in an older tab: close it and reload this one to keep saving edits.",
          );
          resolve(null);
        }, BLOCKED_MS);
      };
    } catch {
      resolve(null);
    }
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
      reject(tx.error ?? request.error ?? new Error("storage failed"));
  });
}

/** Read from a store; undefined when storage isn't working. */
async function withStore<T>(
  name: "blobs" | "edits" | "snapshots" | "folders",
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
  name: "blobs" | "edits" | "snapshots" | "folders",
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
  /** Otherwise, a copy of its proof files, made when it was opened. */
  files?: Array<{ path: string; text: string }>;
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
