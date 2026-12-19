import { beforeEach, expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { Edits } from "../src/edits";
import type { RepoSnapshot } from "../src/forge/readers";
import type { Source } from "../src/forge/source";
import { listEdits, putEdit } from "../src/store";

// The edits' bookkeeping, on storage's in-memory fallback (bun has no
// IndexedDB).

let n = 0;
let key = "";
beforeEach(() => {
  key = `test/repo${++n}`;
});

const source = (extra: Partial<Source> = {}): Source => ({
  key,
  editsKey: (ref) => `${key}@${ref}`,
  title: key,
  text: key,
  origin: "GitHub",
  cacheable: true,
  load: async () => {
    throw new Error("unused");
  },
  read: async () => "",
  readBytes: async () => new Uint8Array(),
  ...extra,
});

const snapshot = (files: Record<string, string>): RepoSnapshot => ({
  spec: { host: "github.com", owner: "test", repo: "repo" },
  ref: "main",
  commit: "c1",
  files: Object.entries(files).map(([path, sha]) => ({ path, sha })),
  truncated: false,
  fetchedAt: 0,
});

function edits(src = source(), docs = new Map<string, Text>()) {
  return new Edits(
    src,
    (path) => docs.get(path) ?? null,
    () => {},
    () => {},
  );
}

test("an edit laid over the version it started from commits against it", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "a.auf",
    text: "mine",
    baseSha: "A",
    updated: 0,
  });
  const e = edits();
  const { files, conflicts } = await e.load(snapshot({ "a.auf": "A" }), [
    "theirs",
  ]);
  expect(files).toEqual([{ path: "a.auf", text: "mine" }]);
  expect(conflicts).toEqual([]);
  expect(e.commitBase("a.auf")).toBe("A");
});

test("an edit to a file changed upstream since keeps its old start", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "a.auf",
    text: "mine",
    baseSha: "A",
    updated: 0,
  });
  const e = edits();
  const { files, conflicts } = await e.load(snapshot({ "a.auf": "B" }), [
    "theirs",
  ]);
  expect(files).toEqual([{ path: "a.auf", text: "mine" }]);
  expect(conflicts).toEqual([{ path: "a.auf", kind: "changed" }]);
  // So the commit is checked against A, and refused.
  expect(e.commitBase("a.auf")).toBe("A");
  // Shown against what's there now.
  expect(e.base("a.auf")).toEqual({ sha: "B", text: "theirs" });
});

test("saving a conflicted edit doesn't forget where it started", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "a.auf",
    text: "mine",
    baseSha: "A",
    updated: 0,
  });
  const docs = new Map([["a.auf", Text.of(["mine, more"])]]);
  const e = edits(source(), docs);
  await e.load(snapshot({ "a.auf": "B" }), ["theirs"]);
  e.changed("a.auf");
  await e.flush();
  const [kept] = await listEdits(`${key}@main`);
  expect(kept?.baseSha).toBe("A");
  expect(kept?.text).toBe("mine, more");
});

test("an edit to a file gone upstream comes back as a new file, conflicted", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "gone.auf",
    text: "mine",
    baseSha: "A",
    updated: 0,
  });
  const e = edits();
  const { files, conflicts } = await e.load(snapshot({}), []);
  expect(files).toEqual([{ path: "gone.auf", text: "mine" }]);
  expect(conflicts).toEqual([{ path: "gone.auf", kind: "gone" }]);
  expect(e.isCreated("gone.auf")).toBe(true);
  expect(e.commitBase("gone.auf")).toBe("A");
});

test("a file made here that the repository now has too is a conflict", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "new.auf",
    text: "mine",
    baseSha: "",
    updated: 0,
  });
  const e = edits();
  const { conflicts } = await e.load(snapshot({ "new.auf": "T" }), [
    "theirs",
  ]);
  expect(conflicts).toEqual([{ path: "new.auf", kind: "made" }]);
  expect(e.commitBase("new.auf")).toBeNull();
});

test("edits are kept per branch, and old ones go to the default branch", async () => {
  await putEdit({
    repo: key,
    path: "a.auf",
    text: "old",
    baseSha: "A",
    updated: 0,
  });
  await putEdit({
    repo: `${key}@dev`,
    path: "b.auf",
    text: "dev's",
    baseSha: "B",
    updated: 0,
  });
  const e = edits(source({ legacyEditsKey: key }));
  const { files } = await e.load(snapshot({ "a.auf": "A", "b.auf": "B" }), [
    "a",
    "b",
  ]);
  expect(files).toEqual([
    { path: "a.auf", text: "old" },
    { path: "b.auf", text: "b" },
  ]);
  expect(await listEdits(key)).toEqual([]);
  expect((await listEdits(`${key}@main`)).map((e) => e.path)).toEqual([
    "a.auf",
  ]);
});

test("new files from another folder of the repository stay out", async () => {
  await putEdit({
    repo: `${key}@main`,
    path: "other/x.auf",
    text: "x",
    baseSha: "",
    updated: 0,
  });
  const e = edits(source({ folder: "here" }));
  const { files } = await e.load(snapshot({}), []);
  expect(files).toEqual([]);
});

test("CRLF files are kept and committed with CRLF, and unedited until typed in", async () => {
  const base = "a\r\nb\r\n";
  // CodeMirror reads CRLF as line breaks, and gives the text back with LF.
  const docs = new Map([["a.auf", Text.of(["a", "b", ""])]]);
  const e = edits(source(), docs);
  await e.load(snapshot({ "a.auf": "A" }), [base]);
  expect(e.textOf("a.auf", docs.get("a.auf") as Text)).toBe(base);
  e.changed("a.auf");
  await e.flush();
  expect(e.isEdited("a.auf")).toBe(false);
});

test("a commit takes the committed text as the base, keeping later typing", async () => {
  const docs = new Map([["a.auf", Text.of(["typed after"])]]);
  const e = edits(source(), docs);
  await e.load(snapshot({ "a.auf": "A" }), ["start"]);
  e.changed("a.auf");
  await e.flush();
  expect(e.isEdited("a.auf")).toBe(true);
  await e.committed([{ path: "a.auf", text: "committed", sha: "C" }]);
  expect(e.base("a.auf")).toEqual({ sha: "C", text: "committed" });
  expect(e.isEdited("a.auf")).toBe(true);
  const [kept] = await listEdits(`${key}@main`);
  expect(kept?.baseSha).toBe("C");
});

// A folder opened read-write: `disk` is what's in it, changed by tests to
// stand for other programs.
function folder(disk: Map<string, string>, delay = 0) {
  const writes: string[] = [];
  const src = source({
    cacheable: false,
    write: async (path, text) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      disk.set(path, text);
      writes.push(path);
    },
    create: async (path) => {
      disk.set(path, "");
    },
    remove: async (path) => {
      disk.delete(path);
    },
    peek: async (path) => disk.get(path) ?? null,
  });
  return { src, writes };
}

async function openFolder(disk: Map<string, string>, delay = 0) {
  const { src, writes } = folder(disk, delay);
  const docs = new Map<string, Text>();
  const e = edits(src, docs);
  const paths = [...disk.keys()];
  await e.load(
    snapshot(Object.fromEntries(paths.map((p) => [p, `sha-${p}`]))),
    paths.map((p) => disk.get(p) as string),
  );
  const type = (path: string, text: string) => {
    docs.set(path, Text.of(text.split("\n")));
    e.changed(path);
  };
  return { e, writes, type };
}

test("a folder's file is saved while it holds what Vienna read", async () => {
  const disk = new Map([["a.auf", "one"]]);
  const { e, type } = await openFolder(disk);
  type("a.auf", "two");
  await e.flush();
  expect(disk.get("a.auf")).toBe("two");
  type("a.auf", "three");
  await e.flush();
  expect(disk.get("a.auf")).toBe("three");
  expect(e.outside.size).toBe(0);
});

test("a folder's file changed outside Vienna isn't saved over", async () => {
  const disk = new Map([["a.auf", "one"]]);
  const { e, writes, type } = await openFolder(disk);
  disk.set("a.auf", "pulled");
  type("a.auf", "mine");
  await e.flush();
  expect(disk.get("a.auf")).toBe("pulled");
  expect(writes).toEqual([]);
  expect([...e.outside]).toEqual(["a.auf"]);
  expect(e.unsaved).toBe(true);
  // Until the person chooses to.
  await e.overwrite();
  expect(disk.get("a.auf")).toBe("mine");
  expect(e.outside.size).toBe(0);
  // And then saving goes on as before.
  type("a.auf", "mine too");
  await e.flush();
  expect(disk.get("a.auf")).toBe("mine too");
});

test("a folder's file deleted outside Vienna isn't made again", async () => {
  const disk = new Map([["a.auf", "one"]]);
  const { e, type } = await openFolder(disk);
  disk.delete("a.auf");
  type("a.auf", "mine");
  await e.flush();
  expect(disk.has("a.auf")).toBe(false);
  expect([...e.outside]).toEqual(["a.auf"]);
  e.abandon();
  expect(e.unsaved).toBe(false);
});

test("a folder's file changed outside to what Vienna has is fine", async () => {
  const disk = new Map([["a.auf", "one"]]);
  const { e, writes, type } = await openFolder(disk);
  disk.set("a.auf", "same");
  type("a.auf", "same");
  await e.flush();
  expect(writes).toEqual([]);
  expect(e.outside.size).toBe(0);
  type("a.auf", "next");
  await e.flush();
  expect(disk.get("a.auf")).toBe("next");
});

test("saves one after another don't take Vienna's own write for another's", async () => {
  const disk = new Map([["a.auf", "one"]]);
  const { e, type } = await openFolder(disk, 20);
  type("a.auf", "two");
  const first = e.flush();
  type("a.auf", "three");
  await Promise.all([first, e.flush()]);
  expect(disk.get("a.auf")).toBe("three");
  expect(e.outside.size).toBe(0);
});

test("files changed outside are found, and Vienna's own saves aren't", async () => {
  const disk = new Map([
    ["a.auf", "one"],
    ["b.auf", "two"],
    ["c.auf", "three"],
  ]);
  const { e, type } = await openFolder(disk);
  type("a.auf", "mine");
  await e.flush();
  disk.set("b.auf", "pulled");
  disk.delete("c.auf");
  expect(await e.changedOutside()).toEqual(["b.auf", "c.auf"]);
});

test("a new file written to outside Vienna isn't deleted with it", async () => {
  const disk = new Map<string, string>();
  const { e } = await openFolder(disk);
  await e.create("n.auf");
  disk.set("n.auf", "theirs");
  await e.remove("n.auf");
  expect(disk.get("n.auf")).toBe("theirs");
  await e.create("m.auf");
  await e.remove("m.auf");
  expect(disk.has("m.auf")).toBe(false);
});
