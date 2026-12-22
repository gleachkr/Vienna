// Two hosts for a plugin to try to reach, over HTTPS (as plugin.json's
// `network` is), on this machine: each notes the paths asked of it, so a
// scenario can tell what got out from what a plugin says of it. They
// answer whatever is asked: a page, a script, a stream, a WebSocket.

import { join } from "node:path";

export interface Host {
  /** As plugin.json names it: `127.0.0.1:4321`. */
  name: string;
  url: string;
  /** The paths asked of it, since last emptied. */
  asked: Set<string>;
  stop(): void;
}

/** A certificate for this machine, made afresh in `dir`; the browsers
 * are told to take it (chromium.ts, firefox.ts). */
function certificate(dir: string): { cert: string; key: string } {
  const cert = join(dir, "host.crt");
  const key = join(dir, "host.key");
  const made = Bun.spawnSync([
    "openssl",
    ..."req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(
      " ",
    ),
    ..."-nodes -days 2 -subj /CN=vienna-e2e".split(" "),
    ..."-addext subjectAltName=IP:127.0.0.1".split(" "),
    ...["-keyout", key, "-out", cert],
  ]);
  if (made.exitCode !== 0)
    throw new Error(`openssl made no certificate: ${made.stderr}`);
  return { cert, key };
}

/** `count` hosts, their certificate kept in `dir`. */
export function startHosts(dir: string, count: number): Host[] {
  const { cert, key } = certificate(dir);
  return Array.from({ length: count }, () => {
    const asked = new Set<string>();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: { cert: Bun.file(cert), key: Bun.file(key) },
      fetch(request, server) {
        const url = new URL(request.url);
        asked.add(url.pathname);
        if (server.upgrade(request)) return;
        const headers = { "access-control-allow-origin": "*" };
        const to = url.searchParams.get("to");
        if (to)
          return new Response(null, {
            status: 302,
            headers: { ...headers, location: to },
          });
        const type = url.pathname.endsWith("/events")
          ? "text/event-stream"
          : /\/(import|module|script|worker)$/.test(url.pathname)
            ? "text/javascript"
            : "text/html";
        return new Response("\n\n", {
          headers: { ...headers, "content-type": type },
        });
      },
      websocket: { message() {} },
    });
    const name = `127.0.0.1:${server.port}`;
    return {
      name,
      url: `https://${name}`,
      asked,
      stop: () => void server.stop(true),
    };
  });
}
