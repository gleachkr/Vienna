// A pane's left edge, dragged (or moved with the arrow keys) to make the
// pane wider or narrower. Its width is kept as a share of the grid it's
// in, a CSS variable on that grid, and remembered; a double click puts it
// back as it was.

import { i18n } from "../i18n";

export interface DividerOptions {
  /** The pane, whose left edge this is. */
  pane: HTMLElement;
  /** The grid the pane is a column of, which the share is of. */
  grid: HTMLElement;
  /** What's beside the pane, on its left, kept `room` wide at least. */
  beside: HTMLElement;
  room: number;
  /** The pane's narrowest, in pixels. */
  min: number;
  /** The CSS variable on `grid`; it's remembered by the same name. */
  variable: string;
  label: string;
}

const STEP = 24;

export function addDivider(options: DividerOptions): HTMLElement {
  const { pane, grid, beside, room, min, variable } = options;
  const key = `vienna:${variable.replace(/^--/, "")}`;
  const handle = document.createElement("div");
  handle.className = "divider";
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", options.label);
  handle.title = i18n.t("Drag to resize; double-click to reset");
  pane.prepend(handle);

  const set = (share: number | null, remember: boolean) => {
    if (share === null) grid.style.removeProperty(variable);
    else grid.style.setProperty(variable, `${(share * 100).toFixed(2)}%`);
    if (!remember) return;
    try {
      if (share === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(share));
    } catch {
      // For this visit only.
    }
  };
  let saved = Number.NaN;
  try {
    saved = Number.parseFloat(localStorage.getItem(key) ?? "");
  } catch {
    // As it comes.
  }
  if (saved > 0 && saved < 1) set(saved, false);

  /** The pane's left edge moved to `x`, as far as it can go. */
  const moveTo = (x: number, remember: boolean) => {
    const area = grid.getBoundingClientRect();
    const right = pane.getBoundingClientRect().right;
    const least = beside.getBoundingClientRect().left + room;
    const width = Math.max(min, right - Math.max(x, least));
    set(Math.min(width, right - area.left) / area.width, remember);
  };

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("dragging");
    const grab = event.clientX - pane.getBoundingClientRect().left;
    let x = event.clientX - grab;
    const move = (e: PointerEvent) => {
      x = e.clientX - grab;
      moveTo(x, false);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      document.documentElement.classList.remove("dragging");
      moveTo(x, true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });
  handle.addEventListener("dblclick", () => set(null, true));
  handle.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -STEP, ArrowRight: STEP }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    moveTo(pane.getBoundingClientRect().left + step, true);
  });
  return handle;
}
