import { describe, expect, test } from "bun:test";
import { challengeFor } from "../src/forge/auth";
import { blobSha } from "../src/forge/folder";
import { ForgeError } from "../src/forge/http";
import { MemoryFS } from "../src/forge/memfs";
import {
  forgejo,
  github,
  gitlab,
  type RepoSnapshot,
} from "../src/forge/readers";
import { detectKind, respell, snapshotAt, splits } from "../src/forge/source";
import {
  formatRepoSpec,
  originOf,
  parseRepoSpec,
  type RepoSpec,
} from "../src/forge/spec";

const gh = (rest: Omit<RepoSpec, "host">): RepoSpec => ({
  host: "github.com",
  ...rest,
});

test("parseRepoSpec refuses . and .. as names, which would steer API paths", () => {
  for (const text of ["../user", "./x", "o/..", "gitlab.com/../x"])
    expect(parseRepoSpec(text)).toBeNull();
  expect(parseRepoSpec("o/.dotfiles")?.repo).toBe(".dotfiles");
});

describe("parseRepoSpec on GitHub", () => {
  test("owner/name", () => {
    expect(parseRepoSpec("gleachkr/Lean0")).toEqual(
      gh({ owner: "gleachkr", repo: "Lean0" }),
    );
  });

  test("ref and subdirectory", () => {
    expect(parseRepoSpec("gleachkr/Aufbau@v1/tests/cli")).toEqual(
      gh({ owner: "gleachkr", repo: "Aufbau", ref: "v1", path: "tests/cli" }),
    );
  });

  test("github.com URLs, including tree links", () => {
    expect(parseRepoSpec("https://github.com/gleachkr/Lean0")).toEqual(
      gh({ owner: "gleachkr", repo: "Lean0" }),
    );
    expect(
      parseRepoSpec("https://github.com/gleachkr/Lean0/tree/main/spec/tg/"),
    ).toEqual(
      gh({ owner: "gleachkr", repo: "Lean0", ref: "main", path: "spec/tg" }),
    );
    expect(parseRepoSpec("github.com/a/b.git")).toEqual(
      gh({ owner: "a", repo: "b" }),
    );
  });

  test("rejects what isn't a repository", () => {
    expect(parseRepoSpec("")).toBeNull();
    expect(parseRepoSpec("justone")).toBeNull();
    expect(parseRepoSpec("a b/c")).toBeNull();
    expect(parseRepoSpec("https://github.com/a/b/tree")).toBeNull();
  });
});

describe("parseRepoSpec on other hosts", () => {
  test("GitLab's nested groups, and /-/ links", () => {
    expect(parseRepoSpec("https://gitlab.com/group/sub/project")).toEqual({
      host: "gitlab.com",
      owner: "group/sub",
      repo: "project",
    });
    expect(
      parseRepoSpec("https://gitlab.com/group/sub/project/-/tree/main/spec"),
    ).toEqual({
      host: "gitlab.com",
      owner: "group/sub",
      repo: "project",
      ref: "main",
      path: "spec",
    });
    expect(parseRepoSpec("gitlab.com/g/p@v2/a/b")).toEqual({
      host: "gitlab.com",
      owner: "g",
      repo: "p",
      ref: "v2",
      path: "a/b",
    });
    expect(parseRepoSpec("gitlab.com/g/p/-/a")).toEqual({
      host: "gitlab.com",
      owner: "g",
      repo: "p",
      path: "a",
    });
  });

  test("Codeberg's src/branch links", () => {
    expect(
      parseRepoSpec("https://codeberg.org/o/r/src/branch/main/proofs"),
    ).toEqual({
      host: "codeberg.org",
      owner: "o",
      repo: "r",
      ref: "main",
      path: "proofs",
    });
    expect(parseRepoSpec("codeberg.org/o/r/proofs")).toEqual({
      host: "codeberg.org",
      owner: "o",
      repo: "r",
      path: "proofs",
    });
  });

  test("git URLs keep .git, which ends the repository's path", () => {
    expect(parseRepoSpec("https://git.example.org/pub/proofs.git")).toEqual({
      host: "git.example.org",
      owner: "pub",
      repo: "proofs.git",
    });
    expect(parseRepoSpec("git.example.org/pub/proofs.git/spec")).toEqual({
      host: "git.example.org",
      owner: "pub",
      repo: "proofs.git",
      path: "spec",
    });
    expect(parseRepoSpec("https://git.sr.ht/~user/proofs")).toEqual({
      host: "git.sr.ht",
      owner: "~user",
      repo: "proofs",
    });
    expect(parseRepoSpec("localhost:3000/o/r")).toEqual({
      host: "localhost:3000",
      owner: "o",
      repo: "r",
    });
  });

  test("format is the inverse of parse", () => {
    for (const text of [
      "a/b",
      "a/b@dev",
      "a/b/x/y",
      "a/b@dev/x",
      "gitlab.com/g/s/p",
      "gitlab.com/g/p@main/x",
      "gitlab.com/g/p/-/x/y",
      "codeberg.org/o/r/x",
      "codeberg.org/o/r@v1",
      "git.example.org/pub/proofs.git/-/spec",
    ]) {
      const spec = parseRepoSpec(text);
      expect(spec).not.toBeNull();
      if (spec) expect(formatRepoSpec(spec)).toBe(text);
    }
  });

  test("a host found to be Forgejo is respelled as owner/name", () => {
    const spec = parseRepoSpec("git.example.org/o/r/proofs") as RepoSpec;
    expect(spec.owner).toBe("o/r");
    expect(respell(spec, "forgejo")).toEqual({
      host: "git.example.org",
      owner: "o",
      repo: "r",
      path: "proofs",
    });
    expect(respell(spec, "gitlab")).toEqual(spec);
  });
});

type Route = [RegExp, () => Response];
function fakeFetch(routes: Route[], calls: string[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push(
      `${url}${(init?.headers as Record<string, string>)?.Authorization ? " (signed in)" : ""}`,
    );
    for (const [pattern, answer] of routes)
      if (pattern.test(url)) return answer();
    return new Response("nope", { status: 404 });
  };
}

const context = (fetch: ReturnType<typeof fakeFetch>, token?: string) => ({
  name: "Forge",
  host: "example",
  fetch,
  token,
});

describe("the GitHub reader", () => {
  const tree = {
    truncated: false,
    tree: [
      { type: "blob", path: "README.md", sha: "1", size: 3 },
      { type: "blob", path: "spec/b.mm0", sha: "2", size: 5 },
      { type: "blob", path: "spec/a.auf", sha: "3", size: 7 },
      { type: "tree", path: "spec", sha: "4" },
      { type: "blob", path: "other/c.mm0", sha: "5", size: 1 },
    ],
  };
  const routes: Route[] = [
    [/\/repos\/o\/r$/, () => Response.json({ default_branch: "main" })],
    [/\/commits\//, () => new Response("deadbeef\n")],
    [/\/git\/trees\/deadbeef/, () => Response.json(tree)],
    [/\/git\/blobs\/3$/, () => new Response("blob text")],
    [/raw\.githubusercontent/, () => new Response("raw text")],
  ];

  test("resolves the default branch and keeps proof files under the path", async () => {
    const calls: string[] = [];
    const snapshot = await github.snapshot(
      gh({ owner: "o", repo: "r", path: "spec" }),
      context(fakeFetch(routes, calls)),
    );
    expect(snapshot.ref).toBe("main");
    expect(snapshot.commit).toBe("deadbeef");
    expect(snapshot.files.map((f) => f.path)).toEqual([
      "spec/a.auf",
      "spec/b.mm0",
    ]);
    expect(calls).toHaveLength(3);
  });

  test("skips the repository lookup when a ref is given", async () => {
    const calls: string[] = [];
    await github.snapshot(
      gh({ owner: "o", repo: "r", ref: "dev" }),
      context(fakeFetch(routes, calls)),
    );
    expect(calls[0]).toContain("/commits/dev");
    expect(calls).toHaveLength(2);
  });

  test("reads from the raw host anonymously, and the API when signed in", async () => {
    const snapshot = await github.snapshot(
      gh({ owner: "o", repo: "r", path: "spec" }),
      context(fakeFetch(routes)),
    );
    const calls: string[] = [];
    expect(
      await github.read(
        snapshot,
        "spec/a.auf",
        context(fakeFetch(routes, calls)),
      ),
    ).toBe("raw text");
    expect(
      await github.read(
        snapshot,
        "spec/a.auf",
        context(fakeFetch(routes, calls), "t"),
      ),
    ).toBe("blob text");
    expect(calls[0]).toContain(
      "raw.githubusercontent.com/o/r/deadbeef/spec/a.auf",
    );
    expect(calls[1]).toContain("/git/blobs/3 (signed in)");
  });

  test("reads vienna.toml by the API when signed in, as any file", async () => {
    // A private repository's manifest isn't on the raw host to anyone.
    const withManifest = {
      ...tree,
      tree: [
        ...tree.tree,
        { type: "blob", path: "spec/vienna.toml", sha: "6", size: 9 },
      ],
    };
    const manifestRoutes: Route[] = [
      [/\/git\/trees\/deadbeef/, () => Response.json(withManifest)],
      [/\/git\/blobs\/6$/, () => new Response("[plugins]")],
      ...routes,
    ];
    const snapshot = await github.snapshot(
      gh({ owner: "o", repo: "r", path: "spec" }),
      context(fakeFetch(manifestRoutes)),
    );
    expect(snapshot.manifest?.path).toBe("spec/vienna.toml");
    const calls: string[] = [];
    expect(
      await github.read(
        snapshot,
        "spec/vienna.toml",
        context(fakeFetch(manifestRoutes, calls), "t"),
      ),
    ).toBe("[plugins]");
    expect(calls[0]).toContain("/git/blobs/6 (signed in)");
  });

  test("reads a file's bytes as they are, by the same ways", async () => {
    const snapshot = await github.snapshot(
      gh({ owner: "o", repo: "r", path: "spec" }),
      context(fakeFetch(routes)),
    );
    const bytes = await github.readBytes(
      snapshot,
      "spec/a.auf",
      context(fakeFetch(routes)),
    );
    expect(new TextDecoder().decode(bytes)).toBe("raw text");
    // Sizes kept from the listing: a file too large for a plugin is
    // refused before it's fetched.
    expect(snapshot.files.find((f) => f.path === "spec/a.auf")?.size).toBe(7);
  });

  test("explains a missing repository, and suggests signing in", async () => {
    const missing = github.snapshot(
      gh({ owner: "o", repo: "x" }),
      context(fakeFetch([])),
    );
    await expect(missing).rejects.toThrow(ForgeError);
    await expect(missing).rejects.toThrow(/sign in/);
  });

  test("explains the anonymous rate limit", async () => {
    const limited = fakeFetch([
      [
        /./,
        () =>
          new Response("", {
            status: 403,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": "0",
            },
          }),
      ],
    ]);
    await expect(
      github.snapshot(gh({ owner: "o", repo: "x" }), context(limited)),
    ).rejects.toThrow(/limit for anonymous requests/);
  });
});

describe("the GitLab reader", () => {
  const base = "https://gitlab.com/api/v4/projects/g%2Fs%2Fp";
  const spec: RepoSpec = {
    host: "gitlab.com",
    owner: "g/s",
    repo: "p",
    path: "spec",
  };

  test("follows keyset pages and lists the folder asked for", async () => {
    const calls: string[] = [];
    const fetch = fakeFetch(
      [
        [
          /projects\/g%2Fs%2Fp$/,
          () => Response.json({ default_branch: "main" }),
        ],
        [/repository\/commits\/main$/, () => Response.json({ id: "c0ffee" })],
        [
          /page_token=next/,
          () =>
            Response.json([{ type: "blob", path: "spec/b.mm0", id: "2" }]),
        ],
        [
          /repository\/tree\?/,
          () =>
            Response.json(
              [
                { type: "blob", path: "spec/a.auf", id: "1" },
                { type: "tree", path: "spec/sub", id: "9" },
                { type: "blob", path: "spec/notes.md", id: "3" },
              ],
              {
                headers: {
                  Link: `<${base}/repository/tree?page_token=next>; rel="next"`,
                },
              },
            ),
        ],
        [/files\/spec%2Fa\.auf\/raw\?ref=c0ffee/, () => new Response("text")],
      ],
      calls,
    );
    const snapshot = await gitlab.snapshot(spec, context(fetch));
    expect(snapshot.commit).toBe("c0ffee");
    expect(snapshot.files.map((f) => [f.path, f.sha])).toEqual([
      ["spec/a.auf", "1"],
      ["spec/b.mm0", "2"],
    ]);
    expect(calls[2]).toContain("path=spec");
    expect(await gitlab.read(snapshot, "spec/a.auf", context(fetch))).toBe(
      "text",
    );
    expect([
      ...(await gitlab.readBytes(snapshot, "spec/a.auf", context(fetch))),
    ]).toEqual([...new TextEncoder().encode("text")]);
  });
});

describe("the Forgejo reader", () => {
  test("pages through the tree until the total is reached", async () => {
    const page = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        type: "blob",
        path: `f${i}.mm0`,
        sha: String(i),
        size: 1,
      }));
    const calls: string[] = [];
    const fetch = fakeFetch(
      [
        [/repos\/o\/r$/, () => Response.json({ default_branch: "main" })],
        [/commits\?sha=main/, () => Response.json([{ sha: "abc" }])],
        [
          /page=1$/,
          () =>
            Response.json({
              tree: page(1000),
              truncated: true,
              total_count: 1002,
            }),
        ],
        [
          /page=2$/,
          () =>
            Response.json({
              tree: page(2),
              truncated: true,
              total_count: 1002,
            }),
        ],
        [/raw\/f1\.mm0\?ref=abc/, () => new Response("text")],
      ],
      calls,
    );
    const spec: RepoSpec = { host: "codeberg.org", owner: "o", repo: "r" };
    const snapshot = await forgejo.snapshot(spec, context(fetch));
    expect(snapshot.files).toHaveLength(1002);
    expect(snapshot.truncated).toBe(false);
    expect(calls.filter((c) => c.includes("/git/trees/"))).toHaveLength(2);
    expect(await forgejo.read(snapshot, "f1.mm0", context(fetch))).toBe(
      "text",
    );
  });
});

describe("detectKind", () => {
  test("Forgejo answers /api/v1/version", async () => {
    const fetch = fakeFetch([
      [/api\/v1\/version/, () => Response.json({ version: "9" })],
    ]);
    expect(await detectKind("x.org", fetch)).toBe("forgejo");
  });
  test("GitLab answers /api/v4/version with 401", async () => {
    const fetch = fakeFetch([
      [/api\/v4\/version/, () => new Response("", { status: 401 })],
    ]);
    expect(await detectKind("x.org", fetch)).toBe("gitlab");
  });
  test("anything else, or nothing, is git", async () => {
    const offline = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await detectKind("x.org", offline)).toBe("git");
    expect(await detectKind("x.org", fakeFetch([]))).toBe("git");
  });
});

test("PKCE challenge matches RFC 7636's example", async () => {
  expect(
    await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
  ).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("blob ids match git's", async () => {
  // `printf 'hello\n' | git hash-object --stdin`
  expect(await blobSha("hello\n")).toBe(
    "ce013625030ba8dba906f756967f9e9ca394464a",
  );
});

test("the memory file system behaves as isomorphic-git expects", async () => {
  const { promises: fs } = new MemoryFS();
  await fs.mkdir("/a");
  await fs.writeFile("/a/b/c.txt", "hi");
  expect(await fs.readdir("/a")).toEqual(["b"]);
  expect(await fs.readFile("/a/b/c.txt", "utf8")).toBe("hi");
  expect((await fs.stat("/a/b")).isDirectory()).toBe(true);
  await expect(fs.mkdir("/a")).rejects.toMatchObject({ code: "EEXIST" });
  await expect(fs.readFile("/nope")).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(fs.rmdir("/a")).rejects.toMatchObject({ code: "ENOTEMPTY" });
  await fs.unlink("/a/b/c.txt");
  await fs.rmdir("/a/b");
  expect(await fs.readdir("/a")).toEqual([]);
});

test("hosts on this machine are plain http, others https", () => {
  expect(originOf("localhost:8080")).toBe("http://localhost:8080");
  expect(originOf("127.0.0.1")).toBe("http://127.0.0.1");
  expect(originOf("git.example.org")).toBe("https://git.example.org");
});

describe("branches with slashes", () => {
  const spec = (text: string) => parseRepoSpec(text) as RepoSpec;

  test("every split of the branch and folder is a guess, shortest first", () => {
    expect(
      splits(spec("o/r@feature/x/spec")).map((s) => [s.ref, s.path]),
    ).toEqual([
      ["feature", "x/spec"],
      ["feature/x", "spec"],
      ["feature/x/spec", undefined],
    ]);
    expect(splits(spec("o/r@main"))).toEqual([spec("o/r@main")]);
    expect(splits(spec("o/r/spec"))).toEqual([spec("o/r/spec")]);
  });

  test("a dash after a branch is part of its name, on GitLab too", () => {
    expect(spec("gitlab.com/g/p@feature/-/x")).toEqual({
      host: "gitlab.com",
      owner: "g",
      repo: "p",
      ref: "feature",
      path: "-/x",
    });
    expect(spec("gitlab.com/g/p/-/spec").path).toBe("spec");
  });

  const listing = (s: RepoSpec): RepoSnapshot => ({
    spec: s,
    ref: s.ref ?? "main",
    commit: "c",
    files: [],
    truncated: false,
    fetchedAt: 0,
  });
  const forge = (branches: string[]) => {
    const asked: string[] = [];
    const list = async (s: RepoSpec) => {
      asked.push(s.ref ?? "");
      if (!branches.includes(s.ref ?? ""))
        throw new ForgeError(`no branch ${s.ref}`, "not-found");
      return listing(s);
    };
    return { asked, list };
  };

  test("the forge says where the branch's name ends", async () => {
    const { asked, list } = forge(["feature/x"]);
    const snapshot = await snapshotAt(
      spec("o/r@feature/x/spec"),
      undefined,
      list,
    );
    expect([snapshot.spec.ref, snapshot.spec.path]).toEqual([
      "feature/x",
      "spec",
    ]);
    expect(asked).toEqual(["feature", "feature/x"]);
  });

  test("the split that worked last time is tried first", async () => {
    const { asked, list } = forge(["feature/x"]);
    const saved = listing({
      ...spec("o/r@feature/x/spec"),
      ref: "feature/x",
    });
    await snapshotAt(spec("o/r@feature/x/spec"), saved, list);
    expect(asked).toEqual(["feature/x"]);
  });

  test("with no such branch, the first guess's error is the one said", async () => {
    const { list } = forge([]);
    await expect(
      snapshotAt(spec("o/r@nope/spec"), undefined, list),
    ).rejects.toThrow("no branch nope");
  });

  test("other failures aren't taken for a wrong guess", async () => {
    let asked = 0;
    await expect(
      snapshotAt(spec("o/r@feature/x"), undefined, async () => {
        asked++;
        throw new ForgeError("rate limited", "rate-limit");
      }),
    ).rejects.toThrow("rate limited");
    expect(asked).toBe(1);
  });
});
