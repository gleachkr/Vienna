// Headless Firefox over WebDriver BiDi, the W3C protocol Firefox speaks
// natively. Each page gets its own user context (separate storage). Keys
// and the mouse go through input.performActions, so CodeMirror sees real
// keystrokes, one per character.

import { join } from "node:path";
import {
  type Browser,
  findBinary,
  type Modifier,
  Page,
  readStderr,
} from "./page";
import { makeTemp, shutDown } from "./profiles";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Listener = (params: Record<string, unknown>) => void;

class Connection {
  private id = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "event") {
        for (const listener of this.listeners.get(msg.method) ?? [])
          listener(msg.params);
        return;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.type === "error")
        waiter.reject(new Error(`${msg.error}: ${msg.message}`));
      else waiter.resolve(msg.result);
    });
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      }),
    );
  }

  on(method: string, listener: Listener): void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
  }
}

export function firefoxBinary(): string | null {
  return findBinary(process.env.FIREFOX, ["firefox", "firefox-esr"]);
}

export class Firefox implements Browser {
  readonly name = "firefox";
  private pages = new Map<string, FirefoxPage>();

  private constructor(
    private process: ReturnType<typeof Bun.spawn>,
    private profile: string,
    private connection: Connection,
  ) {
    connection.on("log.entryAdded", (entry) => {
      if (entry.type !== "javascript" || entry.level !== "error") return;
      const context = (entry.source as { context?: string } | undefined)
        ?.context;
      const page = context ? this.pages.get(context) : undefined;
      const text = String(entry.text ?? "error");
      // A font still downloading as the page is left (NS_BINDING_ABORTED).
      if (/^downloadable font: .*status=2152398850\b/s.test(text)) return;
      page?.errors.push(text);
    });
  }

  static async launch(binary: string): Promise<Firefox> {
    const profile = await makeTemp("firefox");
    // A clean browser: extensions installed with Firefox itself (a
    // system-wide Tridactyl, say) would otherwise load into the test profile
    // and take keys such as Ctrl-, for themselves. Scope 1 is the profile's
    // own extensions; this one has none.
    await Bun.write(
      join(profile, "user.js"),
      [
        'user_pref("extensions.enabledScopes", 1);',
        'user_pref("extensions.autoDisableScopes", 0);',
        'user_pref("browser.startup.page", 0);',
        'user_pref("browser.shell.checkDefaultBrowser", false);',
        'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
      ].join("\n"),
    );
    const child = Bun.spawn(
      [
        binary,
        "--headless",
        "--no-remote",
        "--profile",
        profile,
        "--remote-debugging-port",
        "0",
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    const url = await readStderr(
      child,
      /WebDriver BiDi listening on (ws:\/\/\S+)/,
      "Firefox",
    );
    const ws = new WebSocket(`${url.replace(/\/$/, "")}/session`);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    const connection = new Connection(ws);
    await connection.send("session.new", {
      // hosts.ts has a certificate of its own.
      capabilities: { alwaysMatch: { acceptInsecureCerts: true } },
    });
    await connection.send("session.subscribe", {
      events: ["log.entryAdded"],
    });
    return new Firefox(child, profile, connection);
  }

  async newPage(): Promise<FirefoxPage> {
    const { userContext } = await this.connection.send<{
      userContext: string;
    }>("browser.createUserContext");
    const { context } = await this.connection.send<{ context: string }>(
      "browsingContext.create",
      { type: "tab", userContext },
    );
    const page = new FirefoxPage(this.connection, context, userContext, () =>
      this.pages.delete(context),
    );
    this.pages.set(context, page);
    await page.viewport(1200, 800);
    return page;
  }

  async close(): Promise<void> {
    // Closing can drop the connection before it answers.
    await shutDown(this.process, this.profile, () =>
      this.connection.send("browser.close"),
    );
  }
}

/** WebDriver's codes for keys that aren't characters. */
const KEYS: Record<string, string> = {
  Enter: "",
  Escape: "",
  F2: "",
  F8: "",
  F12: "",
  ArrowDown: "",
  ArrowUp: "",
  ArrowLeft: "",
  End: "",
  ArrowRight: "\uE014",
  Home: "\uE011",
  Backspace: "",
  Tab: "\uE004",
  PageDown: "",
};
const MODIFIER_KEYS: Record<Modifier, string> = {
  alt: "",
  ctrl: "",
  meta: "",
  shift: "",
};

type RemoteValue = { type: string; value?: unknown };

class FirefoxPage extends Page {
  constructor(
    private connection: Connection,
    private context: string,
    private userContext: string,
    private forget: () => void,
  ) {
    super();
  }

  async viewport(
    width: number,
    height: number,
    _mobile = false,
  ): Promise<void> {
    // BiDi has no touch emulation; narrow widths still exercise the layout.
    await this.connection.send("browsingContext.setViewport", {
      context: this.context,
      viewport: { width, height },
      devicePixelRatio: 1,
    });
  }

  async goto(url: string): Promise<void> {
    await this.connection.send("browsingContext.navigate", {
      context: this.context,
      url,
      wait: "complete",
    });
  }

  async reload(): Promise<void> {
    await this.connection.send("browsingContext.reload", {
      context: this.context,
      wait: "complete",
    });
  }

  protected async evaluate<T>(expression: string): Promise<T> {
    // Results cross as JSON text, which keeps BiDi's typed values out of it.
    const result = await this.connection.send<{
      type: string;
      result?: RemoteValue;
      exceptionDetails?: { text?: string };
    }>("script.evaluate", {
      expression: `(async () => JSON.stringify(await (${expression})) ?? "null")()`,
      target: { context: this.context },
      awaitPromise: true,
      resultOwnership: "none",
    });
    if (result.type === "exception") {
      throw new Error(result.exceptionDetails?.text ?? "evaluation failed");
    }
    return JSON.parse(String(result.result?.value ?? "null")) as T;
  }

  protected async evaluateInFrames<T>(expression: string): Promise<T[]> {
    // The page's frames, and those of windows it opened.
    const { contexts } = await this.connection.send<{
      contexts: Array<{
        context: string;
        originalOpener?: string | null;
        children?: Array<{ context: string }>;
      }>;
    }>("browsingContext.getTree", { maxDepth: 1 });
    const out: T[] = [];
    const windows = contexts.filter(
      (c) => c.context === this.context || c.originalOpener === this.context,
    );
    for (const child of windows.flatMap((c) => c.children ?? [])) {
      const result = await this.connection.send<{
        type: string;
        result?: RemoteValue;
        exceptionDetails?: { text?: string };
      }>("script.evaluate", {
        expression: `(async () => JSON.stringify(await (${expression})) ?? "null")()`,
        target: { context: child.context, sandbox: "e2e" },
        awaitPromise: true,
        resultOwnership: "none",
      });
      if (result.type === "exception")
        throw new Error(result.exceptionDetails?.text ?? "evaluation failed");
      out.push(JSON.parse(String(result.result?.value ?? "null")) as T);
    }
    return out;
  }

  private keys(actions: Array<{ type: string; value: string }>) {
    return this.connection.send("input.performActions", {
      context: this.context,
      actions: [{ type: "key", id: "keyboard", actions }],
    });
  }

  async type(text: string): Promise<void> {
    const actions = [];
    for (const char of text) {
      const value = char === "\n" ? (KEYS.Enter as string) : char;
      actions.push({ type: "keyDown", value }, { type: "keyUp", value });
    }
    await this.keys(actions);
  }

  async press(key: string, ...modifiers: Modifier[]): Promise<void> {
    const value = KEYS[key] ?? key;
    const held = modifiers.map((m) => MODIFIER_KEYS[m]);
    await this.keys([
      ...held.map((v) => ({ type: "keyDown", value: v })),
      { type: "keyDown", value },
      { type: "keyUp", value },
      ...held.reverse().map((v) => ({ type: "keyUp", value: v })),
    ]);
  }

  protected async mouse(
    action: "move" | "click" | "down" | "up",
    x: number,
    y: number,
  ): Promise<void> {
    const move = {
      type: "pointerMove",
      x: Math.round(x),
      y: Math.round(y),
      origin: "viewport",
    };
    const actions = {
      move: [move],
      down: [move, { type: "pointerDown", button: 0 }],
      up: [move, { type: "pointerUp", button: 0 }],
      click: [
        move,
        { type: "pointerDown", button: 0 },
        { type: "pointerUp", button: 0 },
      ],
    }[action];
    await this.connection.send("input.performActions", {
      context: this.context,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions,
        },
      ],
    });
  }

  async activate(): Promise<void> {
    await this.connection.send("browsingContext.activate", {
      context: this.context,
    });
  }

  async screenshot(path: string): Promise<void> {
    const { data } = await this.connection.send<{ data: string }>(
      "browsingContext.captureScreenshot",
      { context: this.context },
    );
    await Bun.write(path, Buffer.from(data, "base64"));
  }

  async close(): Promise<void> {
    this.forget();
    await this.connection.send("browsingContext.close", {
      context: this.context,
    });
    await this.connection.send("browser.removeUserContext", {
      userContext: this.userContext,
    });
  }
}
