import { expect, test } from "bun:test";
import { ForgeError } from "../src/forge/http";
import type { RepoSnapshot } from "../src/forge/readers";
import { loadSnapshot, REUSE_MS, type SnapshotStore } from "../src/snapshots";

const spec = { host: "github.com", owner: "o", repo: "r" };
const snap = (fetchedAt: number): RepoSnapshot => ({
  spec,
  ref: "main",
  commit: "c",
  files: [],
  plugins: [],
  truncated: false,
  fetchedAt,
});

function deps(
  saved: RepoSnapshot | undefined,
  fetchResult: () => Promise<RepoSnapshot>,
  now = 1_000_000_000,
) {
  const store = new Map<string, RepoSnapshot>();
  let fetches = 0;
  const fetch = () => {
    fetches++;
    return fetchResult();
  };
  const d: SnapshotStore = {
    get: async () => saved,
    put: async (key, s) => void store.set(key, s),
    now: () => now,
  };
  return { d, store, fetch, fetches: () => fetches };
}

test("a recent listing is reused without asking the forge", async () => {
  const now = 1_000_000_000;
  const { d, fetch, fetches } = deps(
    snap(now - 1000),
    async () => snap(now),
    now,
  );
  const loaded = await loadSnapshot("k", fetch, {}, d);
  expect(fetches()).toBe(0);
  expect(loaded.savedBecause).toBeUndefined();
});

test("a recent listing from before plugins were listed is fetched again", async () => {
  const now = 1_000_000_000;
  const { plugins: _, ...old } = snap(now - 1000);
  const { d, fetch, fetches } = deps(old, async () => snap(now), now);
  expect((await loadSnapshot("k", fetch, {}, d)).snapshot.plugins).toEqual(
    [],
  );
  expect(fetches()).toBe(1);
});

test("an older listing is refreshed and saved", async () => {
  const now = 1_000_000_000;
  const { d, fetch, store, fetches } = deps(
    snap(now - REUSE_MS - 1),
    async () => snap(now),
    now,
  );
  const loaded = await loadSnapshot("k", fetch, {}, d);
  expect(fetches()).toBe(1);
  expect(loaded.snapshot.fetchedAt).toBe(now);
  expect(store.size).toBe(1);
});

test("fresh skips a recent listing", async () => {
  const now = 1_000_000_000;
  const { d, fetch, fetches } = deps(
    snap(now - 1000),
    async () => snap(now),
    now,
  );
  await loadSnapshot("k", fetch, { fresh: true }, d);
  expect(fetches()).toBe(1);
});

test("the rate limit falls back to the saved listing, and says so", async () => {
  const { d, fetch } = deps(snap(0), async () => {
    throw new ForgeError("limit reached.", "rate-limit");
  });
  const loaded = await loadSnapshot("k", fetch, {}, d);
  expect(loaded.snapshot.fetchedAt).toBe(0);
  expect(loaded.savedBecause).toBe("limit reached.");
});

test("a missing repository is not papered over", async () => {
  const { d, fetch } = deps(snap(0), async () => {
    throw new ForgeError("not found", "not-found");
  });
  await expect(loadSnapshot("k", fetch, {}, d)).rejects.toThrow("not found");
});

test("with nothing saved, errors pass through", async () => {
  const { d, fetch } = deps(undefined, async () => {
    throw new ForgeError("offline", "network");
  });
  await expect(loadSnapshot("k", fetch, {}, d)).rejects.toThrow("offline");
});

test("a sign-in that's needed is not papered over", async () => {
  const { d, fetch } = deps(snap(0), async () => {
    throw new ForgeError("sign in", "unauthorized");
  });
  await expect(loadSnapshot("k", fetch, {}, d)).rejects.toThrow("sign in");
});
