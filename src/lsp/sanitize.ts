// A plugin's documentation (a hover, say) comes as Markdown, which
// CodeMirror's client renders to HTML in Vienna's own page; Markdown may
// carry any HTML. A plugin is untrusted (it runs sandboxed), so what it
// renders is cut down to text formatting: the elements Markdown makes,
// without attributes but a link's address (web links only) and classes
// (a code block's highlighting). Anything else is dropped, its text kept
// unless it is a script, a style or the like.

/** Elements kept, as Markdown renders them. */
const KEPT = new Set([
  "A",
  "B",
  "BLOCKQUOTE",
  "BR",
  "CODE",
  "DEL",
  "EM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HR",
  "I",
  "LI",
  "OL",
  "P",
  "PRE",
  "S",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "TABLE",
  "TBODY",
  "TD",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

/** Elements dropped with what they hold. */
const DROPPED = new Set([
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "NOSCRIPT",
  "SVG",
  "MATH",
  "TEXTAREA",
  "SELECT",
]);

function clean(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      child.remove();
      continue;
    }
    const element = child as Element;
    const tag = element.tagName.toUpperCase();
    if (DROPPED.has(tag)) {
      element.remove();
      continue;
    }
    clean(element);
    if (!KEPT.has(tag)) {
      element.replaceWith(...element.childNodes);
      continue;
    }
    for (const { name, value } of [...element.attributes]) {
      const keep =
        (tag === "A" && name === "href" && /^https?:\/\//i.test(value)) ||
        name === "class";
      if (!keep) element.removeAttribute(name);
    }
    if (tag === "A") {
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer");
    }
  }
}

/** A plugin's rendered documentation, safe to put in Vienna's page. */
export function sanitizeHTML(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  clean(template.content);
  const out = document.createElement("div");
  out.append(template.content);
  return out.innerHTML;
}
