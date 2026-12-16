// Vienna's proxy: a Cloudflare Worker for the one thing GitHub sign-in
// needs that a static page can't do. GitHub's token endpoint wants the
// app's secret and allows no cross-origin requests, so the page sends the
// code here:
//
//   POST /github/token    { code, code_verifier, redirect_uri }
//   POST /github/refresh  { refresh_token }
//
// and gets GitHub's answer back (the token, its expiry, a refresh token).
// The Worker keeps nothing. Only pages from ALLOWED_ORIGINS may use it.
// See wrangler.toml for deploying it.

export interface Env {
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  /** Comma-separated origins, e.g. `https://you.github.io,http://localhost:5173`. */
  ALLOWED_ORIGINS: string;
  /** For tests: where GitHub's OAuth endpoints are, instead of github.com. */
  GITHUB_OAUTH?: string;
}

function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = env.ALLOWED_ORIGINS.split(",").map((o) => o.trim());
  return allowed.includes(origin) ? origin : null;
}

function cors(origin: string, headers = new Headers()): Headers {
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Vary", "Origin");
  return headers;
}

const json = (origin: string, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: cors(origin, new Headers({ "Content-Type": "application/json" })),
  });

/** Exchange a code or a refresh token with GitHub, adding the secret. */
async function github(
  request: Request,
  env: Env,
  origin: string,
  grant: "token" | "refresh",
): Promise<Response> {
  let input: Record<string, unknown>;
  try {
    input = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(origin, { error: "invalid_request" }, 400);
  }
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    client_secret: env.GITHUB_CLIENT_SECRET,
  });
  if (grant === "token") {
    const { code, code_verifier, redirect_uri } = input;
    // Vienna always signs in with PKCE: a code without its verifier came
    // from somewhere else.
    if (
      typeof code !== "string" ||
      typeof redirect_uri !== "string" ||
      typeof code_verifier !== "string"
    ) {
      return json(origin, { error: "invalid_request" }, 400);
    }
    // The page must come back to itself, not hand a code elsewhere.
    if (!URL.canParse(redirect_uri) || new URL(redirect_uri).origin !== origin) {
      return json(origin, { error: "invalid_redirect_uri" }, 400);
    }
    params.set("code", code);
    params.set("redirect_uri", redirect_uri);
    params.set("code_verifier", code_verifier);
  } else {
    if (typeof input.refresh_token !== "string") {
      return json(origin, { error: "invalid_request" }, 400);
    }
    params.set("grant_type", "refresh_token");
    params.set("refresh_token", input.refresh_token);
  }
  const upstream = await fetch(
    `${env.GITHUB_OAUTH ?? "https://github.com"}/login/oauth/access_token`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    },
  );
  const body = (await upstream.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const keep = [
    "access_token",
    "expires_in",
    "refresh_token",
    "refresh_token_expires_in",
    "token_type",
    "scope",
    "error",
    "error_description",
  ];
  const answer = Object.fromEntries(
    Object.entries(body).filter(([key]) => keep.includes(key)),
  );
  // GitHub reports a bad code with status 200 and an `error` field.
  const status = !upstream.ok ? upstream.status : body.error ? 400 : 200;
  return json(origin, answer, status);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = allowedOrigin(request, env);
    if (!origin) return new Response("Forbidden", { status: 403 });
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      const headers = cors(origin);
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set(
        "Access-Control-Allow-Headers",
        request.headers.get("Access-Control-Request-Headers") ?? "content-type",
      );
      headers.set("Access-Control-Max-Age", "86400");
      return new Response(null, { status: 204, headers });
    }
    if (request.method === "POST" && url.pathname === "/github/token") {
      return github(request, env, origin, "token");
    }
    if (request.method === "POST" && url.pathname === "/github/refresh") {
      return github(request, env, origin, "refresh");
    }
    return new Response("Not found", { status: 404, headers: cors(origin) });
  },
};
