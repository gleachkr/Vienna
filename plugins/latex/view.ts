// The LaTeX Preview: the document the worker compiled, its pages drawn by
// pdf.js, fit to the view's width: those in sight or near it, a long
// document's every page at full resolution taking gigabytes; those far off
// let go. A view's frame can't start workers, so
// pdf.js' worker runs here, on the frame's own thread (`pdfjsWorker`, its
// "fake worker"); it evaluates no strings (pdf.js 6), which the frame's
// policy forbids. While the document doesn't compile, the last drawing
// stays, dimmed. SyncTeX (the worker's): a place double-clicked shows its
// source in the editor; the caret's line is marked, briefly, on its page,
// scrolled to if it's out of sight.

import type { FrameVienna } from "@aufbau/vienna-plugin";
import * as pdfjs from "pdfjs-dist";
import * as pdfWorker from "pdfjs-dist/build/pdf.worker.mjs";
import type { FromView, ToView } from "./messages";

declare const vienna: FrameVienna<ToView, FromView>;

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfWorker;

/** Between pages, in CSS pixels. */
const GAP = 14;

const style = document.createElement("style");
style.textContent = `
html, body { margin: 0; height: 100%; background: var(--panel); }
body { font-family: var(--ui); color: var(--ink); }
.pages { height: 100%; overflow: auto; box-sizing: border-box; padding: 16px; }
.pages .page { position: relative; margin: 0 auto ${GAP}px; background: #fff; box-shadow: 0 0 0 0.6px var(--rule); }
.pages canvas { display: block; }
.pages.stale canvas { opacity: 0.45; }
.pages .mark { position: absolute; pointer-events: none; background: var(--gold); opacity: 0; border-radius: 2px; animation: mark 1.6s ease-out forwards; }
@keyframes mark { 0% { opacity: 0.35; } 60% { opacity: 0.25; } 100% { opacity: 0; } }
.note { margin: 3rem auto; max-width: 30rem; text-align: center; color: var(--muted); font-size: 13px; }
`;
document.head.append(style);

const pages = document.createElement("div");
pages.className = "pages";
document.body.append(pages);

function note(text: string): void {
  // A drawing under way is no longer wanted.
  drawing++;
  pending = null;
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = text;
  pages.classList.remove("stale");
  pages.title = "";
  letGo();
  pages.replaceChildren(p);
  current = null;
  drawn = null;
  release();
}

/** The PDF shown and its document's name, to draw again at a new width. */
let current: { pdf: Uint8Array; name: string } | null = null;
/** The document whose pages are drawn, as the worker named it. */
let drawn: string | null = null;
/** Draws in turn: a newer one makes an older one stop. */
let drawing = 0;
/** A mark come while a drawing is under way: made when it's done. */
let pending: Extract<ToView, { kind: "mark" }> | null = null;
let busy = false;
/** The PDF the pages shown are drawn from, kept open to draw them. */
let open: {
  task: pdfjs.PDFDocumentLoadingTask;
  doc: pdfjs.PDFDocumentProxy;
} | null = null;
/** Pages being drawn, to stop if they go out of sight first. */
const painting = new Map<HTMLElement, { cancel(): void }>();

function release(): void {
  void open?.task.destroy();
  open = null;
}

/** Each page drawn as it comes near the view, let go when it's far. */
const near = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const holder = entry.target as HTMLElement;
      if (entry.isIntersecting) void paint(holder, open?.doc);
      else unpaint(holder);
    }
  },
  { root: pages, rootMargin: "150% 0px" },
);

/** Draw a page into its holder, at the holder's size, if it isn't. */
async function paint(
  holder: HTMLElement,
  doc: pdfjs.PDFDocumentProxy | undefined,
): Promise<void> {
  if (!doc || painting.has(holder) || holder.querySelector("canvas")) return;
  const ratio = window.devicePixelRatio || 1;
  const scale = Number(holder.dataset.scale);
  let task: ReturnType<pdfjs.PDFPageProxy["render"]>;
  const canvas = document.createElement("canvas");
  try {
    const page = await doc.getPage(Number(holder.dataset.page));
    const viewport = page.getViewport({ scale: scale * ratio });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = holder.style.width;
    canvas.style.height = holder.style.height;
    task = page.render({ canvas, viewport });
  } catch {
    return;
  }
  painting.set(holder, task);
  try {
    await task.promise;
    // Behind the mark, if there's one; not if let go meanwhile.
    if (painting.get(holder) === task) holder.prepend(canvas);
  } catch {
    // Stopped: out of sight, or the document let go.
  } finally {
    if (painting.get(holder) === task) painting.delete(holder);
  }
}

function unpaint(holder: HTMLElement): void {
  const task = painting.get(holder);
  task?.cancel();
  painting.delete(holder);
  const canvas = holder.querySelector("canvas");
  if (!canvas && !task) return;
  if (canvas) {
    // Its pixels let go now, not when collected.
    canvas.width = 0;
    canvas.remove();
  }
  // And what pdf.js keeps of the page (its images, decoded), drawn again
  // when it comes back in sight.
  void open?.doc
    .getPage(Number(holder.dataset.page))
    .then((page) => page.cleanup())
    .catch(() => {});
}

/** Stop drawing the pages shown, which are going. */
function letGo(): void {
  near.disconnect();
  for (const task of painting.values()) task.cancel();
  painting.clear();
}

async function draw(pdf: Uint8Array, name: string): Promise<void> {
  const mine = ++drawing;
  busy = true;
  // pdf.js takes the bytes it's given: a copy, kept for redrawing.
  const task = pdfjs.getDocument({
    data: pdf.slice(),
    useSystemFonts: false,
  });
  let kept = false;
  try {
    const doc = await task.promise;
    if (mine !== drawing) return;
    const width = Math.max(Math.min(pages.clientWidth - 32, 52 * 16), 100);
    // Every page's place, at its size, drawn or not.
    const holders: HTMLElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const unscaled = (await doc.getPage(n)).getViewport({ scale: 1 });
      if (mine !== drawing) return;
      const scale = width / unscaled.width;
      const holder = document.createElement("div");
      holder.className = "page";
      holder.dataset.page = String(n);
      // The page's size in PDF points, to place marks and clicks by.
      holder.dataset.width = String(unscaled.width);
      holder.dataset.height = String(unscaled.height);
      holder.dataset.scale = String(scale);
      holder.style.width = `${Math.floor(unscaled.width * scale)}px`;
      holder.style.height = `${Math.floor(unscaled.height * scale)}px`;
      holder.title = "Double-click to show the source";
      holders.push(holder);
    }
    // Those in sight drawn first, so the old drawing gives way to a drawn
    // one, not to blank pages.
    const top = pages.scrollTop;
    const bottom = top + pages.clientHeight;
    let y = 16;
    const seen: HTMLElement[] = [];
    for (const holder of holders) {
      const height = Number.parseFloat(holder.style.height);
      if (y + height >= top && y <= bottom) seen.push(holder);
      y += height + GAP;
    }
    await Promise.all(seen.map((holder) => paint(holder, doc)));
    if (mine !== drawing) return;
    letGo();
    pages.replaceChildren(...holders);
    pages.scrollTop = top;
    release();
    open = { task, doc };
    kept = true;
    for (const holder of holders) near.observe(holder);
    drawn = name;
    busy = false;
    const waiting = pending;
    pending = null;
    if (waiting) mark(waiting);
  } catch (error) {
    if (mine === drawing)
      note(
        `Couldn't draw the document: ${error instanceof Error ? error.message : error}`,
      );
  } finally {
    if (mine === drawing) busy = false;
    if (!kept) await task.destroy();
  }
}

/** A page's scale: CSS pixels per PDF point. */
const scaleOf = (holder: HTMLElement) =>
  holder.clientWidth / Number(holder.dataset.width || 1);

pages.addEventListener("dblclick", (event) => {
  const holder = (event.target as Element | null)?.closest<HTMLElement>(
    ".page",
  );
  if (!holder || !drawn) return;
  const box = holder.getBoundingClientRect();
  const scale = scaleOf(holder);
  vienna.post({
    sync: {
      document: drawn,
      page: Number(holder.dataset.page),
      x: (event.clientX - box.left) / scale,
      y: (event.clientY - box.top) / scale,
    },
  });
});

function mark(message: Extract<ToView, { kind: "mark" }>): void {
  // On the pages to come, not those going.
  if (busy) {
    pending = message;
    return;
  }
  const holder = pages.querySelector<HTMLElement>(
    `.page[data-page="${message.page}"]`,
  );
  if (!holder) return;
  const scale = scaleOf(holder);
  for (const old of pages.querySelectorAll(".mark")) old.remove();
  const box = document.createElement("div");
  box.className = "mark";
  box.style.left = `${(message.x - 2) * scale}px`;
  box.style.top = `${(message.y - 2) * scale}px`;
  box.style.width = `${(message.width + 4) * scale}px`;
  box.style.height = `${(message.height + 4) * scale}px`;
  // Faded, it stays till the next, out of the way (pointer-events: none).
  holder.append(box);
  // In sight, if it isn't.
  const view = pages.getBoundingClientRect();
  const at = box.getBoundingClientRect();
  if (at.top < view.top || at.bottom > view.bottom)
    pages.scrollTop += at.top - view.top - view.height / 3;
}

let resized: ReturnType<typeof setTimeout> | undefined;
let lastWidth = 0;
new ResizeObserver(() => {
  if (!current || pages.clientWidth === lastWidth) return;
  lastWidth = pages.clientWidth;
  clearTimeout(resized);
  resized = setTimeout(() => {
    // As named when it came: it may not be drawn yet.
    if (current) void draw(current.pdf, current.name);
  }, 150);
}).observe(pages);

vienna.onMessage((message) => {
  switch (message.kind) {
    case "pdf": {
      const pdf = Uint8Array.from(atob(message.base64), (c) =>
        c.charCodeAt(0),
      );
      current = { pdf, name: message.document };
      lastWidth = pages.clientWidth;
      pages.classList.remove("stale");
      pages.title = message.document;
      void draw(pdf, message.document);
      return;
    }
    case "stale":
      pages.classList.add("stale");
      pages.title = `${message.document} doesn't compile: this is from before.`;
      return;
    case "waiting":
      note(message.message);
      return;
    case "mark":
      mark(message);
      return;
  }
});

note("Starting LaTeX…");
