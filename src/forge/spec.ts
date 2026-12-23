// What a person names when they open a repository, on any forge: a host,
// the repository's path there, and optionally a ref and a folder within it.
//
// GitHub is the default host, so `owner/name` still means GitHub. Other
// hosts are written first: `gitlab.com/group/project`, `codeberg.org/o/r`,
// or a plain git URL such as `https://git.example.org/proofs.git`.

/** How Vienna talks to a host: its API, or git's own HTTP protocol. */
export type ForgeKind = "github" | "gitlab" | "forgejo" | "git";

export interface RepoSpec {
  /** Lowercase host name, with a port if it has one. */
  host: string;
  /** Everything before the repository's name: a user, or nested groups. */
  owner: string;
  repo: string;
  /** Branch, tag or commit. Undefined means the default branch. */
  ref?: string;
  /** Subdirectory to open, without leading or trailing slashes. */
  path?: string;
}

export const GITHUB = "github.com";

/** Hosts whose kind is known without asking them. */
const KNOWN: Record<string, ForgeKind> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "framagit.org": "gitlab",
  "salsa.debian.org": "gitlab",
  "codeberg.org": "forgejo",
  "gitea.com": "forgejo",
  "git.sr.ht": "git",
};

const DETECTED_KEY = "vienna:forges";

function detected(): Record<string, ForgeKind> {
  try {
    const parsed = JSON.parse(localStorage.getItem(DETECTED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** The kind of a host, if it's known or has been asked before. */
export function kindOf(host: string): ForgeKind | undefined {
  return KNOWN[host] ?? detected()[host];
}

/** Remember what asking a host found (see detectKind). */
export function rememberKind(host: string, kind: ForgeKind): void {
  try {
    localStorage.setItem(
      DETECTED_KEY,
      JSON.stringify({ ...detected(), [host]: kind }),
    );
  } catch {
    // Asking again next time is fine.
  }
}

/** Kinds whose repositories are always `owner/name`, never nested. */
const flat = (kind: ForgeKind | undefined) =>
  kind === "github" || kind === "forgejo";

// Not `.` or `..`, which would steer an API URL elsewhere on the host.
const SEGMENT = /^(?!\.\.?$)[A-Za-z0-9_.~+-]+$/;
const HOST = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+)(:\d+)?$/;
const looksLikeHost = (text: string) =>
  HOST.test(text.toLowerCase()) &&
  (text.includes(".") || text.includes(":") || text === "localhost");

/**
 * Parse what a person might paste: `owner/repo`, `owner/repo@ref/sub/dir`,
 * a forge's URL (tree links included), or a git URL. On hosts with nested
 * groups, the repository's path ends at the segment holding `@ref`, at one
 * ending `.git`, or before `/-/`; otherwise it's the whole path.
 */
export function parseRepoSpec(input: string): RepoSpec | null {
  let text = input.trim().replace(/^git\+/, "");
  if (!text) return null;
  text = text
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const parts = text.split("/").filter((part) => part.length > 0);
  let host = GITHUB;
  if (parts.length && looksLikeHost(parts[0] as string)) {
    host = (parts.shift() as string).toLowerCase();
  }
  const kind = kindOf(host);

  let repoParts: string[];
  let rest: string[];
  let ref: string | undefined;
  if (flat(kind)) {
    repoParts = parts.slice(0, 2);
    rest = parts.slice(2);
  } else {
    const end = parts.findIndex(
      (part, i) =>
        part === "-" ||
        part.includes("@") ||
        (part.endsWith(".git") && i > 0),
    );
    if (end < 0) {
      repoParts = parts;
      rest = [];
    } else {
      const cut = parts[end] === "-" ? end : end + 1;
      repoParts = parts.slice(0, cut);
      rest = parts.slice(cut);
    }
    // GitLab's `/-/` marker; after `@ref`, a `-` is part of the branch's
    // name (`@feature/-/x`), as Vienna writes no marker there.
    if (rest[0] === "-" && !repoParts.at(-1)?.includes("@")) {
      rest = rest.slice(1);
      if (rest[0] !== "tree" && rest[0] !== "blob") rest.unshift("");
    }
  }
  if (repoParts.length < 2) return null;

  let repo = repoParts[repoParts.length - 1] as string;
  const at = repo.indexOf("@");
  if (at >= 0) {
    ref = repo.slice(at + 1) || undefined;
    repo = repo.slice(0, at);
  }
  // A forge's API names a repository without `.git`; git servers may not.
  if (kind && kind !== "git") repo = repo.replace(/\.git$/, "");
  const owner = repoParts.slice(0, -1);

  // Links to a folder: GitHub's and GitLab's `tree/<ref>/…`, Forgejo's
  // `src/branch/<ref>/…`. A leading "" marks a path given after `/-/`.
  if (rest[0] === "tree" || rest[0] === "blob") {
    if (rest.length < 2) return null;
    ref = rest[1];
    rest = rest.slice(2);
  } else if (
    kind === "forgejo" &&
    rest[0] === "src" &&
    ["branch", "tag", "commit"].includes(rest[1] ?? "")
  ) {
    if (rest.length < 3) return null;
    ref = rest[2];
    rest = rest.slice(3);
  } else if (rest[0] === "") {
    rest = rest.slice(1);
  }

  if (![...owner, repo].every((part) => SEGMENT.test(part))) return null;
  const spec: RepoSpec = { host, owner: owner.join("/"), repo };
  if (ref) spec.ref = ref;
  if (rest.length) spec.path = rest.join("/");
  return spec;
}

/** The canonical short form, the inverse of `parseRepoSpec`. */
export function formatRepoSpec(spec: RepoSpec): string {
  let text = `${spec.owner}/${spec.repo}`;
  if (spec.host !== GITHUB) text = `${spec.host}/${text}`;
  if (spec.ref) text += `@${spec.ref}`;
  if (spec.path) {
    const marked = spec.ref || flat(kindOf(spec.host));
    text += marked ? `/${spec.path}` : `/-/${spec.path}`;
  }
  return text;
}

/** The repository without ref or folder, as shown in the header. */
export function repoName(spec: RepoSpec): string {
  const name = `${spec.owner}/${spec.repo}`;
  return spec.host === GITHUB ? name : `${spec.host}/${name}`;
}

/**
 * Where a host is: https, except on this machine, where a development
 * server is plain http (and browsers allow that from an https page).
 */
export function originOf(host: string): string {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? "http" : "https"}://${host}`;
}

// Each forge's API for a repository.
export const GITHUB_API = "https://api.github.com";
export const githubApi = (spec: RepoSpec) =>
  `${GITHUB_API}/repos/${spec.owner}/${spec.repo}`;
export const gitlabApi = (spec: RepoSpec) =>
  `${originOf(spec.host)}/api/v4/projects/${encodeURIComponent(`${spec.owner}/${spec.repo}`)}`;
export const forgejoApi = (spec: RepoSpec) =>
  `${originOf(spec.host)}/api/v1/repos/${spec.owner}/${spec.repo}`;

/** Files Vienna loads: theories and proof scripts. */
export function isProofFile(path: string): boolean {
  return path.endsWith(".mm0") || path.endsWith(".auf");
}

/** The project manifest, at the opened folder's root: its plugins. */
export const MANIFEST = "vienna.toml";

/**
 * Files a listing keeps: all but those under a dot (.git, .github, .env).
 * Proof files are loaded; others wait to see whether a plugin declares
 * their type (plugin.json `languages`).
 */
export function isListed(path: string): boolean {
  return !path.split("/").some((part) => part.startsWith("."));
}

/**
 * Whether a file is under the opened folder's `.vienna/`, where a project
 * keeps plugins of its own (vienna.toml's `path`): listed apart, though
 * under a dot, for Vienna to read them.
 */
export function isPluginFile(path: string, prefix = ""): boolean {
  const own = `${prefix}.vienna/`;
  return path.startsWith(own) && isListed(path.slice(own.length));
}

/**
 * Split a listing into its proof files, the manifest at `prefix` (the
 * opened folder, with its slash), if there is one, the other files
 * under the folder, which a plugin may declare a type for, and its own
 * plugins' files.
 */
export function withManifest<T extends { path: string }>(
  entries: Iterable<T>,
  prefix = "",
): { files: T[]; manifest?: T; others: T[]; plugins: T[] } {
  let manifest: T | undefined;
  const files: T[] = [];
  const others: T[] = [];
  const plugins: T[] = [];
  for (const entry of entries) {
    if (entry.path === `${prefix}${MANIFEST}`) manifest = entry;
    else if (isPluginFile(entry.path, prefix)) plugins.push(entry);
    else if (!entry.path.startsWith(prefix) || !isListed(entry.path))
      continue;
    else if (isProofFile(entry.path)) files.push(entry);
    else others.push(entry);
  }
  return { files, others, plugins, ...(manifest ? { manifest } : {}) };
}
