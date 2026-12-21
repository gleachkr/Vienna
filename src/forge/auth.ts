// Signing in to forges, with OAuth's authorization code flow and PKCE.
//
// Signing in leaves the page for the forge, which sends the browser back
// with a code; the code and the PKCE verifier kept for it (in session
// storage) buy a token. GitLab and Codeberg accept that exchange from the
// page itself. GitHub's goes through the proxy, which adds the secret.
//
// Tokens are kept per host in local storage, refreshed when they expire.

import { i18n } from "../i18n";
import { messageOf } from "../text";
import { config } from "./config";
import { type Fetch, routed } from "./http";
import { GITHUB_API } from "./spec";

export interface SignInTarget {
  host: string;
  /** For messages and buttons: "GitHub", "GitLab", "Codeberg". */
  name: string;
  kind: "github" | "gitlab" | "forgejo";
  clientId: string;
  authorize: string;
  /** Where the code is exchanged; for GitHub, the proxy. */
  token: string;
  scope?: string;
}

/** The forges Vienna can sign in to, as configured. */
export function signInTargets(): SignInTarget[] {
  const targets: SignInTarget[] = [];
  if (config.github.clientId && config.proxy) {
    targets.push({
      host: "github.com",
      name: "GitHub",
      kind: "github",
      clientId: config.github.clientId,
      authorize: "https://github.com/login/oauth/authorize",
      token: `${config.proxy}/github/token`,
    });
  }
  if (config.gitlab.clientId) {
    targets.push({
      host: "gitlab.com",
      name: "GitLab",
      kind: "gitlab",
      clientId: config.gitlab.clientId,
      authorize: "https://gitlab.com/oauth/authorize",
      token: "https://gitlab.com/oauth/token",
      // `api` for commits: GitLab has no narrower scope that lets the API
      // write (`write_repository` covers only git over HTTP).
      scope: "api",
    });
  }
  if (config.codeberg.clientId) {
    targets.push({
      host: "codeberg.org",
      name: "Codeberg",
      kind: "forgejo",
      clientId: config.codeberg.clientId,
      authorize: "https://codeberg.org/login/oauth/authorize",
      token: "https://codeberg.org/login/oauth/access_token",
    });
  }
  return targets;
}

export const signInTarget = (host: string) =>
  signInTargets().find((t) => t.host === host);

/** A forge's display name, whether or not it can be signed in to. */
export function forgeName(host: string): string {
  return (
    {
      "github.com": "GitHub",
      "gitlab.com": "GitLab",
      "codeberg.org": "Codeberg",
    }[host] ?? host
  );
}

export interface Account {
  host: string;
  user: string;
  token: string;
  refresh?: string;
  /** When the token stops working (ms since the epoch), if it does. */
  expires?: number;
  /** A git server's user name and password, rather than an OAuth token. */
  basic?: true;
}

const ACCOUNTS_KEY = "vienna:accounts";
const PENDING_PREFIX = "vienna:signin:";

function readAccounts(): Record<string, Account> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeAccounts(accounts: Record<string, Account>): void {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    memoryAccounts = null;
  } catch {
    // Without storage, the sign-in lasts as long as the page.
    memoryAccounts = accounts;
  }
}

/** Only when storage fails; otherwise read afresh, as other tabs write. */
let memoryAccounts: Record<string, Account> | null = null;
const accounts = () => memoryAccounts ?? readAccounts();

export const account = (host: string): Account | undefined =>
  accounts()[host];

/** Every signed-in account, git servers' included. */
export const allAccounts = (): Account[] => Object.values(accounts());

/**
 * Remember a git server's user name and password (or access token). Sent
 * only to that host, with HTTP basic authentication.
 */
export function saveCredentials(
  host: string,
  user: string,
  password: string,
): void {
  writeAccounts({
    ...accounts(),
    [host]: { host, user, token: password, basic: true },
  });
}

export function signOut(host: string): void {
  const all = { ...accounts() };
  delete all[host];
  writeAccounts(all);
}

// --------------------------------------------------------------- the flow

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const randomText = (bytes = 32) =>
  base64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64url(new Uint8Array(digest));
}

/** The page the forge sends the browser back to: Vienna's own address. */
function callbackUrl(): string {
  return `${location.origin}${location.pathname}`;
}

interface Pending {
  host: string;
  verifier: string;
  returnTo: string;
}

/** Leave for the forge's sign-in page; it comes back to `returnTo`. */
export async function beginSignIn(
  host: string,
  returnTo = location.href,
): Promise<void> {
  const target = signInTarget(host);
  if (!target)
    throw new Error(i18n.t("Signing in to {host} isn't set up.", { host }));
  const verifier = randomText();
  const state = randomText(16);
  const pending: Pending = { host, verifier, returnTo };
  sessionStorage.setItem(PENDING_PREFIX + state, JSON.stringify(pending));
  const params = new URLSearchParams({
    client_id: target.clientId,
    redirect_uri: callbackUrl(),
    response_type: "code",
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: "S256",
  });
  if (target.scope) params.set("scope", target.scope);
  location.assign(routed(`${target.authorize}?${params}`));
}

export interface SignInResult {
  /** Where to go next: the page the sign-in started from. */
  returnTo: string;
  account?: Account;
  error?: string;
}

/**
 * Finish a sign-in if this page is the forge sending the browser back
 * (`?code=…&state=…`, or `?error=…`). Returns null otherwise.
 */
export async function completeSignIn(
  params: URLSearchParams,
  fetchFn: Fetch = fetch,
): Promise<SignInResult | null> {
  const state = params.get("state");
  if (!state || !(params.has("code") || params.has("error"))) return null;
  let pending: Pending | null = null;
  try {
    pending = JSON.parse(
      sessionStorage.getItem(PENDING_PREFIX + state) ?? "null",
    );
    sessionStorage.removeItem(PENDING_PREFIX + state);
  } catch {
    pending = null;
  }
  if (!pending) {
    return {
      returnTo: callbackUrl(),
      error: i18n.t(
        "That sign-in had expired, or didn't start here. Try again.",
      ),
    };
  }
  const target = signInTarget(pending.host);
  const returnTo = pending.returnTo;
  const name = forgeName(pending.host);
  if (!target)
    return {
      returnTo,
      error: i18n.t("Signing in to {host} isn't set up.", { host: name }),
    };
  if (params.has("error")) {
    const denied = params.get("error") === "access_denied";
    return {
      returnTo,
      error: denied
        ? i18n.t("Signing in to {name} was cancelled.", { name })
        : i18n.t("{name} didn't sign you in: {reason}.", {
            name,
            reason: params.get("error_description") ?? params.get("error"),
          }),
    };
  }
  try {
    const tokens = await exchange(
      target,
      {
        grant_type: "authorization_code",
        code: params.get("code") as string,
        redirect_uri: callbackUrl(),
        code_verifier: pending.verifier,
      },
      fetchFn,
    );
    const user = await whoAmI(target, tokens.token, fetchFn);
    const signedIn: Account = { host: target.host, user, ...tokens };
    writeAccounts({ ...accounts(), [target.host]: signedIn });
    return { returnTo, account: signedIn };
  } catch (error) {
    return {
      returnTo,
      error: i18n.t("Couldn't finish signing in to {name}: {reason}", {
        name,
        reason: messageOf(error),
      }),
    };
  }
}

type Tokens = Pick<Account, "token" | "refresh" | "expires">;

/** The forge said no to a code or refresh token (not a network failure). */
class TokenRefused extends Error {}

/** Trade a code or a refresh token for tokens. */
async function exchange(
  target: SignInTarget,
  grant: Record<string, string>,
  fetchFn: Fetch,
): Promise<Tokens> {
  let response: Response;
  if (target.kind === "github") {
    // The proxy takes JSON, and adds the client id and secret itself.
    const path = grant.grant_type === "refresh_token" ? "refresh" : "token";
    response = await fetchFn(target.token.replace(/\/token$/, `/${path}`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(grant),
    });
  } else {
    // A form body keeps this a "simple" request, with no preflight, which
    // Codeberg's token endpoint doesn't answer.
    response = await fetchFn(routed(target.token), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ ...grant, client_id: target.clientId }),
    });
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    const refused =
      Boolean(body.error) || [400, 401].includes(response.status);
    throw new (refused ? TokenRefused : Error)(
      String(
        body.error_description ??
          body.error ??
          i18n.t(
            "status {status}",
            { status: response.status },
            {
              comment:
                "Why signing in failed, when the forge gave only an HTTP status.",
            },
          ),
      ),
    );
  }
  const tokens: Tokens = { token: String(body.access_token) };
  if (body.refresh_token) tokens.refresh = String(body.refresh_token);
  if (body.expires_in)
    tokens.expires = Date.now() + Number(body.expires_in) * 1000;
  return tokens;
}

async function whoAmI(
  target: SignInTarget,
  token: string,
  fetchFn: Fetch,
): Promise<string> {
  const url = {
    github: `${GITHUB_API}/user`,
    gitlab: `https://${target.host}/api/v4/user`,
    forgejo: `https://${target.host}/api/v1/user`,
  }[target.kind];
  const response = await fetchFn(routed(url), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok)
    throw new Error(
      i18n.t(
        "couldn't read your account ({status})",
        {
          status: response.status,
        },
        {
          comment:
            "Ends “Couldn't finish signing in to …: ”. An HTTP status.",
        },
      ),
    );
  const user = await response.json();
  return String(user.login ?? user.username ?? "");
}

/** Refresh a token this long before it expires. */
const MARGIN_MS = 60_000;

/**
 * The token to use for a host, refreshed if it's about to expire, or null
 * when not signed in. A token that can't be refreshed signs the person out.
 */
export function tokenFor(
  host: string,
  fetchFn: Fetch = fetch,
): Promise<string | null> {
  const signedIn = account(host);
  if (!signedIn) return Promise.resolve(null);
  if (!signedIn.expires || Date.now() < signedIn.expires - MARGIN_MS) {
    return Promise.resolve(signedIn.token);
  }
  // Many reads ask at once; refresh tokens are used up by one refresh.
  let pending = refreshing.get(host);
  if (!pending) {
    pending = refresh(host, signedIn, fetchFn).finally(() =>
      refreshing.delete(host),
    );
    refreshing.set(host, pending);
  }
  return pending;
}

const refreshing = new Map<string, Promise<string | null>>();

async function refresh(
  host: string,
  signedIn: Account,
  fetchFn: Fetch,
): Promise<string | null> {
  const target = signInTarget(host);
  if (target && signedIn.refresh) {
    try {
      const tokens = await exchange(
        target,
        { grant_type: "refresh_token", refresh_token: signedIn.refresh },
        fetchFn,
      );
      const renewed: Account = { ...signedIn, ...tokens };
      writeAccounts({ ...accounts(), [host]: renewed });
      return renewed.token;
    } catch (error) {
      // Another tab may have refreshed first, using the refresh token up.
      const now = account(host);
      if (now && now.token !== signedIn.token) return now.token;
      // Offline, or the forge is down: not a reason to sign out.
      if (!(error instanceof TokenRefused)) return signedIn.token;
    }
  }
  // Refused: sign out, so the page offers to sign in again.
  signOut(host);
  return null;
}
