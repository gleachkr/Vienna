// SyncTeX, between the source and the PDF: which line made what's at a
// place on a page, and where on which page a line's text went.
//
// The engine writes `<job>.synctex.gz`: each file TeX read gets a tag,
// and each box, glue, kern and the like on a page is recorded with its
// tag and line and where it is. Its `Input:` lines should name each tag's
// file, but glyphtex-engine 0.1.7's are blank. So tags are named from the
// log instead: TeX tags a file each time it starts reading one, and each
// time writes `(` and the file's name to the log; other text in the log
// has parentheses too, so only names of files the engine has count (or
// wrote: `\include`'s .aux files). A name may have spaces or parentheses
// in it, and TeX breaks the log's lines at 79 columns, in names too. If
// that count isn't the number of tags, only the document (tag 1) is named.
//
// Positions are in scaled points from the page's top-left corner, TeX's
// 1in margin included: divided by 65781.76 they're PDF points (bp), as a
// PDF viewer has them.

/** Scaled points in a PDF point (big point). */
const SP_PER_BP = 65781.76;

export interface Record {
  /** `(` hbox, `[` vbox, `h`/`v` void boxes, `x` `k` `g` `$` `r` points. */
  kind: string;
  tag: number;
  line: number;
  /** In PDF points, from the page's top-left; `y` is the baseline. */
  x: number;
  y: number;
  /**
   * Boxes' and rules' width, height above and depth below the baseline;
   * a kern's width, from `x`.
   */
  width: number;
  height: number;
  depth: number;
}

export interface Synctex {
  /** Records by page, from 1. */
  pages: Map<number, Record[]>;
  /** The number of tags, `Input:` lines. */
  inputs: number;
  /** Tags named: the engine's name for each file (`sections/intro.tex`). */
  names: Map<number, string>;
}

// A kern has its width only; boxes and rules, width, height and depth.
const RECORD =
  /^([[(hvxkg$r])(\d+),(\d+):(-?\d+|=),(-?\d+|=)(?::(-?\d+|=)(?:,(-?\d+|=),(-?\d+|=))?)?/;

export function parseSynctex(text: string): Synctex {
  const pages = new Map<number, Record[]>();
  const inputs = new Set<number>();
  let page: Record[] | null = null;
  let unit = 1;
  let xOffset = 0;
  let yOffset = 0;
  const last = [0, 0, 0, 0, 0];
  for (const line of text.split("\n")) {
    const c = line[0];
    if (c === "{") {
      page = [];
      pages.set(Number(line.slice(1)), page);
      continue;
    }
    if (c === "}") {
      page = null;
      continue;
    }
    if (line.startsWith("Input:")) {
      inputs.add(Number(line.split(":")[1]));
      continue;
    }
    if (line.startsWith("Unit:")) unit = Number(line.slice(5)) || 1;
    else if (line.startsWith("X Offset:"))
      xOffset = Number(line.slice(9)) || 0;
    else if (line.startsWith("Y Offset:"))
      yOffset = Number(line.slice(9)) || 0;
    if (!page) continue;
    const m = RECORD.exec(line);
    if (!m) continue;
    // `=`: the same as the record before's.
    const n = [4, 5, 6, 7, 8].map((g, k) => {
      const raw = m[g];
      if (raw === undefined) return 0;
      const value = raw === "=" ? (last[k] as number) : Number(raw);
      last[k] = value;
      return value;
    }) as [number, number, number, number, number];
    const bp = (sp: number) => (sp * unit) / SP_PER_BP;
    page.push({
      kind: m[1] as string,
      tag: Number(m[2]),
      line: Number(m[3]),
      x: bp(n[0] + xOffset),
      y: bp(n[1] + yOffset),
      width: bp(n[2]),
      height: bp(n[3]),
      depth: bp(n[4]),
    });
  }
  return { pages, inputs: inputs.size, names: new Map() };
}

/**
 * Name the tags from the log: the files TeX started reading, in order, as
 * `(name` among the log's parentheses, counting only names `known` (files
 * the engine has) and the document's own, first. Null unless as many as
 * there are tags.
 */
export function tagsFromLog(
  log: string,
  inputs: number,
  document: string,
  known: (name: string) => boolean,
): Map<number, string> | null {
  const text = joinLog(log);
  const names: string[] = [];
  const root = document.replace(/\.tex$/, "");
  const first = (name: string) => name === root || name === document;
  for (let at = text.indexOf("("); at >= 0; at = text.indexOf("(", at + 1)) {
    const found = nameAt(text, at + 1, names.length ? known : first);
    if (!found) continue;
    names.push(names.length ? found.name : document);
    at = found.end - 1;
  }
  if (names.length !== inputs) return null;
  return new Map(names.map((name, i) => [i + 1, name]));
}

/** How far a name is looked for: its length, spaces, and `)`s in it. */
const NAME_LENGTH = 255;
const NAME_SPACES = 4;
const NAME_CLOSES = 2;

/**
 * The first name `wanted` at `from`, to a space, a `)` or the line's end
 * (a name may have either in it: the first, so as not to run on into the
 * next); `./` before it, or quotes around it, left off. Looked for only so
 * far (a few spaces or parentheses into it), as a long line (a message
 * TeX broke, joined) has many a `(`.
 */
function nameAt(
  text: string,
  from: number,
  wanted: (name: string) => boolean,
): { name: string; end: number } | null {
  let start = from;
  const quoted = text[start] === '"';
  if (quoted) start++;
  while (text.startsWith("./", start)) start += 2;
  const last = Math.min(text.length, start + NAME_LENGTH);
  let spaces = 0;
  let closes = 0;
  // Parentheses in it, open: not the `)` that ends something it's in.
  let depth = 0;
  for (let end = start; end <= last; end++) {
    const c = end < text.length ? text[end] : "\n";
    if (c === "\n" || c === " " || c === ")" || end === last) {
      const name = text.slice(
        start,
        quoted && text[end - 1] === '"' ? end - 1 : end,
      );
      if (name && depth >= 0 && wanted(name)) return { name, end };
      if (c === "\n" || end === last) return null;
      if (c === " " && ++spaces > NAME_SPACES) return null;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (++closes > NAME_CLOSES) return null;
    }
  }
  return null;
}

/** TeX's log with the lines it broke at 79 columns joined again. */
export function joinLog(log: string): string {
  return log.replace(/^(.{79})\n/gm, "$1");
}

/** What's at a place on a page: the tag and line that made it. */
export function sourceAt(
  sync: Synctex,
  page: number,
  x: number,
  y: number,
  wanted: (tag: number) => boolean,
): { tag: number; line: number } | null {
  const records = (sync.pages.get(page) ?? []).filter((r) => wanted(r.tag));
  if (!records.length) return null;
  // The smallest line of text (an hbox) the place is in, if any: then the
  // record in it nearest across, for the line of what's there.
  const boxes = records.filter(
    (r) =>
      (r.kind === "(" || r.kind === "h") &&
      r.x <= x &&
      x <= r.x + r.width &&
      r.y - r.height <= y &&
      y <= r.y + r.depth,
  );
  boxes.sort(
    (a, b) => a.width * (a.height + a.depth) - b.width * (b.height + b.depth),
  );
  const box = boxes[0];
  if (box) {
    const inside = records.filter(
      (r) =>
        r.kind !== "(" &&
        r.kind !== "[" &&
        r.x >= box.x &&
        r.x <= box.x + box.width &&
        r.y >= box.y - box.height &&
        r.y <= box.y + box.depth,
    );
    // A word has no record of its own; the space or kern after it does,
    // where the word ends: so the first record at or after the place.
    const after = inside
      .filter((r) => r.x >= x)
      .reduce<Record | null>(
        (best, r) => (!best || r.x < best.x ? r : best),
        null,
      );
    const nearest = inside.reduce<Record | null>(
      (best, r) =>
        !best || Math.abs(r.x - x) < Math.abs(best.x - x) ? r : best,
      null,
    );
    const hit = after ?? nearest ?? box;
    return { tag: hit.tag, line: hit.line };
  }
  // Else the nearest record: by height first, then across.
  let best: Record | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (const r of records) {
    const s = Math.abs(r.y - y) * 4 + Math.abs(r.x - x);
    if (s < score) {
      score = s;
      best = r;
    }
  }
  return best ? { tag: best.tag, line: best.line } : null;
}

export interface Mark {
  page: number;
  /** In PDF points, from the page's top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a line of a file went: the first page with records of it (or, if
 * none, of the nearest line that has some), and the box around them there.
 */
export function placeOf(
  sync: Synctex,
  tags: ReadonlySet<number>,
  line: number,
): Mark | null {
  let bestLine = -1;
  for (const records of sync.pages.values())
    for (const r of records)
      if (
        tags.has(r.tag) &&
        r.line > 0 &&
        (bestLine < 0 || Math.abs(r.line - line) < Math.abs(bestLine - line))
      )
        bestLine = r.line;
  if (bestLine < 0) return null;
  for (const [page, records] of [...sync.pages].sort((a, b) => a[0] - b[0])) {
    const found = records.find((r) => tags.has(r.tag) && r.line === bestLine);
    if (!found) continue;
    // The first time the file was read, if it was read more than once.
    const tag = found.tag;
    const all = records.filter((r) => r.tag === tag && r.line === bestLine);
    // Not the vertical boxes a line may begin (a page's body, a minipage):
    // its lines of text and what's in them, if it has any.
    const flat = all.filter((r) => r.kind !== "[" && r.kind !== "v");
    const mine = flat.length ? flat : all;
    // Boxes give the extent; points (glue, kerns) a line's height about
    // them. A typeset line's words have no records, only the space between
    // them: so where no other source line's records come before (or after)
    // in the typeset line, the mark runs to its start (or end).
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    const lines = records.filter((r) => r.kind === "(" && r.width > 0);
    for (const r of mine) {
      const boxed = r.kind !== "k" && (r.width > 0 || r.height > 0);
      let from = r.x;
      let to = r.x + (boxed ? r.width : 0);
      const typeset = lines
        .filter(
          (b) =>
            b.x <= r.x &&
            r.x <= b.x + b.width &&
            b.y - b.height <= r.y &&
            r.y <= b.y + b.depth,
        )
        .sort((a, b) => a.width - b.width)[0];
      if (typeset && !boxed) {
        // Not boxes (the typeset line itself), nor what's at its edges
        // (the kern and glue ending a paragraph): no text of their own.
        const end = typeset.x + typeset.width;
        const others = records.filter(
          (o) =>
            o.kind !== "(" &&
            o.kind !== "[" &&
            o.y === typeset.y &&
            o.x > typeset.x + 0.5 &&
            o.x < end - 0.5 &&
            !(o.tag === tag && o.line === bestLine),
        );
        // Else from where the text before it ends: a kern's end, or the
        // space's start, its width unknown.
        const before = others.filter((o) => o.x < r.x);
        from = before.length
          ? Math.max(
              ...before.map((o) => o.x + (o.kind === "k" ? o.width : 0)),
            )
          : typeset.x;
        if (!others.some((o) => o.x > r.x)) to = typeset.x + typeset.width;
      }
      left = Math.min(left, from);
      right = Math.max(right, to);
      top = Math.min(top, r.y - (boxed ? r.height : 8));
      bottom = Math.max(bottom, r.y + (boxed ? r.depth : 2));
    }
    return {
      page,
      x: left,
      y: top,
      width: Math.max(right - left, 4),
      height: Math.max(bottom - top, 4),
    };
  }
  return null;
}
