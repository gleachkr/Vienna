// Reopening a repository without asking its forge. Each repository's latest
// file listing is saved in the browser (file contents already are, by blob
// id).
//
// - A listing fetched in the last few minutes is reused as is, so reloads
//   don't spend an anonymous rate limit (GitHub's is 60 requests an hour).
// - If the forge refuses (a rate limit) or can't be reached, the saved
//   listing is used anyway, and the header says it's a saved copy.
// - Reloading asks for a fresh listing regardless.

import { ForgeError } from "./forge/http";
import type { RepoSnapshot } from "./forge/readers";
import { getSnapshot, putSnapshot } from "./store";
import { messageOf } from "./text";

/** How long a saved listing is reused without asking the forge. */
export const REUSE_MS = 10 * 60 * 1000;

export interface LoadedSnapshot {
  snapshot: RepoSnapshot;
  /** Set when the forge couldn't be asked and a saved listing stands in. */
  savedBecause?: string;
}

export interface SnapshotStore {
  get: (key: string) => Promise<RepoSnapshot | undefined>;
  put: (key: string, snapshot: RepoSnapshot) => Promise<void>;
  now: () => number;
}

const defaultStore: SnapshotStore = {
  get: getSnapshot,
  put: putSnapshot,
  now: () => Date.now(),
};

/** Errors a saved listing mustn't hide: the person has something to do. */
const decisive = (error: unknown) =>
  error instanceof ForgeError &&
  (error.kind === "not-found" || error.kind === "unauthorized");

export async function loadSnapshot(
  key: string,
  fetchSnapshot: (saved?: RepoSnapshot) => Promise<RepoSnapshot>,
  options: { fresh?: boolean } = {},
  store: SnapshotStore = defaultStore,
): Promise<LoadedSnapshot> {
  const saved = await store.get(key);
  // One saved before listings had `plugins` lacks them.
  const whole = saved?.plugins !== undefined;
  if (
    !options.fresh &&
    saved &&
    whole &&
    store.now() - saved.fetchedAt < REUSE_MS
  ) {
    return { snapshot: saved };
  }
  try {
    const snapshot = await fetchSnapshot(saved);
    await store.put(key, snapshot);
    return { snapshot };
  } catch (error) {
    if (saved && !decisive(error)) {
      return {
        snapshot: saved,
        savedBecause: messageOf(error),
      };
    }
    throw error;
  }
}

/** Keep a listing as the saved one, as if just fetched. */
export async function saveSnapshot(
  key: string,
  snapshot: RepoSnapshot,
  store: SnapshotStore = defaultStore,
): Promise<void> {
  await store.put(key, { ...snapshot, fetchedAt: store.now() });
}
