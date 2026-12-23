// Plugins in the repository itself (vienna.toml's `path`), and where their
// files are. Each has a URL, as any plugin does, but one only Vienna reads:
// `vienna-repo:///<repository>/<path>`. So its scripts and resources are
// named relative to its plugin.json like anyone's, and what this browser
// keeps for it (consent, settings, its cache) is this repository's alone.
// Reading one asks the forge, git server or folder the repository came
// from, signed in as Vienna is, so a private repository's plugins work.

import { encodePath } from "../forge/http";
import { i18n } from "../i18n";

const SCHEME = "vienna-repo:";

/** Fetches a plugin's file: `fetch`, or the repository read. */
export type FetchFile = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

const root = (repo: string) => `${SCHEME}///${encodeURIComponent(repo)}/`;

/** The URL of a file in the repository. */
export const repositoryUrl = (repo: string, path: string) =>
  `${root(repo)}${encodePath(path)}`;

export const inRepository = (url: string) => url.startsWith(SCHEME);

/**
 * `fetch`, but for a URL in the repository `repo`, which `read` reads.
 * Another repository's, or one that has climbed out by `..`, is refused.
 */
export function fetcher(
  repo: string,
  read: (path: string) => Promise<Uint8Array>,
): FetchFile {
  return async (url, init) => {
    if (!inRepository(url)) return fetch(url, init);
    if (!url.startsWith(root(repo)))
      throw new Error(i18n.t("{url} isn't in this repository.", { url }));
    const { pathname } = new URL(url);
    const path = pathname.split("/").slice(2).map(decodeURIComponent);
    const bytes = await read(path.join("/"));
    return new Response(bytes as Uint8Array<ArrayBuffer>);
  };
}
