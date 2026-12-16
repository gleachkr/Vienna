// Development server: `bun run dev`, then open http://localhost:5173.
//
// To work from local checkouts instead of GitHub (no rate limit, and your
// uncommitted changes included), name them in VIENNA_MIRROR:
//
//   VIENNA_MIRROR="gleachkr/Lean0=~/Projects/Lean0" bun run dev
//
// and open #gleachkr/Lean0/spec as usual.

import { parseMirrors } from "./mirror";
import { startServer } from "./server";

const mirrors = parseMirrors(process.env.VIENNA_MIRROR);
const server = await startServer({
  port: Number(process.env.PORT ?? 5173),
  mirrors,
});
console.log(`Vienna dev server at ${server.url}`);
for (const [name, dir] of mirrors) {
  console.log(`  mirroring ${name} from ${dir}`);
}
