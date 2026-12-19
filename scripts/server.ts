// The development server, also used by the end-to-end tests. Bun bundles
// index.html on request; the language server's files come from .vendor/;
// Vienna's own plugins are built on request under /plugins/;
// with mirrors configured, /__vienna/forge/ stands in for forges (see
// mirror.ts); and /__vienna/proxy/ runs Vienna's proxy (worker/) locally.
// The app learns about both from __vienna/config.json beside the page.
//
// With `site`, it serves a built dist/ instead, under a sub-path as GitHub
// Pages does (https://<owner>.github.io/Vienna/), so the end-to-end tests
// can check the site as deployed.

import { join, normalize } from "node:path";
import index from "../index.html";
import proxy from "../worker/index";
import { type Mirrors, serveMirror } from "./mirror";
import { servePlugin } from "./plugins";
import { copyVendor } from "./vendor";

export interface ServerOptions {
  port: number;
  mirrors: Mirrors;
  /**
   * For tests: count mirror API requests, refuse them like a rate limit, or
   * report file listings as truncated, as GitHub does for huge repositories.
   */
  control?: { apiRequests: number; refuseApi: boolean; truncate?: boolean };
  /** Serve this built site at this base path, rather than bundling. */
  site?: { dir: string; base: string };
  /** Play the forges' sign-in, for tests (see mirror.ts). */
  mockAuth?: boolean;
  /** Mirrored repositories that answer only when signed in. */
  privateRepos?: Set<string>;
}

const MIRROR_BASE = "/__vienna/forge";
const PROXY_BASE = "/__vienna/proxy";

export async function startServer(options: ServerOptions) {
  const site = options.site;
  const base = site?.base ?? "/";
  if (!site) await copyVendor(".vendor");
  return Bun.serve({
    port: options.port,
    // This machine only, unless asked: the mirror serves local checkouts.
    hostname: process.env.HOST ?? "127.0.0.1",
    development: !site,
    routes: { "/": site ? Response.redirect(base) : index },
    async fetch(request) {
      const { pathname, origin } = new URL(request.url);
      const mirrored = options.mirrors.size > 0;
      if (site && pathname.startsWith(base)) {
        const path = normalize(pathname.slice(base.length) || "index.html");
        if (!path.startsWith("..")) {
          const file = Bun.file(join(site.dir, path));
          if (await file.exists()) return new Response(file);
        }
      }
      if (!site && pathname.startsWith("/plugins/")) {
        const plugin = await servePlugin(pathname);
        if (plugin) return plugin;
      }
      if (!site && pathname.startsWith("/vendor/")) {
        const file = Bun.file(`.vendor${pathname}`);
        if (await file.exists()) return new Response(file);
      }
      if (pathname === `${base}__vienna/config.json`) {
        const auth: Record<string, unknown> = { proxy: PROXY_BASE };
        if (options.mockAuth) {
          auth.github = { clientId: "mock-github", app: "vienna-test" };
          auth.gitlab = { clientId: "mock-gitlab" };
          auth.codeberg = { clientId: "mock-codeberg" };
        } else {
          // The real GitHub App calls back only to the deployed site, and
          // the proxy here has no secret: GitHub sign-in isn't offered.
          auth.github = { clientId: "", app: "" };
        }
        return Response.json({
          ...(mirrored ? { mirror: MIRROR_BASE } : {}),
          auth,
        });
      }
      if (pathname.startsWith(`${PROXY_BASE}/`)) {
        // The proxy as deployed, here with this server's origin allowed.
        // A same-origin GET carries no Origin header, so add it.
        const headers = new Headers(request.headers);
        if (!headers.has("Origin")) headers.set("Origin", origin);
        const url = new URL(request.url);
        url.pathname = pathname.slice(PROXY_BASE.length);
        return proxy.fetch(
          new Request(url, {
            method: request.method,
            headers,
            body:
              request.method === "POST" ? await request.arrayBuffer() : null,
          }),
          {
            GITHUB_CLIENT_ID: "mock-github",
            GITHUB_CLIENT_SECRET: "mock-secret",
            ALLOWED_ORIGINS: origin,
            ...(options.mockAuth
              ? { GITHUB_OAUTH: `${origin}${MIRROR_BASE}/github.com` }
              : {}),
          },
        );
      }
      const control = options.control;
      if (control && pathname.startsWith(`${MIRROR_BASE}/api.github.com/`)) {
        control.apiRequests++;
        if (control.refuseApi) {
          return new Response("rate limited", {
            status: 403,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(
                Math.floor(Date.now() / 1000) + 3600,
              ),
            },
          });
        }
      }
      if (pathname.startsWith(`${MIRROR_BASE}/`)) {
        const response = await serveMirror(
          options.mirrors,
          pathname.slice(MIRROR_BASE.length + 1),
          request,
          { mockAuth: options.mockAuth, privateRepos: options.privateRepos },
        );
        if (
          response &&
          control?.truncate &&
          pathname.includes("/git/trees/")
        ) {
          const listing = await response.json();
          return Response.json({ ...listing, truncated: true });
        }
        if (response) return response;
      }
      return new Response("Not found", { status: 404 });
    },
  });
}
