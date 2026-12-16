import { afterEach, expect, test } from "bun:test";
import proxy, { type Env } from "../worker/index";

const env: Env = {
  GITHUB_CLIENT_ID: "id",
  GITHUB_CLIENT_SECRET: "secret",
  ALLOWED_ORIGINS: "https://vienna.example, http://localhost:5173",
};
const ORIGIN = "https://vienna.example";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replace fetch, recording what the Worker sends upstream. */
function upstream(answer: () => Response) {
  const sent: Array<{ url: string; body: string; method: string }> = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : "",
    });
    return answer();
  }) as typeof fetch;
  return sent;
}

const post = (path: string, body: unknown, origin = ORIGIN) =>
  proxy.fetch(
    new Request(`https://proxy.example${path}`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    env,
  );

test("pages from other origins are refused", async () => {
  const response = await post("/github/token", {}, "https://evil.example");
  expect(response.status).toBe(403);
});

test("a code is exchanged with the secret added", async () => {
  const sent = upstream(() =>
    Response.json({
      access_token: "t",
      expires_in: 28800,
      refresh_token: "r",
      extra: 1,
    }),
  );
  const response = await post("/github/token", {
    code: "c",
    code_verifier: "v",
    redirect_uri: `${ORIGIN}/Vienna/`,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  expect(await response.json()).toEqual({
    access_token: "t",
    expires_in: 28800,
    refresh_token: "r",
  });
  expect(sent[0]?.url).toBe("https://github.com/login/oauth/access_token");
  const form = new URLSearchParams(sent[0]?.body);
  expect(form.get("client_secret")).toBe("secret");
  expect(form.get("code_verifier")).toBe("v");
});

test("a code can't be sent back to another site", async () => {
  upstream(() => Response.json({ access_token: "t" }));
  const response = await post("/github/token", {
    code: "c",
    redirect_uri: "https://evil.example/",
  });
  expect(response.status).toBe(400);
});

test("GitHub's errors, which come with status 200, become 400", async () => {
  upstream(() => Response.json({ error: "bad_verification_code" }));
  const response = await post("/github/token", {
    code: "c",
    code_verifier: "v",
    redirect_uri: `${ORIGIN}/`,
  });
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe("bad_verification_code");
});

test("a code without its PKCE verifier, or a bad redirect, is refused", async () => {
  const sent = upstream(() => Response.json({ access_token: "t" }));
  for (const body of [
    { code: "c", redirect_uri: `${ORIGIN}/` },
    { code: "c", code_verifier: "v", redirect_uri: "not a url" },
  ]) {
    expect((await post("/github/token", body)).status).toBe(400);
  }
  expect(sent.length).toBe(0);
});

test("a refresh token is exchanged too", async () => {
  const sent = upstream(() => Response.json({ access_token: "t2" }));
  const response = await post("/github/refresh", { refresh_token: "r" });
  expect(response.status).toBe(200);
  const form = new URLSearchParams(sent[0]?.body);
  expect(form.get("grant_type")).toBe("refresh_token");
});

test("nothing else is served", async () => {
  const response = await proxy.fetch(
    new Request("https://proxy.example/git/example.org/r.git/info/refs", {
      headers: { Origin: ORIGIN },
    }),
    env,
  );
  expect(response.status).toBe(404);
});
