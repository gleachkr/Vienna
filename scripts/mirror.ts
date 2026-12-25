// A stand-in for forges that serves repositories from local folders, for
// development and tests. Vienna sends every forge request here instead
// (`<base>/<host>/<path>` for `https://<host>/<path>`), and the mirror
// answers in that host's dialect for the repositories it mirrors:
//
//   github.com (api.github.com, raw.githubusercontent.com)   GitHub's API
//   gitlab.com                                                GitLab's API
//   codeberg.org                                              Forgejo's API
//   any host, for a git repository                            git over HTTP
//
// It serves the working tree, uncommitted changes included. Blob ids are
// computed the way git computes them, so Vienna's cache stays correct as
// files change. A folder served over git's protocol must be a repository;
// it's served as committed. Requests for anything else pass through.
//
// Configure with VIENNA_MIRROR="name=/path/to/checkout,…", where a name is
// `owner/repo` on GitHub or `host/path/to/repo` elsewhere.
//
// For tests, it can also play each forge's sign-in (`mockAuth`): the
// authorize page sends the browser straight back with a code, the token
// endpoint trades it for `mock-token`, and `private` repositories answer
// only to that token, or over git, to the user `tester` with password
// `secret`.
//
// Commits through a forge's API (signed in) are kept in memory, over the
// folder's files: the mirror never writes to a folder. A push over git
// goes to the repository itself, so it's allowed only with `mockAuth`, to
// the throwaway repositories the tests make.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

export type Mirrors = Map<string, string>;

export function parseMirrors(text: string | undefined): Mirrors {
  const mirrors: Mirrors = new Map();
  for (const entry of (text ?? "").split(",")) {
    const at = entry.indexOf("=");
    if (at < 0) continue;
    const name = entry.slice(0, at).trim();
    const dir = entry
      .slice(at + 1)
      .trim()
      .replace(/^~(?=$|\/)/, homedir());
    // Names without a host are GitHub's.
    const host = name.split("/")[0] ?? "";
    const full =
      host.includes(".") || host.includes(":") ? name : `github.com/${name}`;
    if (name && dir) mirrors.set(full, resolve(dir));
  }
  return mirrors;
}

/** Directories that never hold a project's own proofs (non-git folders). */
const SKIP = new Set([
  "node_modules",
  "dist",
  "target",
  "zig-out",
  "zig-pkg",
]);

/**
 * The folder's files, as a forge would list its repository: in a git
 * checkout, what git lists (tracked, plus untracked files that aren't
 * ignored), so build output and vendored clones stay out; other folders
 * are walked. Nothing under a dot (.git, .env) either way, but for
 * `.vienna/`, a project's own plugins.
 */
async function listedFiles(root: string): Promise<string[]> {
  const git = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, stderr: "ignore" },
  );
  if (git.exitCode === 0) {
    const listed = git.stdout
      .toString()
      .split("\0")
      .filter((path) => path && !hidden(path));
    // Tracked files deleted from the working tree are still listed.
    const present = [];
    for (const path of new Set(listed)) {
      if (await Bun.file(join(root, path)).exists()) present.push(path);
    }
    return present.sort();
  }
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (hidden(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) await walk(full);
      } else out.push(relative(root, full).split(sep).join("/"));
    }
  }
  await walk(root);
  return out.sort();
}

/** Whether a path has a part starting with a dot (`.vienna` aside). */
const hidden = (path: string) =>
  path.split("/").some((p) => p.startsWith(".") && p !== ".vienna");

/** The id git gives a file's contents. */
export function blobSha(content: Buffer): string {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

/**
 * A mirrored repository: its name and its folder, at a branch. Its own
 * branch is `local`; another is made by committing to it
 * (`commitToMirror("github.com/o/r@branch", …)`), and holds the folder's
 * files with those over them.
 */
interface Repo {
  name: string;
  root: string;
  branch: string;
}
const LOCAL = "local";
const keyOf = (repo: Repo) =>
  repo.branch === LOCAL ? repo.name : `${repo.name}@${repo.branch}`;

/** A repository's branches, its own first. */
function branchesOf(repo: Repo): string[] {
  const prefix = `${repo.name}@`;
  const made = [...overlays.keys()].filter((key) => key.startsWith(prefix));
  return [LOCAL, ...made.map((key) => key.slice(prefix.length))];
}

/**
 * The repository at a branch or commit; null for part of a branch's name
 * (`feature` of `feature/x`), which git allows no branch to have. Anything
 * else is its own branch, whatever it's called.
 */
async function at(repo: Repo, ref: string): Promise<Repo | null> {
  const branches = branchesOf(repo);
  for (const branch of branches)
    if (branch === ref || (await listing({ ...repo, branch })).commit === ref)
      return { ...repo, branch };
  return branches.some((branch) => branch.startsWith(`${ref}/`))
    ? null
    : { ...repo, branch: LOCAL };
}

/** The refs and history a forge would give, each in its own dialect. */
async function history(repo: Repo) {
  const heads = await Promise.all(
    branchesOf(repo).map(async (branch) => ({
      name: branch,
      commit: (await listing({ ...repo, branch })).commit,
    })),
  );
  const [first] = heads as [{ name: string; commit: string }];
  const head = heads.find((h) => h.name === repo.branch) ?? first;
  const commit = (id: string, subject: string, ...parents: string[]) => ({
    id,
    subject,
    parents,
  });
  return {
    heads,
    tags: [{ name: "v1", commit: first.commit }],
    // A commit on each branch, from one they share.
    log: [
      commit(
        head.commit,
        head === first ? "Go on" : `Work on ${head.name}`,
        SHARED,
      ),
      commit(SHARED, "Start"),
    ],
  };
}
/** The commit every branch is from; its files are the own branch's. */
const SHARED = "5".repeat(40);
const AUTHOR = { name: "Tester", date: "2026-12-01T12:00:00Z" };

/**
 * Files committed through the mirror, per mirrored name, over the folder's
 * own. Kept in memory only.
 */
const overlays = new Map<string, Map<string, Buffer>>();

/** Forget every commit made through the mirror (between tests). */
export function resetMirrorCommits(): void {
  overlays.clear();
}

/** Commit to a mirrored repository, as someone else might (for tests). */
export function commitToMirror(
  name: string,
  files: Record<string, string>,
): void {
  const overlay = overlays.get(name) ?? new Map<string, Buffer>();
  for (const [path, text] of Object.entries(files))
    overlay.set(path, Buffer.from(text));
  overlays.set(name, overlay);
}

async function contentOf(repo: Repo, path: string): Promise<Buffer | null> {
  const committed = overlays.get(keyOf(repo))?.get(path);
  if (committed) return committed;
  // Nothing under a dot: a checkout's .git, a secret in .env.
  if (hidden(path)) return null;
  const file = resolve(repo.root, path);
  if (!file.startsWith(repo.root + sep)) return null;
  try {
    return await readFile(file);
  } catch {
    return null;
  }
}

async function listing(repo: Repo) {
  const tree = [];
  const paths = new Set(await listedFiles(repo.root));
  for (const path of overlays.get(keyOf(repo))?.keys() ?? []) paths.add(path);
  for (const path of [...paths].sort()) {
    const content = await contentOf(repo, path);
    if (!content) continue;
    tree.push({
      type: "blob",
      path,
      sha: blobSha(content),
      size: content.length,
    });
  }
  // The "commit" names this exact set of contents.
  const commit = createHash("sha1")
    .update(tree.map((t) => `${t.path} ${t.sha}`).join("\n"))
    .digest("hex");
  return { tree, commit };
}

const json = (value: unknown, init?: ResponseInit) =>
  Response.json(value, init);
const notFound = () => new Response("Not found", { status: 404 });

export interface MirrorOptions {
  /** Play the forges' sign-in, for tests. */
  mockAuth?: boolean;
  /** Repositories (by mirror name) that answer only when signed in. */
  privateRepos?: Set<string>;
}

export const MOCK_TOKEN = "mock-token";
const MOCK_BASIC = `Basic ${btoa("tester:secret")}`;

type Dialect = "github" | "gitlab" | "forgejo" | "git";
const DIALECTS: Record<string, Dialect> = {
  "github.com": "github",
  "api.github.com": "github",
  "raw.githubusercontent.com": "github",
  "gitlab.com": "gitlab",
  "codeberg.org": "forgejo",
};
const repoHost = (host: string) =>
  DIALECTS[host] === "github" ? "github.com" : host;

/**
 * Handle a request for a path under the mirror's base, e.g.
 * `api.github.com/repos/o/r`. Returns null for paths it doesn't serve.
 */
export async function serveMirror(
  mirrors: Mirrors,
  path: string,
  request: Request,
  options: MirrorOptions = {},
): Promise<Response | null> {
  try {
    return await route(mirrors, path, request, options);
  } catch (error) {
    console.error(`mirror: ${path}:`, error);
    return new Response(`Mirror failed: ${String(error)}`, { status: 500 });
  }
}

async function route(
  mirrors: Mirrors,
  path: string,
  request: Request,
  options: MirrorOptions,
): Promise<Response | null> {
  const url = new URL(request.url);
  const [host = "", ...rawParts] = path.split("/");
  if (!host) return null;
  const parts = rawParts.filter(Boolean).map(decodeURIComponent);
  const upstream = () =>
    passThrough(
      `https://${host}/${rawParts.join("/")}${url.search}`,
      request,
    );
  const dialect = DIALECTS[host] ?? "git";
  const authorization = request.headers.get("Authorization");
  const signedIn =
    authorization === `Bearer ${MOCK_TOKEN}` || authorization === MOCK_BASIC;

  // A mirrored repository by its path on this host, unless it's private
  // and the request isn't signed in, as a forge would hide it.
  const lookup = (repoPath: string): Repo | null | undefined => {
    const name = `${repoHost(host)}/${repoPath}`;
    const root = mirrors.get(name);
    if (!root) return undefined;
    if (options.privateRepos?.has(name) && !signedIn) return null;
    return { name, root, branch: LOCAL };
  };
  const hostMirrored = [...mirrors.keys()].some((name) =>
    name.startsWith(`${repoHost(host)}/`),
  );

  if (options.mockAuth) {
    const auth = await mockAuth(host, parts, request, url, signedIn);
    if (auth) return auth;
  }

  // git over HTTP, on any host.
  const gitAt = parts.findIndex(
    (p, i) =>
      (p === "info" && parts[i + 1] === "refs") ||
      p === "git-upload-pack" ||
      p === "git-receive-pack",
  );
  if (gitAt > 0) {
    const repo = lookup(parts.slice(0, gitAt).join("/"));
    // No WWW-Authenticate: the page is same-origin with the mirror, and
    // the browser would show its own sign-in dialog.
    if (repo === null) return new Response("Unauthorized", { status: 401 });
    const pushing =
      parts.includes("git-receive-pack") ||
      url.searchParams.get("service") === "git-receive-pack";
    if (repo && pushing && !(options.mockAuth && signedIn))
      return new Response("Unauthorized", { status: 401 });
    if (repo)
      return gitHttp(
        repo.root,
        `/${parts.slice(gitAt).join("/")}`,
        request,
        pushing,
      );
    return upstream();
  }

  if (dialect === "github") {
    if (
      host === "api.github.com" &&
      parts[0] === "graphql" &&
      request.method === "POST"
    ) {
      return githubGraphql(request, lookup, signedIn, upstream);
    }
    if (host === "api.github.com" && parts[0] === "repos") {
      const repo = lookup(`${parts[1]}/${parts[2]}`);
      if (repo === null) return notFound();
      if (!repo) return upstream();
      if (parts.length === 3)
        return json({
          default_branch: "local",
          permissions: { push: signedIn },
        });
      if (parts[3] === "branches" || parts[3] === "tags") {
        const { heads, tags } = await history(repo);
        const all = (parts[3] === "tags" ? tags : heads).map((h) => ({
          name: h.name,
          commit: { sha: h.commit },
        }));
        if (parts.length === 4) return json(all);
        const one = all.find((h) => h.name === parts[4]);
        return one ? json(one) : notFound();
      }
      const ref =
        url.searchParams.get("sha") ??
        url.searchParams.get("ref") ??
        (parts[3] === "commits" || parts[4] === "trees"
          ? parts.slice(parts[3] === "commits" ? 4 : 5).join("/")
          : LOCAL);
      const here = await at(repo, ref);
      if (!here) return notFound();
      const { tree, commit } = await listing(here);
      if (parts[3] === "commits" && parts.length === 4)
        return json(
          (await history(here)).log.map(({ id, subject, parents }) => ({
            sha: id,
            parents: parents.map((sha) => ({ sha })),
            commit: { message: `${subject}\n\nMore.`, author: AUTHOR },
          })),
        );
      if (parts[3] === "commits")
        return new Response(ref === SHARED ? SHARED : commit);
      if (parts[3] === "contents") {
        const entry = tree.find((t) => t.path === parts.slice(4).join("/"));
        return entry
          ? json({ path: entry.path, sha: entry.sha })
          : notFound();
      }
      if (parts[3] === "git" && parts[4] === "trees") {
        return json({ sha: commit, truncated: false, tree });
      }
      if (parts[3] === "git" && parts[4] === "blobs") {
        for (const branch of branchesOf(repo)) {
          const on = { ...repo, branch };
          const entry = (await listing(on)).tree.find(
            (t) => t.sha === parts[5],
          );
          if (entry) return fileResponse(on, entry.path);
        }
        return notFound();
      }
      return notFound();
    }
    if (host === "raw.githubusercontent.com") {
      const repo = lookup(`${parts[0]}/${parts[1]}`);
      // The raw host takes no token, so private files aren't served.
      if (repo === null) return notFound();
      if (!repo) return upstream();
      return fileResponse(
        (await at(repo, parts[2] ?? "")) ?? repo,
        parts.slice(3).join("/"),
      );
    }
    return upstream();
  }

  if (dialect === "gitlab" && parts[0] === "api" && parts[1] === "v4") {
    if (parts[2] === "version") return new Response("", { status: 401 });
    if (parts[2] !== "projects") return upstream();
    const repo = lookup(parts[3] as string);
    if (repo === null) return notFound();
    if (!repo) return upstream();
    const rest = parts.slice(4);
    if (!rest.length) return json({ default_branch: "local" });
    const posted =
      request.method === "POST" ? await request.clone().json() : null;
    const here = await at(
      repo,
      posted?.branch ??
        url.searchParams.get("ref") ??
        url.searchParams.get("ref_name") ??
        (rest[1] === "commits" ? (rest[2] ?? LOCAL) : LOCAL),
    );
    if (!here) return notFound();
    const { tree, commit } = await listing(here);
    if (
      rest[0] === "repository" &&
      rest[1] === "commits" &&
      request.method === "POST"
    ) {
      if (!signedIn) return new Response("Unauthorized", { status: 401 });
      const body = await request.json();
      if (body.branch !== "local") return notFound();
      const files: Record<string, string> = {};
      for (const action of body.actions ?? []) {
        // As GitLab does: create only what isn't there, update what is.
        const entry = tree.find((t) => t.path === action.file_path);
        if (!!entry !== (action.action === "update"))
          return json(
            {
              message: `A file with this name ${entry ? "already exists" : "doesn't exist"}`,
            },
            { status: 400 },
          );
        // An update names the last commit to touch the file (here, its
        // blob stands in for that), and is refused if another came since.
        if (
          entry &&
          action.last_commit_id !== undefined &&
          action.last_commit_id !== entry.sha
        )
          return json(
            {
              message:
                "You are attempting to update a file that has changed since you started editing it.",
            },
            { status: 400 },
          );
        files[action.file_path] = action.content;
      }
      commitToMirror(repo.name, files);
      return json({ id: (await listing(repo)).commit }, { status: 201 });
    }
    if (rest[0] === "repository" && rest[1] === "commits") {
      if (rest.length > 2) return json({ id: commit });
      return json(
        (await history(here)).log.map(({ id, subject, parents }) => ({
          id,
          parent_ids: parents,
          title: subject,
          author_name: AUTHOR.name,
          authored_date: AUTHOR.date,
        })),
      );
    }
    if (
      rest[0] === "repository" &&
      (rest[1] === "branches" || rest[1] === "tags")
    ) {
      const { heads, tags } = await history(repo);
      const all = (rest[1] === "tags" ? tags : heads).map((h) => ({
        name: h.name,
        commit: { id: h.commit },
        can_push: signedIn,
      }));
      if (rest.length === 2) return json(all);
      const one = all.find((h) => h.name === rest[2]);
      return one ? json(one) : notFound();
    }
    if (
      rest[0] === "repository" &&
      rest[1] === "files" &&
      rest.length === 3
    ) {
      const entry = tree.find((t) => t.path === rest[2]);
      return entry
        ? json({
            file_path: entry.path,
            blob_id: entry.sha,
            last_commit_id: entry.sha,
          })
        : notFound();
    }
    if (rest[0] === "repository" && rest[1] === "tree") {
      const under = url.searchParams.get("path");
      return json(
        tree
          .filter((t) => !under || t.path.startsWith(`${under}/`))
          .map((t) => ({ type: "blob", path: t.path, id: t.sha })),
      );
    }
    if (
      rest[0] === "repository" &&
      rest[1] === "files" &&
      rest[3] === "raw"
    ) {
      return fileResponse(here, rest[2] as string);
    }
    return notFound();
  }

  if (dialect === "forgejo" && parts[0] === "api" && parts[1] === "v1") {
    if (parts[2] === "version") return json({ version: "mirror" });
    if (parts[2] !== "repos") return upstream();
    const repo = lookup(`${parts[3]}/${parts[4]}`);
    if (repo === null) return notFound();
    if (!repo) return upstream();
    const rest = parts.slice(5);
    if (!rest.length)
      return json({
        default_branch: "local",
        permissions: { push: signedIn },
      });
    const here = await at(
      repo,
      url.searchParams.get("sha") ??
        url.searchParams.get("ref") ??
        (rest[1] === "trees" ? (rest[2] ?? LOCAL) : LOCAL),
    );
    if (!here) return notFound();
    const { tree } = await listing(here);
    if (rest[0] === "contents" && request.method === "POST") {
      if (!signedIn) return new Response("Unauthorized", { status: 401 });
      const body = await request.json();
      if (body.branch !== "local") return notFound();
      const files: Record<string, string> = {};
      for (const file of body.files ?? []) {
        // Each file names the blob it replaces, as Forgejo checks.
        const current = tree.find((t) => t.path === file.path);
        if (file.operation === "create" && current)
          return json({ message: "file already exists" }, { status: 422 });
        if (current?.sha !== file.sha)
          return json({ message: "sha does not match" }, { status: 422 });
        files[file.path] = Buffer.from(file.content, "base64").toString();
      }
      commitToMirror(repo.name, files);
      return json(
        { commit: { sha: (await listing(repo)).commit } },
        { status: 201 },
      );
    }
    if (rest[0] === "commits")
      return json(
        (await history(here)).log.map(({ id, subject, parents }) => ({
          sha: id,
          parents: parents.map((sha) => ({ sha })),
          commit: { message: subject, author: AUTHOR },
        })),
      );
    if (rest[0] === "branches" || rest[0] === "tags") {
      const { heads, tags } = await history(repo);
      const all =
        rest[0] === "tags"
          ? tags.map((t) => ({ name: t.name, commit: { sha: t.commit } }))
          : heads.map((h) => ({ name: h.name, commit: { id: h.commit } }));
      if (rest.length === 1) return json(all);
      const one = all.find((h) => h.name === rest[1]);
      return one ? json(one) : notFound();
    }
    if (rest[0] === "contents") {
      const entry = tree.find((t) => t.path === rest.slice(1).join("/"));
      return entry ? json({ path: entry.path, sha: entry.sha }) : notFound();
    }
    if (rest[0] === "git" && rest[1] === "trees") {
      return json({ tree, truncated: false, total_count: tree.length });
    }
    if (rest[0] === "raw") return fileResponse(here, rest.slice(1).join("/"));
    return notFound();
  }

  // A host that only serves git: no API to answer kind probes.
  if (hostMirrored && parts[0] === "api") return notFound();
  return upstream();
}

/** The forges' sign-in, played for tests. */
async function mockAuth(
  host: string,
  parts: string[],
  request: Request,
  url: URL,
  signedIn: boolean,
): Promise<Response | null> {
  const page = parts.join("/");
  if (page === "login/oauth/authorize" || page === "oauth/authorize") {
    const back = new URL(url.searchParams.get("redirect_uri") ?? "/");
    back.searchParams.set("code", "mock-code");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    return Response.redirect(back.href, 302);
  }
  if (
    request.method === "POST" &&
    (page === "login/oauth/access_token" || page === "oauth/token")
  ) {
    const form = new URLSearchParams(await request.text());
    const ok =
      form.get("code") === "mock-code" ||
      form.get("grant_type") === "refresh_token";
    return json(
      ok
        ? {
            access_token: MOCK_TOKEN,
            refresh_token: "mock-refresh",
            expires_in: 7200,
          }
        : { error: "bad_verification_code" },
    );
  }
  const user =
    (host === "api.github.com" && page === "user") ||
    page === "api/v4/user" ||
    page === "api/v1/user";
  if (user) {
    return signedIn
      ? json({ login: "tester", username: "tester" })
      : new Response("Unauthorized", { status: 401 });
  }
  return null;
}

async function fileResponse(repo: Repo, path: string): Promise<Response> {
  const content = await contentOf(repo, path);
  return content ? new Response(new Uint8Array(content)) : notFound();
}

/** GitHub's GraphQL API: createCommitOnBranch, and nothing else. */
async function githubGraphql(
  request: Request,
  lookup: (repoPath: string) => Repo | null | undefined,
  signedIn: boolean,
  upstream: () => Promise<Response>,
): Promise<Response> {
  const body = await request.clone().json();
  const input = body?.variables?.input;
  if (!String(body?.query).includes("createCommitOnBranch") || !input)
    return upstream();
  const repo = lookup(String(input.branch?.repositoryNameWithOwner));
  if (repo === undefined) return upstream();
  if (!signedIn || repo === null)
    return new Response("Unauthorized", { status: 401 });
  const error = (message: string, type?: string) =>
    json({
      data: { createCommitOnBranch: null },
      errors: [{ type, message }],
    });
  const branch = String(input.branch?.branchName);
  if (!branchesOf(repo).includes(branch))
    return error('A ref named "refs/heads/x" does not exist.', "NOT_FOUND");
  const here = { ...repo, branch };
  const { commit } = await listing(here);
  if (input.expectedHeadOid !== commit) {
    return error(
      `Expected branch to point to "${input.expectedHeadOid}" but it did not. Pull and try again.`,
      "STALE_DATA",
    );
  }
  const files: Record<string, string> = {};
  for (const addition of input.fileChanges?.additions ?? [])
    files[addition.path] = Buffer.from(
      addition.contents,
      "base64",
    ).toString();
  commitToMirror(keyOf(here), files);
  const oid = (await listing(here)).commit;
  return json({ data: { createCommitOnBranch: { commit: { oid } } } });
}

/** Serve a repository over git's smart HTTP protocol, with git http-backend. */
async function gitHttp(
  root: string,
  pathInfo: string,
  request: Request,
  pushing = false,
): Promise<Response> {
  const url = new URL(request.url);
  const body =
    request.method === "POST"
      ? new Uint8Array(await request.arrayBuffer())
      : undefined;
  const child = Bun.spawn(["git", "http-backend"], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: pathInfo,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers.get("content-type") ?? "",
      GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
      REMOTE_ADDR: "127.0.0.1",
      // git http-backend takes a push only from a known user.
      ...(pushing ? { REMOTE_USER: "tester" } : {}),
    },
    stdin: body ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = new Uint8Array(
    await new Response(child.stdout).arrayBuffer(),
  );
  await child.exited;
  // CGI output: headers, a blank line, then the body.
  let split = -1;
  for (let i = 0; i + 3 < output.length; i++) {
    if (
      output[i] === 13 &&
      output[i + 1] === 10 &&
      output[i + 2] === 13 &&
      output[i + 3] === 10
    ) {
      split = i;
      break;
    }
  }
  if (split < 0)
    return new Response("git http-backend failed", { status: 500 });
  const headers = new Headers();
  let status = 200;
  for (const line of new TextDecoder()
    .decode(output.slice(0, split))
    .split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
    else headers.set(name, value);
  }
  return new Response(output.slice(split + 4), { status, headers });
}

async function passThrough(url: string, request: Request): Promise<Response> {
  const upstream = await fetch(url, {
    method: request.method,
    headers: {
      Accept: request.headers.get("Accept") ?? "*/*",
      ...(request.headers.get("Authorization")
        ? { Authorization: request.headers.get("Authorization") as string }
        : {}),
    },
    body: request.method === "POST" ? await request.arrayBuffer() : undefined,
  });
  const headers = new Headers();
  for (const name of [
    "content-type",
    "link",
    "x-ratelimit-remaining",
    "x-ratelimit-reset",
  ]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers,
  });
}
