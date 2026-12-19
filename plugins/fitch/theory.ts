// The theory a proof file is checked against, as one text: Aufbau pairs
// `<name>.auf` with `<name>.mm0` beside it, and joins the theory's imports
// into it, depth first, each file once (docs/proof.md in the Aufbau
// repository). The plugin sees the project's .mm0 files, so it can do the
// same, and hand the result to @aufbau/syntax's parseSpec.

const IMPORT = /^\s*import\s+"([^"]+)"\s*;/gm;

/** The .mm0 a proof file pairs with. */
export function theoryUri(aufUri: string): string {
  return aufUri.replace(/\.auf$/, ".mm0");
}

/**
 * The theory at `uri`, its imports joined in; null if it isn't among the
 * files. `root` is the project's root, which `/`-paths are read against.
 */
export function joinedTheory(
  uri: string,
  read: (uri: string) => string | undefined,
  root: string,
): string | null {
  const seen = new Set<string>();
  const parts: string[] = [];
  const visit = (at: string): boolean => {
    if (seen.has(at)) return true;
    seen.add(at);
    const text = read(at);
    if (text === undefined) return false;
    for (const match of text.matchAll(IMPORT)) {
      const path = match[1] ?? "";
      const target = path.startsWith("/")
        ? new URL(path.slice(1), root).href
        : new URL(path, at).href;
      visit(target);
    }
    // Imports are joined in place of the statement; with each file once,
    // that's the imports first, then the file without them.
    parts.push(text.replace(IMPORT, ""));
    return true;
  };
  return visit(uri) ? parts.join("\n") : null;
}
