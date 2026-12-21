// A plugin's panel: a visible frame, sandboxed as its worker is (opaque
// origin, the plugin's own network policy), running the panel's script.
// The panel draws what it likes inside; it talks only to its plugin's
// worker, through Vienna, by posting messages (notes/PLUGINS.md). Anything
// it wants done in the editor, the worker asks for in LSP's own terms
// (`window/showDocument`, say).
//
// Vienna lends the frame its look: its colours as CSS variables (--paper,
// --ink, --gold and the rest), its fonts (--ui, --mono), and a plain page
// in them. The fonts are passed in as data, since a frame with an opaque
// origin can't fetch them.
//
// Over the channel to the frame:
//
//   Vienna -> frame: { code, port, theme, fonts, layout, locale } once, then on
//                    `port`: { message } | { theme } | { layout }
//   frame -> Vienna, on `port`: { message } | { error } | { escape }
//                               | { shortcut }
//
// `escape` is an Escape key the frame's script left alone, for a view to
// go back to the editor by; `shortcut`, one of Vienna's own Ctrl or Cmd
// keys (SHORTCUTS: the palette's, the settings'), which it takes as
// pressed in Vienna. Other keys stay the frame's (copying, say).
//
// In the frame, the panel's script finds `vienna`:
//
//   vienna.post(message)      to the worker, as vienna/panel/message
//   vienna.onMessage(listener) from it; messages sent before a listener
//                              is added wait for the first one
//   vienna.layout             how the frame is placed: `{ split,
//                              detached }`, a view side by side with the
//                              editor, or either in a window of its own
//   vienna.onLayout(listener) told when that changes
//   vienna.locale             the person's language, as Vienna's
//                              (`en`, `de`), and the page's lang

import { i18n } from "../i18n";
import { connectSources } from "./sandbox";

/** Vienna's colours and type, as CSS variables, for a panel to use. */
const TOKENS = [
  "--paper",
  "--panel",
  "--ink",
  "--muted",
  "--structure",
  "--comment",
  "--rule",
  "--gold",
  "--gold-text",
  "--gold-wash",
  "--bad",
  "--ok",
  "--select",
  "--selection",
  "--ui",
  "--mono",
];

export interface PanelTheme {
  variables: Record<string, string>;
  dark: boolean;
}

/** Vienna's look as it is now. */
export function currentTheme(): PanelTheme {
  const style = getComputedStyle(document.documentElement);
  const variables: Record<string, string> = {};
  for (const token of TOKENS)
    variables[token] = style.getPropertyValue(token).trim();
  return { variables, dark: style.colorScheme === "dark" };
}

/** Call `listener` whenever Vienna's look changes; returns a way to stop. */
export function onThemeChange(listener: () => void): () => void {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  media.addEventListener("change", listener);
  return () => {
    observer.disconnect();
    media.removeEventListener("change", listener);
  };
}

/** A font face, as data a frame can load without fetching. */
export interface FontData {
  family: string;
  data: ArrayBuffer;
  descriptors: FontFaceDescriptors;
}

let fonts: Promise<FontData[]> | null = null;

/**
 * Vienna's own font faces (its stylesheets' @font-face rules), fetched
 * once; from the browser's cache, since the page has them already.
 */
export function viennaFonts(): Promise<FontData[]> {
  fonts ??= (async () => {
    const out: Promise<FontData | null>[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue; // Another origin's stylesheet.
      }
      for (const rule of Array.from(rules)) {
        if (!(rule instanceof CSSFontFaceRule)) continue;
        const style = rule.style;
        const url = /url\(["']?([^"')]+)["']?\)/.exec(
          style.getPropertyValue("src"),
        )?.[1];
        const family = style
          .getPropertyValue("font-family")
          .trim()
          .replace(/^["']|["']$/g, "");
        if (!url || !family) continue;
        const descriptors: FontFaceDescriptors = {
          style: style.getPropertyValue("font-style") || "normal",
          weight: style.getPropertyValue("font-weight") || "normal",
          display: "block",
        };
        const range = style.getPropertyValue("unicode-range");
        if (range) descriptors.unicodeRange = range;
        out.push(
          fetch(new URL(url, sheet.href ?? location.href))
            .then((r) => (r.ok ? r.arrayBuffer() : null))
            .then((data) => (data ? { family, data, descriptors } : null))
            .catch(() => null),
        );
      }
    }
    return (await Promise.all(out)).filter((f): f is FontData => f !== null);
  })();
  return fonts;
}

/** The frame's document: its policy, its style, the script that starts it. */
export function frameDocument(
  network: readonly string[],
  detached: boolean,
): string {
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'",
    "style-src 'unsafe-inline' blob:",
    "img-src data: blob:",
    "font-src data: blob:",
    `connect-src ${connectSources(network)}`,
  ].join("; ");
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<style id="vienna-theme"></style>
<style>
html, body { margin: 0; }
body {
  background: var(--paper); color: var(--ink);
  font-family: var(--ui); font-size: 14px; line-height: 1.5;
}
::selection { background: var(--selection); }
</style>
<script>
addEventListener("message", function start(event) {
  // Only Vienna's message starts it: another frame could post first.
  // Vienna's window is its parent, or, detached, its window's opener (and
  // only then: docked, the opener is whatever page opened Vienna).
  if (event.source !== (${detached ? "parent.opener" : "parent"})) return;
  const { code, port, theme, fonts } = event.data || {};
  const locale = String(event.data.locale || "en");
  document.documentElement.lang = locale;
  if (typeof code !== "string" || !port) return;
  removeEventListener("message", start);
  let layout = event.data.layout || { split: false };
  const layoutListeners = new Set();
  const setTheme = (theme) => {
    const lines = Object.entries(theme.variables)
      .map(([name, value]) => name + ": " + value + ";");
    lines.push("color-scheme: " + (theme.dark ? "dark" : "light") + ";");
    document.getElementById("vienna-theme").textContent =
      ":root { " + lines.join(" ") + " }";
  };
  setTheme(theme);
  for (const font of fonts || []) {
    try {
      const face = new FontFace(font.family, font.data, font.descriptors);
      document.fonts.add(face);
    } catch {}
  }
  const listeners = new Set();
  const waiting = [];
  globalThis.vienna = Object.freeze({
    post(message) {
      port.postMessage({ message: JSON.parse(JSON.stringify(message ?? null)) });
    },
    onMessage(listener) {
      listeners.add(listener);
      for (const message of waiting.splice(0)) listener(message);
      return () => listeners.delete(listener);
    },
    get layout() {
      return layout;
    },
    locale,
    onLayout(listener) {
      layoutListeners.add(listener);
      return () => layoutListeners.delete(listener);
    },
  });
  port.onmessage = (e) => {
    const data = e.data || {};
    if ("message" in data) {
      if (listeners.size) for (const l of listeners) l(data.message);
      else waiting.push(data.message);
    } else if (data.theme) setTheme(data.theme);
    else if (data.layout) {
      layout = data.layout;
      for (const l of layoutListeners) l(layout);
    }
  };
  addEventListener("error", (e) => port.postMessage({ error: e.message || "the panel failed" }));
  addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    if (e.key === "Escape") port.postMessage({ escape: true });
    else if ((e.ctrlKey || e.metaKey) && !e.altKey && ${JSON.stringify(SHORTCUTS)}.includes(e.key)) {
      e.preventDefault();
      port.postMessage({ shortcut: { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey } });
    }
  });
  const script = document.createElement("script");
  script.src = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  document.body.append(script);
});
</script>`;
}

/**
 * Vienna's own keys, with Ctrl or Cmd: the palette, the settings, and
 * (with Shift, so capital) finding in files.
 */
const SHORTCUTS = ["k", "p", ",", "F"];

/** A shortcut pressed in a frame, as if pressed in Vienna. */
function shortcut(key: unknown): void {
  if (!key || typeof key !== "object") return;
  const k = key as Record<string, unknown>;
  if (typeof k.key !== "string" || !SHORTCUTS.includes(k.key)) return;
  if (!k.ctrlKey && !k.metaKey) return;
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: k.key,
      code: typeof k.code === "string" ? k.code : "",
      ctrlKey: !!k.ctrlKey,
      metaKey: !!k.metaKey,
      shiftKey: !!k.shiftKey,
      altKey: !!k.altKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/**
 * How a frame is placed: a view beside the editor, or in its place; or
 * either, detached, in a window of its own.
 */
export interface FrameLayout {
  split: boolean;
  detached?: boolean;
}

export interface PanelFrame {
  /** A message from the worker, for the panel. */
  post(message: unknown): void;
  /** Messages from the panel, for the worker. */
  onMessage?: (message: unknown) => void;
  onFailure?: (message: string) => void;
  /** Escape, pressed in the frame and left alone there. */
  onEscape?: () => void;
  setTheme(theme: PanelTheme): void;
  setLayout(layout: FrameLayout): void;
  close(): void;
}

/** Start a panel's `code` in a frame inside `parent`. */
export async function openPanelFrame(
  parent: HTMLElement,
  code: string,
  network: readonly string[],
  title: string,
  layout: FrameLayout = { split: false },
): Promise<PanelFrame> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "plugin-panel-frame";
  frame.title = title;
  frame.srcdoc = frameDocument(network, !!layout.detached);
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener("load", () => resolve(), { once: true }),
  );
  parent.append(frame);
  const fontData = await viennaFonts();
  await loaded;

  const channel = new MessageChannel();
  const panel: PanelFrame = {
    post(message) {
      channel.port1.postMessage({ message });
    },
    setTheme(theme) {
      channel.port1.postMessage({ theme });
    },
    setLayout(layout) {
      channel.port1.postMessage({ layout });
    },
    close() {
      channel.port1.close();
      frame.remove();
    },
  };
  channel.port1.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      message?: unknown;
      error?: unknown;
      escape?: unknown;
      shortcut?: unknown;
    };
    if (data && "message" in data) panel.onMessage?.(data.message);
    else if (data?.error !== undefined) panel.onFailure?.(String(data.error));
    else if (data?.escape) panel.onEscape?.();
    // Not from a window of its own: Vienna's palette would open unseen.
    else if (data?.shortcut && !layout.detached) shortcut(data.shortcut);
  };
  // Copies, so the cached fonts stay whole for the next panel.
  const fontCopies = fontData.map((f) => ({ ...f, data: f.data.slice(0) }));
  frame.contentWindow?.postMessage(
    {
      code,
      port: channel.port2,
      theme: currentTheme(),
      fonts: fontCopies,
      layout,
      locale: i18n.locale,
    },
    "*",
    [channel.port2, ...fontCopies.map((f) => f.data)],
  );
  return panel;
}
