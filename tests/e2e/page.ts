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
  /**
   * Evaluate an expression in each of the page's frames (not the page
   * itself), in no particular order: a sandboxed frame's DOM, which the
   * page can't reach.
   */
  protected abstract evaluateInFrames<T>(expression: string): Promise<T[]>;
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
    action: "move" | "click" | "down" | "up",
    x: number,
    y: number,
  ): Promise<void>;
  abstract screenshot(path: string): Promise<void>;
  /** Bring the page's window to the front, as a click into it would. */
  abstract activate(): Promise<void>;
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

  /** Run a function or expression in each of the page's frames. */
  inFrames<T>(
    fn: string | ((...args: never[]) => unknown),
    ...args: unknown[]
  ): Promise<T[]> {
    const expression =
      typeof fn === "string"
        ? fn
        : `(${fn.toString()})(...${JSON.stringify(args)})`;
    return this.evaluateInFrames<T>(expression);
  }

  /** The text of the first frame where `selector` matches, or null. */
  async frameText(selector: string): Promise<string | null> {
    const texts = await this.inFrames<string | null>(
      (s: string) => document.querySelector(s)?.textContent ?? null,
      selector,
    );
    return texts.find((t) => t !== null) ?? null;
  }

  /**
   * Click the first element matching `selector` in a frame: the one inside
   * the page's `frame` element (as `frame` selects it).
   */
  async clickInFrame(frame: string, selector: string): Promise<void> {
    const { x, y } = await this.locateInFrame(frame, selector);
    await this.mouse("click", x, y);
  }

  /** The same, the button held down while `during` runs. */
  async holdInFrame(
    frame: string,
    selector: string,
    during: () => Promise<void>,
  ): Promise<void> {
    const { x, y } = await this.locateInFrame(frame, selector);
    await this.mouse("move", x, y);
    await this.mouse("down", x, y);
    await during();
    await this.mouse("up", x, y);
  }

  private async locateInFrame(
    frame: string,
    selector: string,
  ): Promise<{ x: number; y: number }> {
    const inner = (
      await this.inFrames<{ x: number; y: number } | null>((s: string) => {
        const r = document.querySelector(s)?.getBoundingClientRect();
        return r
          ? { x: r.left + r.width / 2, y: r.top + r.height / 2 }
          : null;
      }, selector)
    ).find((p) => p !== null);
    if (!inner) throw new Error(`Couldn't find ${selector} in a frame`);
    const box = await this.eval<{ left: number; top: number } | null>(
      (s: string) => {
        const r = document.querySelector(s)?.getBoundingClientRect();
        return r ? { left: r.left, top: r.top } : null;
      },
      frame,
    );
    if (!box) throw new Error(`Couldn't find ${frame}`);
    return { x: box.left + inner.x, y: box.top + inner.y };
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

  /** Press the mouse on a target, move it `dx` across in steps, let go. */
  async drag(target: Target, dx: number): Promise<void> {
    const { x, y } = await this.locate(target);
    await this.mouse("move", x, y);
    await this.mouse("down", x, y);
    for (let i = 1; i <= 5; i++)
      await this.mouse("move", x + (dx * i) / 5, y);
    await this.mouse("up", x + dx, y);
  }

  /**
   * Put the editor's caret `offset` characters into the first occurrence of
   * `text` (which must lie within one highlighted token), and focus it.
   */
  async caret(text: string, offset = 0): Promise<void> {
    // CodeMirror reads the new selection later (selectionchange): until
    // then a key pressed, Ctrl+K say, acts at the old caret. And a file
    // just opened may redraw its lines meanwhile (highlighting arriving),
    // losing a selection in the text it replaced. So place it until its
    // line is CodeMirror's active one (a fixed 50 ms wasn't always enough
    // on CI).
    const read = `[...document.querySelectorAll('.cm-activeLine')].some(l => l.textContent.includes(${JSON.stringify(text)}))`;
    for (let tries = 1; ; tries++) {
      await this.placeCaret(text, offset);
      try {
        await this.waitFor(read, "", 1000);
        break;
      } catch {
        if (tries >= 10)
          throw new Error(
            `CodeMirror never read the caret at ${JSON.stringify(text)}`,
          );
      }
    }
    await Bun.sleep(50); // the line was active already: its offset, too
  }

  private async placeCaret(text: string, offset: number): Promise<void> {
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
