import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  blobSha,
  commitToMirror,
  MOCK_TOKEN,
  parseMirrors,
  resetMirrorCommits,
  serveMirror,
} from "../scripts/mirror";
import {
  type Change,
  CommitRefusal,
  type Committer,
  checkUpstream,
  forgejoCommitter,
  githubCommitter,
  gitlabCommitter,
} from "../src/forge/commit";
import { type RequestContext, useMirror } from "../src/forge/http";
import {
  forgejo,
  github,
  gitlab,
  type Reader,
  type RepoSnapshot,
} from "../src/forge/readers";
import type { RepoSpec } from "../src/forge/spec";

// Each forge's committer, against the mirror's imitation of its API: the
// same requests a page would send, answered from tests/fixtures/multi,
// with commits kept in the mirror's memory.

const fixture = resolve(import.meta.dir, "fixtures/multi");
const mirrors = parseMirrors(
  [
    `fixture/commit=${fixture}`,
    `gitlab.com/fixture/commit=${fixture}`,
    `codeberg.org/fixture/commit=${fixture}`,
  ].join(","),
);
const MIRROR = "http://mirror";

const fetchMirror = async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  const path = url.pathname.slice(1);
  const response = await serveMirror(mirrors, path, new Request(url, init));
  return response ?? new Response("Not mirrored", { status: 404 });
};

useMirror(MIRROR);
afterAll(() => useMirror(null));
beforeEach(() => resetMirrorCommits());

const sha = (text: string) => blobSha(Buffer.from(text));

const FORGES: Array<{
  name: string;
  spec: RepoSpec;
  mirrored: string;
  reader: Reader;
  committer: Committer;
}> = [
  {
    name: "GitHub",
    spec: { host: "github.com", owner: "fixture", repo: "commit" },
    mirrored: "github.com/fixture/commit",
    reader: github,
    committer: githubCommitter,
  },
  {
    name: "GitLab",
    spec: { host: "gitlab.com", owner: "fixture", repo: "commit" },
    mirrored: "gitlab.com/fixture/commit",
    reader: gitlab,
    committer: gitlabCommitter,
  },
  {
    name: "Codeberg",
    spec: { host: "codeberg.org", owner: "fixture", repo: "commit" },
    mirrored: "codeberg.org/fixture/commit",
    reader: forgejo,
    committer: forgejoCommitter,
  },
];

for (const forge of FORGES) {
  describe(forge.name, () => {
    const context = (token: string | null = MOCK_TOKEN): RequestContext => ({
      name: forge.name,
      host: forge.spec.host,
      token,
      fetch: fetchMirror,
    });
    const open = () => forge.reader.snapshot(forge.spec, context());
    const change = (snapshot: RepoSnapshot, path: string, text: string) => {
      const base = snapshot.files.find((f) => f.path === path)?.sha;
      if (!base) throw new Error(`no ${path}`);
      return { path, text, base } satisfies Change;
    };

    test("signed out, it asks to sign in", async () => {
      const snapshot = await open();
      const refused = await forge.committer
        .prepare(snapshot, context(null))
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CommitRefusal);
      expect(refused.remedy).toBe("sign-in");
    });

    test("only a branch can take a commit", async () => {
      const snapshot = { ...(await open()), ref: "v1.0" };
      const refused = await forge.committer
        .prepare(snapshot, context())
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CommitRefusal);
      expect(refused.message).toMatch(/isn't a branch/);
    });

    test("every edit goes in one commit", async () => {
      const snapshot = await open();
      await forge.committer.prepare(snapshot, context());
      const changes = [
        change(snapshot, "main.auf", "-- edited\n"),
        change(snapshot, "base.mm0", "-- also edited\n"),
      ];
      const commit = await forge.committer.commit(
        snapshot,
        changes,
        "Edit 2 files",
        context(),
      );
      expect(commit).not.toBe(snapshot.commit);
      const after = await open();
      expect(after.commit).toBe(commit);
      const blob = (path: string) =>
        after.files.find((f) => f.path === path)?.sha;
      expect(blob("main.auf")).toBe(sha("-- edited\n"));
      expect(blob("base.mm0")).toBe(sha("-- also edited\n"));
      const file = after.files.find((f) => f.path === "main.auf");
      if (!file) throw new Error("main.auf is gone");
      expect(await forge.reader.read(after, "main.auf", context())).toBe(
        "-- edited\n",
      );
    });

    test("a moved branch takes the commit if the files didn't change", async () => {
      const snapshot = await open();
      commitToMirror(forge.mirrored, { "lemmas.auf": "-- theirs\n" });
      const commit = await forge.committer.commit(
        snapshot,
        [change(snapshot, "main.auf", "-- mine\n")],
        "Edit main.auf",
        context(),
      );
      const after = await open();
      expect(after.commit).toBe(commit);
      const blob = (path: string) =>
        after.files.find((f) => f.path === path)?.sha;
      expect(blob("main.auf")).toBe(sha("-- mine\n"));
      expect(blob("lemmas.auf")).toBe(sha("-- theirs\n"));
    });

    test("a file changed between the check and the commit is refused, to retry", async () => {
      const snapshot = await open();
      // Someone commits just after the file's blob is checked.
      let raced = false;
      const racing: RequestContext = {
        ...context(),
        fetch: async (input, init) => {
          const response = await fetchMirror(input, init);
          const checking =
            (init?.method ?? "GET") === "GET" &&
            /\/(contents|repository\/files)\/main\.auf/.test(input);
          if (checking && !raced) {
            raced = true;
            commitToMirror(forge.mirrored, { "main.auf": "-- theirs\n" });
          }
          return response;
        },
      };
      const refused = await forge.committer
        .commit(
          snapshot,
          [change(snapshot, "main.auf", "-- mine\n")],
          "Edit main.auf",
          racing,
        )
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CommitRefusal);
      expect(refused.remedy).toBe("retry");
      const after = await open();
      expect(after.files.find((f) => f.path === "main.auf")?.sha).toBe(
        sha("-- theirs\n"),
      );
    });

    test("a file changed upstream refuses the commit, naming it", async () => {
      const snapshot = await open();
      commitToMirror(forge.mirrored, { "main.auf": "-- theirs\n" });
      const refused = await forge.committer
        .commit(
          snapshot,
          [
            change(snapshot, "main.auf", "-- mine\n"),
            change(snapshot, "base.mm0", "-- mine too\n"),
          ],
          "Edit 2 files",
          context(),
        )
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CommitRefusal);
      expect(refused.message).toMatch(
        /^main\.auf has changed since you opened it/,
      );
      // Nothing was committed: their change stands, base.mm0 is as it was.
      const after = await open();
      const blob = (path: string) =>
        after.files.find((f) => f.path === path)?.sha;
      expect(blob("main.auf")).toBe(sha("-- theirs\n"));
      expect(blob("base.mm0")).toBe(
        snapshot.files.find((f) => f.path === "base.mm0")?.sha,
      );
    });

    test("a new file, in a new folder, goes in the commit", async () => {
      const snapshot = await open();
      const commit = await forge.committer.commit(
        snapshot,
        [{ path: "more/new.mm0", text: "-- new\n", base: null }],
        "Make more/new.mm0",
        context(),
      );
      const after = await open();
      expect(after.commit).toBe(commit);
      expect(after.files.find((f) => f.path === "more/new.mm0")?.sha).toBe(
        sha("-- new\n"),
      );
      expect(after.files.length).toBe(snapshot.files.length + 1);
    });

    test("a path someone else made meanwhile refuses the commit", async () => {
      const snapshot = await open();
      commitToMirror(forge.mirrored, { "new.auf": "-- theirs\n" });
      const refused = await forge.committer
        .commit(
          snapshot,
          [{ path: "new.auf", text: "-- mine\n", base: null }],
          "Make new.auf",
          context(),
        )
        .catch((e) => e);
      expect(refused).toBeInstanceOf(CommitRefusal);
      expect(refused.message).toMatch(
        /^Someone else has made new\.auf since you started it/,
      );
    });
  });
}

test("the refusal names every changed file", async () => {
  const changes = ["a/x.auf", "y.mm0", "z.auf"].map((path) => ({
    path,
    text: "",
    base: "old",
  }));
  const refused = await checkUpstream(changes, async (path) =>
    path === "y.mm0" ? "old" : "new",
  ).catch((e) => e);
  expect(refused.message).toMatch(
    /^x\.auf and z\.auf have changed since you opened them/,
  );
});
