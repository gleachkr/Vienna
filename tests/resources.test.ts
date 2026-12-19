import { afterEach, describe, expect, test } from "bun:test";
import { resourcesFor, resourceUrl } from "../src/plugins/resources";

const bytes = new TextEncoder().encode("a pinned file").buffer;
const sha = async (b: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Serve `body` for any URL, counting the requests. */
function serving(body: ArrayBuffer) {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    asked.push(String(url));
    return new Response(body.slice(0));
  }) as typeof fetch;
  return asked;
}

describe("a plugin's pinned resources", () => {
  test("are read against the plugin.json, over https", () => {
    const descriptor = "https://example.org/plugins/typst/plugin.json";
    expect(resourceUrl({ url: "c.wasm", sha256: "" }, descriptor).href).toBe(
      "https://example.org/plugins/typst/c.wasm",
    );
    expect(() =>
      resourceUrl(
        { url: "http://cdn.example/c.wasm", sha256: "" },
        descriptor,
      ),
    ).toThrow("https");
    // A plugin served over http (a local one) may fetch so too.
    expect(
      resourceUrl({ url: "c.wasm", sha256: "" }, "http://localhost:3000/p/")
        .protocol,
    ).toBe("http:");
  });

  test("are fetched, checked, and then kept", async () => {
    const sha256 = await sha(bytes);
    const asked = serving(bytes);
    const spec = { url: "https://cdn.example/a.bin", sha256 };
    const first = await resourcesFor([spec], "https://example.org/p/");
    expect(new TextDecoder().decode(first.get(spec.url))).toBe(
      "a pinned file",
    );
    const again = await resourcesFor([spec], "https://example.org/p/");
    expect(again.get(spec.url)?.byteLength).toBe(bytes.byteLength);
    expect(asked).toEqual(["https://cdn.example/a.bin"]);
    // Each a copy of its own, to hand over without losing the kept one.
    expect(again.get(spec.url)).not.toBe(first.get(spec.url));
  });

  test("say how their download goes, of the sizes plugin.json gives", async () => {
    // A file of its own: one fetched before is kept, and not downloaded.
    const sized = new TextEncoder().encode("a sized file").buffer;
    serving(sized);
    const told: Array<{ loaded: number; total: number | null }> = [];
    const spec = {
      url: "https://cdn.example/sized.bin",
      sha256: await sha(sized),
      size: sized.byteLength,
    };
    await resourcesFor([spec], "https://example.org/p/", (p) => told.push(p));
    expect(told[0]).toEqual({ loaded: 0, total: sized.byteLength });
    expect(told.at(-1)).toEqual({
      loaded: sized.byteLength,
      total: sized.byteLength,
    });
    // Kept now: nothing to download, nothing told.
    const again: unknown[] = [];
    await resourcesFor([spec], "https://example.org/p/", (p) =>
      again.push(p),
    );
    expect(again).toEqual([]);
  });

  test("are refused if they aren't the size pinned", async () => {
    const other = new TextEncoder().encode("another pinned file").buffer;
    serving(other);
    const spec = {
      url: "https://cdn.example/c.bin",
      sha256: await sha(other),
      size: 3,
    };
    await expect(
      resourcesFor([spec], "https://example.org/p/"),
    ).rejects.toThrow("it's over 3 bytes");
  });

  test("too large, are stopped as soon as that shows, or before by its length", async () => {
    // A megabyte at a time, of as many as it's asked for.
    let served = 0;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            served++;
            c.enqueue(new Uint8Array(2 ** 20));
          },
        }),
      )) as unknown as typeof fetch;
    const told: Array<{ loaded: number; total: number | null }> = [];
    const spec = {
      url: "https://cdn.example/huge.bin",
      sha256: "1".repeat(64),
      size: 3 * 2 ** 20 + 1,
    };
    await expect(
      resourcesFor([spec], "https://example.org/p/", (p) => told.push(p)),
    ).rejects.toThrow(`it's over ${spec.size} bytes`);
    expect(served).toBeLessThan(8);
    for (const p of told) expect(p.loaded).toBeLessThanOrEqual(spec.size);
    // Its length says so: refused before any of it is read.
    served = 0;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            served++;
            c.enqueue(new Uint8Array(10));
          },
        }),
        { headers: { "content-length": "5000" } },
      )) as unknown as typeof fetch;
    await expect(
      resourcesFor(
        [
          {
            url: "https://cdn.example/long.bin",
            sha256: "2".repeat(64),
            size: 1000,
          },
        ],
        "https://example.org/p/",
      ),
    ).rejects.toThrow("it's 5000 bytes, not 1000 bytes");
    expect(served).toBeLessThanOrEqual(1);
  });

  test("stop downloading when one fails", async () => {
    const signals: AbortSignal[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal;
      signals.push(signal);
      if (String(url).endsWith("gone.bin"))
        return new Response(null, { status: 404 });
      // Never done, unless stopped (as a browser's fetch is).
      return new Response(
        new ReadableStream({
          start(c) {
            signal.addEventListener("abort", () => c.error(signal.reason));
          },
        }),
      );
    }) as unknown as typeof fetch;
    await expect(
      resourcesFor(
        [
          { url: "https://cdn.example/slow.bin", sha256: "3".repeat(64) },
          { url: "https://cdn.example/gone.bin", sha256: "4".repeat(64) },
        ],
        "https://example.org/p/",
      ),
    ).rejects.toThrow("answered 404");
    expect(signals.length).toBe(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  test("shared by two plugins starting together, are downloaded once", async () => {
    const shared = new TextEncoder().encode("a shared file").buffer;
    const asked = serving(shared);
    const spec = {
      url: "https://cdn.example/shared.bin",
      sha256: await sha(shared),
      size: shared.byteLength,
    };
    const told: Array<{ loaded: number; total: number | null }> = [];
    const [one, two] = await Promise.all([
      resourcesFor([spec], "https://example.org/a/"),
      resourcesFor([spec], "https://example.org/b/", (p) => told.push(p)),
    ]);
    expect(asked).toEqual(["https://cdn.example/shared.bin"]);
    expect(one.get(spec.url)?.byteLength).toBe(shared.byteLength);
    expect(two.get(spec.url)?.byteLength).toBe(shared.byteLength);
    // The second is told of the download it joined.
    expect(told.at(-1)).toEqual({
      loaded: shared.byteLength,
      total: shared.byteLength,
    });
  });

  test("are refused if they aren't the file pinned", async () => {
    serving(new TextEncoder().encode("something else").buffer);
    const spec = { url: "https://cdn.example/b.bin", sha256: "0".repeat(64) };
    await expect(
      resourcesFor([spec], "https://example.org/p/"),
    ).rejects.toThrow("isn't the file the plugin pins");
  });
});
