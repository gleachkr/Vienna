import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  blobSha,
  MOCK_TOKEN,
  parseMirrors,
  serveMirror,
} from "../scripts/mirror";

const fixture = resolve(import.meta.dir, "fixtures/multi");
const mirrors = parseMirrors(`fixture/multi=${fixture}`);
const get = (path: string, init?: RequestInit) =>
  serveMirror(mirrors, path, new Request(`http://x/${path}`, init));

test("parseMirrors reads names, folders and ~", () => {
  const parsed = parseMirrors("a/b=~/x, c/d=/tmp/y,broken");
  expect(parsed.get("github.com/a/b")).toBe(resolve(homedir(), "x"));
  expect(parsed.get("github.com/c/d")).toBe("/tmp/y");
  expect(parsed.size).toBe(2);
  expect(parseMirrors("gitlab.com/g/s/p=/x").get("gitlab.com/g/s/p")).toBe(
    "/x",
  );
});

test("blob ids match git's", () => {
  const content = readFileSync(resolve(fixture, "main.mm0"));
  const git = Bun.spawnSync([
    "git",
    "hash-object",
    resolve(fixture, "main.mm0"),
  ]);
  expect(blobSha(content)).toBe(git.stdout.toString().trim());
});

test("the mirror answers like GitHub", async () => {
  const repo = await (
    await get("api.github.com/repos/fixture/multi")
  )?.json();
  expect(repo.default_branch).toBe("local");
  const commit = await (
    await get("api.github.com/repos/fixture/multi/commits/local")
  )?.text();
  const tree = await (
    await get(`api.github.com/repos/fixture/multi/git/trees/${commit}`)
  )?.json();
  // Everything, as a forge lists it: Vienna picks what it loads.
  expect(tree.tree.map((t: { path: string }) => t.path)).toEqual([
    "README.md",
    "base.auf",
    "base.mm0",
    "lemmas.auf",
    "main.auf",
    "main.mm0",
  ]);
  const raw = await (
    await get(`raw.githubusercontent.com/fixture/multi/${commit}/main.mm0`)
  )?.text();
  expect(raw).toBe(readFileSync(resolve(fixture, "main.mm0"), "utf8"));
  // Nothing under a dot, though: a checkout's .git, a secret in .env.
  const hidden = await get(
    `raw.githubusercontent.com/fixture/multi/${commit}/.git/config`,
  );
  expect(hidden?.status).toBe(404);
});

test("the mirror won't serve files outside a repository", async () => {
  const response = await get(
    "raw.githubusercontent.com/fixture/multi/c/..%2F..%2Fmirror.test.ts",
  );
  expect(response?.status).toBe(404);
});

test("the mirror answers like GitLab and Forgejo", async () => {
  const both = parseMirrors(
    `gitlab.com/g/s/p=${fixture},codeberg.org/o/r=${fixture}`,
  );
  // The server hands over the path without its query.
  const at = (path: string) =>
    serveMirror(
      both,
      path.split("?")[0] as string,
      new Request(`http://x/${path}`),
    );
  const gitlabTree = await (
    await at("gitlab.com/api/v4/projects/g%2Fs%2Fp/repository/tree")
  )?.json();
  expect(gitlabTree).toHaveLength(6);
  const raw = await (
    await at(
      "gitlab.com/api/v4/projects/g%2Fs%2Fp/repository/files/main.mm0/raw",
    )
  )?.text();
  expect(raw).toBe(readFileSync(resolve(fixture, "main.mm0"), "utf8"));
  const commits = await (
    await at("codeberg.org/api/v1/repos/o/r/commits?sha=local")
  )?.json();
  const tree = await (
    await at(`codeberg.org/api/v1/repos/o/r/git/trees/${commits[0].sha}`)
  )?.json();
  expect(tree.total_count).toBe(6);
});

test("a private repository answers only to the signed-in token", async () => {
  const options = {
    mockAuth: true,
    privateRepos: new Set(["github.com/fixture/multi"]),
  };
  const ask = (token?: string) =>
    serveMirror(
      mirrors,
      "api.github.com/repos/fixture/multi",
      new Request("http://x/", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
      options,
    );
  expect((await ask())?.status).toBe(404);
  expect((await ask(MOCK_TOKEN))?.status).toBe(200);
});
