// Where the language server's files are served from, relative to the page.
// The path carries the package's version, so a deploy that updates the
// server never pairs a page with a worker or WebAssembly from another
// version that a browser still has cached.

// By relative path: the package's exports don't include its package.json.
import { version } from "../../node_modules/@aufbau/lsp/package.json";

export const LSP_VENDOR_PATH = `vendor/aufbau-lsp/${version}/`;
