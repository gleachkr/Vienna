// What the end-to-end scenarios can do with a page, whatever the browser.
// Each browser driver (chromium.ts over the DevTools protocol, firefox.ts
// over WebDriver BiDi) supplies the primitives: evaluating code, keys, the
// mouse, navigation and screenshots. Everything built from those lives
// here, so scenarios behave the same in every browser.

export type Modifier = "alt" | "ctrl" | "meta" | "shift";

export type Target = { selector?: string; text?: string };

export interface Browser {
  readonly name: string;
  /** A fresh page with its own storage. */
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export abstract class Page {
  /** Uncaught errors in the page, for the runner to report. */
  readonly errors: string[] = [];

  /** Evaluate an expression in the page, awaiting it; JSON-able results. */
  protected abstract evaluate<T>(expression: string): Promise<T>;
  abstract goto(url: string): Promise<void>;
  abstract reload(): Promise<void>;
  abstract viewport(
    width: number,
    height: number,
    mobile?: boolean,
  ): Promise<void>;
  /** Type text as keystrokes into whatever has focus. */
  abstract type(text: string): Promise<void>;
  /** Press one key, such as "Enter", "F12" or "k", with modifiers held. */
  abstract press(key: string, ...modifiers: Modifier[]): Promise<void>;
  protected abstract mouse(
    action: "move" | "click",
    x: number,
    y: number,
  ): Promise<void>;
  abstract screenshot(path: string): Promise<void>;
  abstract close(): Promise<void>;

  /** Run a function (or an expression) in the page and return its result. */
  eval<T>(
    fn: string | ((...args: never[]) => unknown),
    ...args: unknown[]
  ): Promise<T> {
    const expression =
      typeof fn === "string"
        ? fn
        : `(${fn.toString()})(...${JSON.stringify(args)})`;
    return this.evaluate<T>(expression);
  }

  /** Wait until a page expression (or the promise it gives) is truthy. */
  async waitFor(
    expression: string,
    what: string,
    timeout = 60_000,
  ): Promise<void> {
    const start = Date.now();
    let failure = "";
    while (Date.now() - start < timeout) {
      const check = `(async () => Boolean(await (${expression})))()`;
      // A page navigating (to sign in, say) can't be asked; ask again.
      const ok = await this.eval<boolean>(check).catch((error) => {
        failure = ` (last: ${String(error).split("\n")[0]})`;
        return false;
      });
      if (ok) return;
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for ${what}${failure}`);
  }

  /** The center of the first match of a selector, or of `text` in the editor. */
  async locate(target: Target): Promise<{ x: number; y: number }> {
    const point = await this.eval<{ x: number; y: number } | null>(
      (selector: string | null, text: string | null) => {
        if (selector) {
          const el = document.querySelector(selector);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        for (const line of document.querySelectorAll(".cm-line")) {
          const walker = document.createTreeWalker(
            line,
            NodeFilter.SHOW_TEXT,
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = (node as Text).data.indexOf(text as string);
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            const r = range.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        }
        return null;
      },
      target.selector ?? null,
      target.text ?? null,
    );
    if (!point) {
      throw new Error(
        `Couldn't find ${target.selector ?? JSON.stringify(target.text)}`,
      );
    }
    return point;
  }

  async click(target: Target): Promise<void> {
    // A tooltip, or a moment of layout, can briefly put something else
    // over the target, which would take the click. Wait (a little) until
    // the target is what's at that point.
    for (let tries = 0; ; tries++) {
      const { x, y } = await this.locate(target);
      const clear =
        !target.selector ||
        (await this.eval<boolean>(
          (selector: string, px: number, py: number) => {
            const el = document.querySelector(selector);
            const top = document.elementFromPoint(px, py);
            return !!el && !!top && (el === top || el.contains(top));
          },
          target.selector,
          x,
          y,
        ));
      if (clear || tries >= 20) {
        await this.mouse("click", x, y);
        return;
      }
      await Bun.sleep(100);
    }
  }

  async hover(target: Target): Promise<void> {
    const { x, y } = await this.locate(target);
    await this.mouse("move", x, y);
  }

  /**
   * Put the editor's caret `offset` characters into the first occurrence of
   * `text` (which must lie within one highlighted token), and focus it.
   */
  async caret(text: string, offset = 0): Promise<void> {
    const found = await this.eval<boolean>(
      (needle: string, at: number) => {
        for (const line of document.querySelectorAll(".cm-line")) {
          const walker = document.createTreeWalker(
            line,
            NodeFilter.SHOW_TEXT,
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const index = (node as Text).data.indexOf(needle);
            if (index < 0) continue;
            (document.querySelector(".cm-content") as HTMLElement).focus();
            const range = document.createRange();
            range.setStart(node, index + at);
            range.collapse(true);
            const selection = getSelection() as Selection;
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
          }
        }
        return false;
      },
      text,
      offset,
    );
    if (!found) throw new Error(`Couldn't find ${JSON.stringify(text)}`);
    await Bun.sleep(50); // let CodeMirror read the new selection
  }
}

/** The first of `names` on the PATH, or the override, or null. */
export function findBinary(
  override: string | undefined,
  names: string[],
): string | null {
  if (override) return override;
  for (const name of names) {
    const path = Bun.which(name);
    if (path) return path;
  }
  return null;
}

/** Wait for a line matching `pattern` on a child's stderr; return group 1. */
export function readStderr(
  child: ReturnType<typeof Bun.spawn>,
  pattern: RegExp,
  what: string,
  timeout = 30_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} didn't start.`)),
      timeout,
    );
    let text = "";
    const reader = (child.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          // It exited: say what it said, not just that it didn't start.
          clearTimeout(timer);
          const said = text.trim().split("\n").slice(-10).join("\n");
          reject(
            new Error(`${what} didn't start.${said ? `\n${said}` : ""}`),
          );
          return;
        }
        text += decoder.decode(value);
        const match = pattern.exec(text);
        if (match) {
          clearTimeout(timer);
          resolve(match[1] as string);
          // Keep draining, or the child can block on a full pipe.
          while (!(await reader.read()).done) {}
          return;
        }
      }
    })();
  });
}
