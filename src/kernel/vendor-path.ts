// Where the kernel check's worker, compiler and verifier are served from,
// relative to the page (see scripts/vendor.ts). The path carries the
// compiler's version, which the verifier's matches (package.json pins them
// together), so a deploy never pairs a page with a cached older kernel.

// By relative path: the package's exports don't include its package.json.
import { version } from "../../node_modules/@aufbau/compiler/package.json";

export const KERNEL_VENDOR_PATH = `vendor/aufbau-kernel/${version}/`;
