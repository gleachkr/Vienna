// Where the page is, in the address's fragment: a repository (or folder)
// as it's typed into the welcome page, then `/-/` and a file, relative to
// the opened folder:
//
//   #gleachkr/Lean0/spec/-/lean.mm0
//   #gitlab.com/group/project/-/main.auf
//   #folder:3f9a…/-/t.auf
//
// A fragment never leaves the browser, so a private repository's name and
// paths stay out of the site's logs. `/-/` is GitLab's marker for "the
// repository ends here"; a GitLab repository opened at a folder already has
// one (`gitlab.com/g/p/-/folder`), so the file is what follows the last
// `/-/`, and only if it's a proof file. A folder called `-` in the file's
// path is written `%2D`, so it can't be taken for the marker.
//
// Addresses from before (`?repo=…&file=…`, the file a full path) still
// open; the page rewrites them.

export interface Route {
  /** The repository or folder, as `parseRepoSpec` or `folder:` reads it. */
  repo: string;
  /** A file, relative to the opened folder. */
  file?: string;
}

/** Encode for the fragment, keeping the characters a path reads with. */
function encode(text: string): string {
  return encodeURIComponent(text).replace(/%(2F|3A|40)/gi, (hex) =>
    decodeURIComponent(hex),
  );
}

export function hashFor(repo: string, file?: string): string {
  const path = file
    ?.split("/")
    .map((part) => (part === "-" ? "%2D" : encode(part)))
    .join("/");
  return `#${encode(repo)}${path ? `/-/${path}` : ""}`;
}

/** Decode each escape that decodes; a stray `%` stays as it is. */
function decode(text: string): string {
  return text.replace(/(%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

export function routeOf(hash: string): Route | null {
  // Split before decoding, so an escaped `-` folder stays in the file.
  const text = hash.replace(/^#/, "");
  if (!text) return null;
  const at = text.lastIndexOf("/-/");
  if (at > 0) {
    const file = decode(text.slice(at + 3));
    // A file: a theory or proof, or one of a type a plugin declares.
    if (/\.[a-z0-9]+$/i.test(file))
      return { repo: decode(text.slice(0, at)), file };
  }
  return { repo: decode(text) };
}

/** A file's path in the repository, from its path in the opened folder. */
export const fullPath = (folder: string | undefined, file: string) =>
  folder ? `${folder}/${file}` : file;

/**
 * Go to a place: the welcome page for "", else a repository. Changing the
 * fragment reloads the page (see main.ts), so each repository opens fresh.
 */
export function go(hash: string): void {
  if (!hash || location.search) {
    location.assign(`${location.pathname}${hash}`);
  } else if (location.hash === hash) {
    location.reload();
  } else {
    location.hash = hash;
  }
}
