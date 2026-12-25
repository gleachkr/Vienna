import { afterEach, describe, expect, test } from "bun:test";
import { layOut, missing, ordered, visible } from "../plugins/git/graph";
import { kindOf, tipsOf } from "../plugins/git/panel-state";
import { mergeRequestUrl, readLog, readRefs } from "../src/forge/refs";
import { parseRepoSpec, type RepoSpec } from "../src/forge/spec";
import { gitRequests } from "../src/git";
import { PluginHost } from "../src/plugins/host";

const spec = (text: string) => parseRepoSpec(text) as RepoSpec;
const context = (
  answer: (url: string) => Response,
  calls: string[] = [],
) => ({
  name: "F",
  host: "f",
  fetch: async (url: string) => {
    calls.push(url);
    return answer(url);
  },
});

describe("a repository's refs", () => {
  test("every page of them, by the forge's own links", async () => {
    const calls: string[] = [];
    const refs = await readRefs(
      "github",
      spec("o/r"),
      context((url) => {
        if (url.endsWith("/repos/o/r"))
          return Response.json({ default_branch: "main" });
        if (url.includes("/tags"))
          return Response.json([{ name: "v1", commit: { sha: "t" } }]);
        const second = url.includes("page=2");
        return Response.json(
          [
            {
              name: second ? "b" : "main",
              commit: { sha: second ? "2" : "1" },
            },
          ],
          second
            ? undefined
            : {
                headers: {
                  link: '<https://api.github.com/repos/o/r/branches?per_page=100&page=2>; rel="next"',
                },
              },
        );
      }, calls),
    );
    expect(refs).toEqual({
      branches: [
        { name: "main", commit: "1" },
        { name: "b", commit: "2" },
      ],
      tags: [{ name: "v1", commit: "t" }],
      default: "main",
      truncated: false,
    });
    expect(calls).toHaveLength(4);
  });

  test("a history, a page at a time, each forge's shape", async () => {
    const next = { headers: { link: '<https://gitlab.com/n>; rel="next"' } };
    expect(
      await readLog(
        "gitlab",
        spec("gitlab.com/g/p"),
        "a/b",
        2,
        context((url) => {
          expect(url).toContain("ref_name=a%2Fb&per_page=30&page=2");
          return Response.json(
            [
              {
                id: "1",
                parent_ids: ["0"],
                title: "T",
                author_name: "A",
                authored_date: "D",
              },
            ],
            next,
          );
        }),
      ),
    ).toEqual({
      commits: [
        { id: "1", parents: ["0"], subject: "T", author: "A", date: "D" },
      ],
      more: true,
    });
    expect(
      await readLog(
        "forgejo",
        spec("codeberg.org/o/r"),
        "main",
        1,
        context(() =>
          Response.json([
            {
              sha: "1",
              parents: [{ sha: "0" }],
              commit: {
                message: "T\n\nmore",
                author: { name: "A", date: "D" },
              },
            },
          ]),
        ),
      ),
    ).toEqual({
      commits: [
        { id: "1", parents: ["0"], subject: "T", author: "A", date: "D" },
      ],
      more: false,
    });
    expect(
      await readLog(
        "git",
        spec("h.org/r.git"),
        "main",
        1,
        context(() => new Response()),
      ),
    ).toBeNull();
  });

  test("the page for merging, by forge", () => {
    expect(mergeRequestUrl("github", spec("o/r"), "a#b/c")).toBe(
      "https://github.com/o/r/compare/a%23b/c?expand=1",
    );
    expect(mergeRequestUrl("github", spec("o/r"), null)).toBe(
      "https://github.com/o/r/pulls",
    );
    expect(mergeRequestUrl("gitlab", spec("gitlab.com/g/s/p"), null)).toBe(
      "https://gitlab.com/g/s/p/-/merge_requests",
    );
    expect(mergeRequestUrl("git", spec("h.org/x/r.git"), "a")).toBeNull();
  });

  test("what the ref open is", () => {
    const refs = {
      branches: [{ name: "main", commit: "1" }],
      tags: [{ name: "v1", commit: "1" }],
      default: "main",
      truncated: false,
    };
    const sha = "0123456789012345678901234567890123456789";
    expect(kindOf("main", refs)).toBe("branch");
    expect(kindOf("v1", refs)).toBe("tag");
    expect(kindOf(sha, refs)).toBe("commit");
    expect(kindOf("past-the-end", { ...refs, truncated: true })).toBe(
      "branch",
    );
  });
});

describe("the git permission", () => {
  const ask = async (
    permissions: string[],
    method: string,
    open = false,
  ): Promise<unknown> => {
    const host = new PluginHost("r", {
      git: async (name: string) => name,
    } as never);
    const running = {
      loaded: { descriptor: { title: "T", permissions } },
      commands: new Map(),
    };
    const inner = host as unknown as {
      frames: unknown[];
      request(
        r: unknown,
        m: string,
        p: unknown,
        reply: (a: unknown) => void,
      ): void;
    };
    if (open) inner.frames = [{ running }];
    return new Promise((resolve) =>
      inner.request(running, method, null, resolve),
    );
  };
  const refused = (text: string) =>
    expect.objectContaining({
      error: expect.objectContaining({
        message: expect.stringContaining(text),
      }),
    });

  test("is asked for, and moves nothing unless it's in use", async () => {
    expect(await ask([], "vienna/git/refs")).toEqual(refused('"git"'));
    expect(await ask(["git"], "vienna/git/refs")).toEqual({ result: "refs" });
    for (const method of [
      "open",
      "mergeRequest",
      "stash/push",
      "stash/drop",
    ]) {
      expect(await ask(["git"], `vienna/git/${method}`)).toEqual(
        refused("only for while"),
      );
      expect(await ask(["git"], `vienna/git/${method}`, true)).toEqual({
        result: method,
      });
    }
  });
});

describe("what Vienna does for it", () => {
  const originals = { window: globalThis.window };
  afterEach(() => {
    Object.assign(globalThis, originals);
  });
  const requests = (over: object = {}, ref = "main") => {
    const went: string[] = [];
    const run = gitRequests({
      source: {
        key: "o/r",
        origin: "GitHub",
        git: {
          kind: "github",
          refs: async () => ({
            branches: [
              { name: "main", commit: "1" },
              { name: "b", commit: "2" },
            ],
            tags: [],
            default: "main",
            truncated: false,
          }),
          textAt: (r: string, d?: string) => (r === d ? "o/r" : `o/r@${r}`),
          mergeRequestUrl: (b: string | null) => `page:${b}`,
        },
        ...over,
      } as never,
      snapshot: () => ({ ref, commit: "1" }) as never,
      edits: () => ({ paths: () => ["a.auf"], unsaved: false }) as never,
      path: () => "a.auf",
      flush: async () => {},
      leave: async (hash) => {
        went.push(hash);
      },
    });
    return { run, went };
  };

  test("a folder has no head, and refuses the rest", async () => {
    const { run } = requests({ git: undefined });
    expect(await run("head", {})).toBeNull();
    expect(run("refs", {})).rejects.toThrow("no branches");
    expect(run("stash/push", {})).rejects.toThrow("no branches");
    expect(run("constructor", {})).rejects.toThrow("Vienna has no");
  });

  test("opens a ref at the same file, the default one unnamed", async () => {
    const { run, went } = requests();
    await run("open", { ref: "main" });
    await run("refs", {});
    await run("open", { ref: "main" });
    await run("open", { ref: "b" });
    expect(went).toEqual([
      "#o/r@main/-/a.auf",
      "#o/r/-/a.auf",
      "#o/r@b/-/a.auf",
    ]);
    expect(run("open", {})).rejects.toThrow("wants a ref");
  });

  test("a merge request is from a branch, or the list of them", async () => {
    const pages: string[] = [];
    globalThis.window = {
      open: (url: string) => {
        pages.push(url);
        return {};
      },
    } as never;
    for (const ref of ["b", "main", "0123456789abcdef"])
      await requests({}, ref).run("mergeRequest", {});
    expect(pages).toEqual(["page:b", "page:null", "page:null"]);
    globalThis.window = { open: () => null } as never;
    expect(requests({}, "b").run("mergeRequest", {})).rejects.toThrow(
      "allow Vienna pop-ups",
    );
  });

  test("without storage, nothing is set aside, and no edit is lost", async () => {
    const { listEdits, putEdit } = await import("../src/store");
    const edit = {
      repo: "o/r",
      path: "a.auf",
      text: "x",
      baseSha: "1",
      updated: 1,
    };
    await putEdit(edit);
    const { run, went } = requests();
    expect(run("stash/push", {})).rejects.toThrow("isn't keeping");
    expect(await listEdits("o/r")).toEqual([edit]);
    expect(went).toEqual([]);
  });
});

describe("the tree of commits", () => {
  /** "id parent parent", newest first. */
  const commits = (...lines: string[]) =>
    lines.map((line, i) => {
      const [id = "", ...parents] = line.split(" ");
      const date = new Date(Date.UTC(2026, 0, 28 - i)).toISOString();
      return { id, parents, subject: id, author: "A", date };
    });
  const lanes = (list: ReturnType<typeof commits>, trunk?: string) =>
    layOut(list, trunk).rows.map((r) => `${r.commit.id}${r.lane}`);

  test("the default branch runs down the first lane", () => {
    // A branch newer than it, and one going on from its last commit.
    expect(lanes(commits("b a", "m a", "a"), "m")).toEqual([
      "b1",
      "m0",
      "a0",
    ]);
    const { rows } = layOut(commits("b m", "m a", "a"), "m");
    expect(rows.map((r) => r.lane)).toEqual([1, 0, 0]);
    // Nothing in its lane until it begins, and the branch's line meets it.
    expect(rows[0]).toMatchObject({
      above: [],
      below: [{ from: 1, to: 1, beyond: false }],
    });
    expect(rows[1]?.above).toEqual([{ from: 1, to: 0, beyond: false }]);
    expect(rows[2]?.below).toEqual([]);
  });

  test("a merge has a line to each parent, and lanes are used again", () => {
    const { rows, lanes: widest } = layOut(
      commits("m2 m1 f", "f a", "m1 a", "a z", "g z", "z"),
      "m2",
    );
    expect(rows.map((r) => `${r.commit.id}${r.lane}`)).toEqual([
      "m20",
      "f1",
      "m10",
      "a0",
      "g1",
      "z0",
    ]);
    expect(rows[0]?.below).toEqual([
      { from: 0, to: 0, beyond: false },
      { from: 0, to: 1, beyond: false },
    ]);
    expect(widest).toBe(2);
  });

  test("a line goes on past what's been read", () => {
    const list = commits("m y", "b x");
    expect(missing(list)).toEqual(["y", "x"]);
    expect(layOut(list, "m").rows[1]).toEqual({
      commit: list[1] as never,
      lane: 1,
      above: [{ from: 0, to: 0, beyond: true }],
      below: [
        { from: 1, to: 1, beyond: true },
        { from: 0, to: 0, beyond: true },
      ],
    });
  });

  test("a branch left behind waits for the default one to go back", () => {
    const list = commits("b m2", "m1 m2", "m2 m3", "old z", "z");
    const ids = (open: string, more = list) =>
      visible(more, "m1", open)
        .map((c) => c.id)
        .join(" ");
    expect(ids("m1")).toBe("b m1 m2");
    // Unless it's the one open.
    expect(ids("old")).toBe("b m1 m2 old z");
    // Read to the beginning, everything is there.
    expect(ids("m1", [...list, ...commits("m3 z")])).toContain("old z");
  });

  test("a parent is after its child, whatever their clocks said", () => {
    expect(ordered(commits("a", "b a", "c b")).map((c) => c.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(ordered(commits("b a", "b a", "a"))).toHaveLength(2);
  });

  test("begins from the default branch, the open one, and a few more", () => {
    const branches = Array.from({ length: 20 }, (_, i) => ({
      name: `b${String(i).padStart(2, "0")}`,
      commit: `${i}`,
    }));
    const refs = { branches, tags: [], default: "b03", truncated: false };
    const tips = tipsOf({ ref: "b15", commit: "15" } as never, refs);
    expect(tips.slice(0, 3)).toEqual(["3", "15", "0"]);
    expect(tips).toHaveLength(10);
  });
});
