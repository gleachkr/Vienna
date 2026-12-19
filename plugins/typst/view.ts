// The Typst Preview: the document the worker compiled, every page, fit to
// the view's width. Pages are drawn as typst.ts draws them (one SVG, its
// text selectable); here they get paper and a gap between them. While the
// document doesn't compile, the last drawing stays, dimmed. A cited
// theorem (a `vienna:` link, cite.ts) clicked is shown in the editor; a
// link within the document (the outline's, a reference) scrolls to where
// it goes.

import type { FrameVienna } from "@aufbau/vienna-plugin";
import type { FromView, ToView } from "./messages";

declare const vienna: FrameVienna<ToView, FromView>;

const SVG = "http://www.w3.org/2000/svg";
/** Between pages, in points. */
const GAP = 14;

const style = document.createElement("style");
style.textContent = `
html, body { margin: 0; height: 100%; background: var(--panel); }
body { font-family: var(--ui); color: var(--ink); }
.pages { height: 100%; overflow: auto; box-sizing: border-box; padding: 16px; }
.pages svg.typst-doc { display: block; width: 100%; height: auto; max-width: 52rem; margin: 0 auto; overflow: visible; }
.pages.stale svg.typst-doc { opacity: 0.45; }
.pages a { cursor: pointer; }
.page-paper { fill: #fff; stroke: var(--rule); stroke-width: 0.6; }
.note { margin: 3rem auto; max-width: 30rem; text-align: center; color: var(--muted); font-size: 13px; }
`;
document.head.append(style);

const pages = document.createElement("div");
pages.className = "pages";
document.body.append(pages);

const XLINK = "http://www.w3.org/1999/xlink";
pages.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest("a");
  if (!link) return;
  // Every link's default is kept from happening: one to the web is inert,
  // since Vienna opens no page a plugin names (window/showDocument refuses
  // `external`), and the view's frame may open no window.
  event.preventDefault();
  const goes = link.getAttribute("data-goes-to");
  if (goes !== null) return goTo(link, Number(goes));
  const href =
    link.getAttributeNS(XLINK, "href") ?? link.getAttribute("href") ?? "";
  if (href.startsWith("vienna:"))
    vienna.post({ show: decodeURIComponent(href.slice("vienna:".length)) });
});

/** Scroll the pages to a height in the drawing (points), a little above it. */
function goTo(link: Element, y: number): void {
  const svg = link.closest("svg.typst-doc");
  if (!(svg instanceof SVGSVGElement)) return;
  const box = svg.viewBox.baseVal;
  const drawn = svg.getBoundingClientRect();
  const scale = box?.height ? drawn.height / box.height : 1;
  pages.scrollTo({
    top:
      pages.scrollTop +
      drawn.top -
      pages.getBoundingClientRect().top +
      y * scale -
      24,
    behavior: "smooth",
  });
}

function note(text: string): void {
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = text;
  pages.classList.remove("stale");
  pages.removeAttribute("title");
  pages.replaceChildren(p);
}

/** typst.ts' SVG, as a node to show: paper under each page, gaps between. */
function drawing(source: string): SVGSVGElement | null {
  // Its script (which isn't well-formed XML: its `&&` isn't escaped) makes
  // text selectable in a page of its own; here the text is selectable as
  // it is, and nothing of the document should run.
  const parsed = new DOMParser().parseFromString(
    source.replace(/<script\b[\s\S]*?<\/script>/g, ""),
    "image/svg+xml",
  );
  const svg = parsed.documentElement;
  if (!(svg instanceof SVGSVGElement)) return null;
  for (const script of svg.querySelectorAll("script")) script.remove();
  let y = 0;
  let width = 0;
  /** Each page's top in the drawing. */
  const tops: number[] = [];
  for (const page of svg.querySelectorAll<SVGGElement>("g.typst-page")) {
    tops.push(y);
    const w = Number(page.dataset.pageWidth);
    const h = Number(page.dataset.pageHeight);
    page.setAttribute("transform", `translate(0, ${y})`);
    const paper = parsed.createElementNS(SVG, "rect");
    paper.setAttribute("class", "page-paper");
    paper.setAttribute("width", String(w));
    paper.setAttribute("height", String(h));
    page.prepend(paper);
    y += h + GAP;
    width = Math.max(width, w);
  }
  // A link within the document calls typst.ts' script, dropped:
  // `handleTypstLocation(this, page, x, y)`, the page from 1, in points.
  // Where it goes is kept instead, for the click above.
  for (const link of svg.querySelectorAll("a[onclick]")) {
    const call =
      /handleTypstLocation\(this,\s*(\d+),\s*[-\d.e]+,\s*([-\d.e]+)\)/.exec(
        link.getAttribute("onclick") ?? "",
      );
    link.removeAttribute("onclick");
    const top = call ? tops[Number(call[1]) - 1] : undefined;
    if (call && top !== undefined)
      link.setAttribute("data-goes-to", String(top + Number(call[2])));
  }
  if (y) {
    svg.setAttribute("viewBox", `0 0 ${width} ${y - GAP}`);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
  }
  return document.importNode(svg, true);
}

vienna.onMessage((message) => {
  switch (message.kind) {
    case "pages": {
      const svg = drawing(message.svg);
      if (!svg) return note("Couldn't draw the document.");
      pages.classList.remove("stale");
      pages.replaceChildren(svg);
      pages.title = message.document.slice(1);
      return;
    }
    case "stale":
      pages.classList.add("stale");
      pages.title = `${message.document.slice(1)} doesn't compile: this is from before.`;
      return;
    case "waiting":
      note(message.message);
      return;
  }
});

note("Starting Typst…");
