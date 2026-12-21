// Requests to forges: one place for errors worth explaining, the sign-in
// token, and the development mirror.

import { i18n } from "../i18n";

export type ForgeErrorKind =
  | "not-found"
  | "unauthorized"
  | "rate-limit"
  | "network"
  | "other";

export class ForgeError extends Error {
  constructor(
    message: string,
    readonly kind: ForgeErrorKind = "other",
    /** The host that answered, so the page can offer to sign in there. */
    readonly host?: string,
    /** Whether a user name and password for the host would help. */
    readonly credentials = false,
    /** The HTTP status, when the forge answered with an error. */
    readonly status?: number,
  ) {
    super(message);
  }
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

let mirror: string | null = null;

/**
 * Send every forge request to a mirror instead: `https://<host>/<path>`
 * becomes `<base>/<host>/<path>`. The dev server provides one, serving
 * local folders as repositories (scripts/mirror.ts).
 */
export function useMirror(base: string | null): void {
  mirror = base;
}

/** The URL a request for `url` actually goes to. */
export function routed(url: string): string {
  if (!mirror) return url;
  return url.replace(/^https?:\/\//, `${mirror}/`);
}

/** Whether requests go to a mirror (for keeping caches apart). */
export const mirrorBase = () => mirror;

export interface RequestContext {
  /** The forge's name, for messages: "GitHub", "GitLab", "Codeberg". */
  name: string;
  host: string;
  /** A signed-in token, sent as a bearer token. */
  token?: string | null;
  fetch?: Fetch;
}

/** When a limit resets, as a time of day, from a Unix time in seconds. */
function resetTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString(i18n.locale, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** GET a forge URL, turning failures into errors a person can act on. */
export function forgeGet(
  url: string,
  context: RequestContext,
  accept?: string,
): Promise<Response> {
  return forgeRequest(url, context, { accept });
}

/** Send JSON to a forge (a commit, say), with forgeGet's errors. */
export function forgeSend(
  url: string,
  context: RequestContext,
  body: unknown,
  method = "POST",
): Promise<Response> {
  return forgeRequest(url, context, {
    method,
    body: JSON.stringify(body),
    contentType: "application/json",
    accept: "application/json",
  });
}

async function forgeRequest(
  url: string,
  context: RequestContext,
  options: {
    accept?: string;
    method?: string;
    body?: string;
    contentType?: string;
  },
): Promise<Response> {
  const { name, host, token } = context;
  const headers: Record<string, string> = {};
  if (options.accept) headers.Accept = options.accept;
  if (options.contentType) headers["Content-Type"] = options.contentType;
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await (context.fetch ?? fetch)(routed(url), {
      method: options.method ?? "GET",
      headers,
      body: options.body,
      // Forges let browsers cache answers for a minute; a branch's head
      // that stale would refuse a second commit made soon after a first.
      // Checking with the forge each time still saves downloads (304s).
      cache: "no-cache",
    });
  } catch {
    throw new ForgeError(
      i18n.t("Couldn't reach {name}. Check your connection.", { name }),
      "network",
      host,
    );
  }
  if (response.ok) return response;
  const status = response.status;
  if (status === 401) {
    throw new ForgeError(
      token
        ? i18n.t("{name} didn't accept your sign-in. Sign in again.", {
            name,
          })
        : i18n.t("{name} asks you to sign in for that repository.", { name }),
      "unauthorized",
      host,
      false,
      status,
    );
  }
  // Forgejo answers 422 for a ref it doesn't know; to a commit, 422 means
  // something else (see commit.ts).
  const reading = (options.method ?? "GET") === "GET";
  if (status === 404 || (status === 422 && reading)) {
    throw new ForgeError(
      token
        ? i18n.t(
            "{name} couldn't find that repository or ref, or your sign-in can't see it.",
            { name },
          )
        : i18n.t(
            "{name} couldn't find that repository or ref. If it's private, sign in first.",
            { name },
          ),
      "not-found",
      host,
      false,
      status,
    );
  }
  const remaining =
    response.headers.get("x-ratelimit-remaining") ??
    response.headers.get("ratelimit-remaining");
  if (status === 429 || (status === 403 && remaining === "0")) {
    const reset = Number(
      response.headers.get("x-ratelimit-reset") ??
        response.headers.get("ratelimit-reset"),
    );
    // When it resets, if the forge said; else, in an hour, as GitHub's do.
    const time = reset ? resetTime(reset) : null;
    throw new ForgeError(
      token
        ? time
          ? i18n.t(
              "{name}'s limit for your account has been reached. Try again after {time}.",
              { name, time },
            )
          : i18n.t(
              "{name}'s limit for your account has been reached. Try again in an hour.",
              { name },
            )
        : time
          ? i18n.t(
              "{name}'s limit for anonymous requests has been reached. Try again after {time}, or sign in.",
              { name, time },
            )
          : i18n.t(
              "{name}'s limit for anonymous requests has been reached. Try again in an hour, or sign in.",
              { name },
            ),
      "rate-limit",
      host,
      false,
      status,
    );
  }
  throw new ForgeError(
    i18n.t("{name} answered {status} for {url}.", { name, status, url }),
    "other",
    host,
    false,
    status,
  );
}

/** Encode each segment of a path, keeping the slashes. */
export const encodePath = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");
