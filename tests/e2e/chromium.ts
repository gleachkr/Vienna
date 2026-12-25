// Headless Chromium over the DevTools protocol. Typing uses
// Input.insertText and keys Input.dispatchKeyEvent, both trusted events, so
// CodeMirror sees real input.

import {
  type Browser,
  findBinary,
  type Modifier,
  Page,
  readStderr,
} from "./page";
import { makeTemp, shutDown } from "./profiles";

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  sessionId?: string;
};
type Listener = (params: Record<string, unknown>, sessionId?: string) => void;

class Connection {
  private id = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
      } else if (msg.method) {
        // A frame gone (its page left, say) answers nothing it was asked.
        if (msg.method === "Target.detachedFromTarget")
          for (const [id, waiter] of this.pending)
            if (waiter.sessionId === msg.params.sessionId) {
              this.pending.delete(id);
              waiter.reject(new Error("The frame asked is gone."));
            }
        for (const listener of this.listeners.get(msg.method) ?? []) {
          listener(msg.params, msg.sessionId);
        }
      }
    });
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) =>
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        sessionId,
      }),
    );
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }
}

/** How long a frame has to answer, in milliseconds. */
const FRAME_ANSWERS = 10_000;

async function within<T>(answer: Promise<T>, limit: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("The frame asked didn't answer.")),
      limit,
    );
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function chromiumBinary(): string | null {
  return findBinary(process.env.CHROME, [
    "chromium",
    "chromium-browser",
    "google-chrome-stable",
    "google-chrome",
  ]);
}

export class Chromium implements Browser {
  readonly name = "chromium";

  private constructor(
    private process: ReturnType<typeof Bun.spawn>,
    private profile: string,
    private connection: Connection,
  ) {}

  static async launch(binary: string): Promise<Chromium> {
    const profile = await makeTemp("chromium");
    const child = Bun.spawn(
      [
        binary,
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        // hosts.ts has a certificate of its own.
        "--ignore-certificate-errors",
        "--window-size=1200,800",
        // GitHub's runner has a bare Chromium build without its sandbox
        // helper, and Ubuntu doesn't let it sandbox itself otherwise.
        ...(process.env.CI ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    const url = await readStderr(
      child,
      /DevTools listening on (ws:\/\/\S+)/,
      "Chromium",
    );
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new Chromium(child, profile, new Connection(ws));
  }

  async newPage(): Promise<ChromiumPage> {
    const { browserContextId } = await this.connection.send<{
      browserContextId: string;
    }>("Target.createBrowserContext");
    const { targetId } = await this.connection.send<{ targetId: string }>(
      "Target.createTarget",
      { url: "about:blank", browserContextId },
    );
    const { sessionId } = await this.connection.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true },
    );
    const page = new ChromiumPage(
      this.connection,
      sessionId,
      browserContextId,
    );
    await page.init();
    return page;
  }

  async close(): Promise<void> {
    await shutDown(this.process, this.profile, () =>
      this.connection.send("Browser.close"),
    );
  }
}

interface FrameTree {
  frame: { id: string };
}

const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

const NAMED: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  F2: { code: "F2", keyCode: 113 },
  F8: { code: "F8", keyCode: 119 },
  F12: { code: "F12", keyCode: 123 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  End: { code: "End", keyCode: 35 },
  Home: { code: "Home", keyCode: 36 },
  Backspace: { code: "Backspace", keyCode: 8 },
  PageDown: { code: "PageDown", keyCode: 34 },
  ",": { code: "Comma", keyCode: 188 },
  ".": { code: "Period", keyCode: 190 },
};

class ChromiumPage extends Page {
  constructor(
    private connection: Connection,
    private sessionId: string,
    private contextId: string,
  ) {
    super();
  }

  private send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ) {
    return this.connection.send<T>(method, params, this.sessionId);
  }

  async init(): Promise<void> {
    this.connection.on("Runtime.exceptionThrown", (params, sessionId) => {
      if (sessionId !== this.sessionId) return;
      const details = params.exceptionDetails as {
        exception?: { description?: string };
        text?: string;
      };
      this.errors.push(
        details.exception?.description ?? details.text ?? "error",
      );
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
  }

  async viewport(
    width: number,
    height: number,
    mobile = false,
  ): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await this.send("Emulation.setTouchEmulationEnabled", {
      enabled: mobile,
    });
  }

  async goto(url: string): Promise<void> {
    const loaded = this.waitForEvent("Page.loadEventFired");
    await this.send("Page.navigate", { url });
    await loaded;
  }

  async reload(): Promise<void> {
    const loaded = this.waitForEvent("Page.loadEventFired");
    await this.send("Page.reload");
    await loaded;
  }

  private waitForEvent(method: string, timeout = 30_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeout);
      const off = this.connection.on(method, (_params, sessionId) => {
        if (sessionId !== this.sessionId) return;
        clearTimeout(timer);
        off();
        resolve();
      });
    });
  }

  protected async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send<{
      result: { value?: T };
      exceptionDetails?: {
        exception?: { description?: string };
        text?: string;
      };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const d = result.exceptionDetails;
      throw new Error(
        d.exception?.description ?? d.text ?? "evaluation failed",
      );
    }
    return result.result.value as T;
  }

  protected async evaluateInFrames<T>(expression: string): Promise<T[]> {
    // Sandboxed frames run in processes of their own: targets to attach
    // to, rather than frames in the page's tree. The page's, and those of
    // windows it opened.
    const { frameTree } = await this.send<{ frameTree: FrameTree }>(
      "Page.getFrameTree",
    );
    const { targetInfos } = await this.connection.send<{
      targetInfos: Array<{
        targetId: string;
        type: string;
        parentFrameId?: string;
        openerId?: string;
      }>;
    }>("Target.getTargets");
    const parents = new Set([frameTree.frame.id]);
    for (const target of targetInfos)
      if (target.type === "page" && target.openerId === frameTree.frame.id)
        parents.add(target.targetId);
    const out: T[] = [];
    for (const target of targetInfos) {
      if (target.type !== "iframe") continue;
      if (!target.parentFrameId || !parents.has(target.parentFrameId))
        continue;
      const { sessionId } = await this.connection.send<{ sessionId: string }>(
        "Target.attachToTarget",
        { targetId: target.targetId, flatten: true },
      );
      try {
        const asked = this.connection.send<{
          result: { value?: T };
          exceptionDetails?: { text?: string };
        }>(
          "Runtime.evaluate",
          { expression, awaitPromise: true, returnByValue: true },
          sessionId,
        );
        // Nor does a frame whose page was left for another, and kept
        // frozen for going back to; nothing says so.
        const result = await within(asked, FRAME_ANSWERS);
        if (result.exceptionDetails)
          throw new Error(
            result.exceptionDetails.text ?? "evaluation failed",
          );
        out.push(result.result.value as T);
      } finally {
        await this.connection.send("Target.detachFromTarget", { sessionId });
      }
    }
    return out;
  }

  // A key event per character, as real typing makes (and as the Firefox
  // driver does), so keydown handlers see it; Input.insertText would only
  // insert the text.
  async type(text: string): Promise<void> {
    for (const char of text) {
      if (char === "\n") {
        await this.press("Enter");
        continue;
      }
      const letter = /^[a-z]$/i.test(char);
      const base = {
        key: char,
        code: letter ? `Key${char.toUpperCase()}` : "",
        windowsVirtualKeyCode: letter ? char.toUpperCase().charCodeAt(0) : 0,
      };
      await this.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: char,
        unmodifiedText: char,
        ...base,
      });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    }
  }

  async press(key: string, ...modifiers: Modifier[]): Promise<void> {
    const mask = modifiers.reduce((m, name) => m | MODIFIERS[name], 0);
    const info = NAMED[key] ?? {
      code: `Key${key.toUpperCase()}`,
      keyCode: key.toUpperCase().charCodeAt(0),
    };
    const base = {
      key,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
      modifiers: mask,
    };
    // Enter carries its text, as a real keypress does, so a focused button
    // is activated by it.
    await this.send(
      "Input.dispatchKeyEvent",
      key === "Enter"
        ? { type: "keyDown", text: "\r", unmodifiedText: "\r", ...base }
        : { type: "rawKeyDown", ...base },
    );
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  /** Whether the left button is held, for moves to say so. */
  private held = false;

  protected async mouse(
    action: "move" | "click" | "down" | "up",
    x: number,
    y: number,
  ): Promise<void> {
    if (action === "move") {
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
        ...(this.held ? { button: "left", buttons: 1 } : {}),
      });
      return;
    }
    const types =
      action === "down"
        ? ["mousePressed"]
        : action === "up"
          ? ["mouseReleased"]
          : ["mousePressed", "mouseReleased"];
    for (const type of types) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
    }
    this.held = action === "down";
  }

  async activate(): Promise<void> {
    await this.send("Page.bringToFront");
  }

  async screenshot(path: string): Promise<void> {
    const { data } = await this.send<{ data: string }>(
      "Page.captureScreenshot",
      {
        format: "png",
      },
    );
    await Bun.write(path, Buffer.from(data, "base64"));
  }

  async close(): Promise<void> {
    await this.connection.send("Target.disposeBrowserContext", {
      browserContextId: this.contextId,
    });
  }
}
