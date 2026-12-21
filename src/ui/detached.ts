// A window of its own for a plugin's panel or view, detached from
// Vienna's: blank and opened by Vienna, so of its origin, and filled from
// here with Vienna's stylesheets, a header (the title, and a button to
// put it back in Vienna's window) and a body for the frame. The plugin
// stays where it runs, in Vienna's window; only its frame moves.

import { i18n } from "../i18n";
import { onThemeChange } from "../plugins/panel";

/**
 * Open a window for a frame, `width` by `height`, named for what's in it.
 * From a click, or the browser blocks it: null then.
 */
export function openDetachedWindow(
  name: string,
  width: number,
  height: number,
): Window | null {
  return window.open(
    "",
    `vienna-${name.replace(/[^\w-]/g, "_")}`,
    `popup,width=${Math.round(width)},height=${Math.round(height)}`,
  );
}

/** Fill a detached window; returns the element for the frame. */
export function fillDetachedWindow(
  win: Window,
  title: string,
  attach: () => void,
): HTMLElement {
  const doc = win.document;
  doc.head.replaceChildren();
  const meta = doc.createElement("meta");
  meta.setAttribute("charset", "utf-8");
  doc.head.append(meta);
  for (const sheet of document.querySelectorAll<HTMLElement>(
    'link[rel="stylesheet"], style',
  )) {
    const copy = sheet.cloneNode(true) as HTMLElement;
    // Its own address: the blank window's is another.
    if (sheet instanceof HTMLLinkElement)
      copy.setAttribute("href", sheet.href);
    doc.head.append(copy);
  }
  doc.title = title;
  const theme = () => {
    if (win.closed) return stop();
    const chosen = document.documentElement.dataset.theme;
    if (chosen) doc.documentElement.dataset.theme = chosen;
    else delete doc.documentElement.dataset.theme;
  };
  const stop = onThemeChange(theme);
  // Closed, or back into Vienna: the window's no longer followed.
  win.addEventListener("pagehide", stop, { once: true });
  theme();

  const pane = doc.createElement("section");
  pane.className = "plugin-view detached";
  pane.setAttribute("aria-label", title);
  const header = doc.createElement("header");
  const name = doc.createElement("span");
  name.className = "view-title";
  name.textContent = title;
  const back = doc.createElement("button");
  back.type = "button";
  back.className = "view-control";
  back.dataset.action = "attach";
  const backLabel = i18n.t(
    "Back into Vienna",
    {},
    {
      comment: "Button: puts a detached panel back in Vienna's window.",
    },
  );
  back.setAttribute("aria-label", backLabel);
  back.title = backLabel;
  const icon = doc.createElement("span");
  icon.className = "attach-icon";
  icon.setAttribute("aria-hidden", "true");
  back.append(icon);
  back.addEventListener("click", attach);
  header.append(name, back);
  const body = doc.createElement("div");
  body.className = "plugin-view-body";
  pane.append(header, body);
  doc.body.replaceChildren(pane);
  return body;
}
