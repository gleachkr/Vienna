import { describe, expect, test } from "bun:test";
import {
  parseSynctex,
  placeOf,
  sourceAt,
  tagsFromLog,
} from "../plugins/latex/synctex";

// 65781.76 sp to a point: these numbers are 72pt, 100pt, … in sp.
const pt = (n: number) => Math.round(n * 65781.76);

// A page as GlyphTeX writes it: tag 1 the document, 3 a section it inputs;
// blank `Input:` names; a page body (vbox) begun at the document's line 5.
const SYNCTEX = `SyncTeX Version:1
Input:1:
Input:2:
Input:3:
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
[1,5:${pt(72)},${pt(700)}:${pt(450)},${pt(628)},0
(1,7:${pt(72)},${pt(100)}:${pt(450)},${pt(8)},${pt(2)}
g1,7:${pt(80)},${pt(100)}
k1,8:${pt(300)},=:${pt(3)}
)
(3,2:${pt(72)},${pt(120)}:${pt(450)},${pt(8)},${pt(2)}
g3,2:${pt(90)},${pt(120)}
g3,4:${pt(400)},${pt(120)}
)
]
}1
Input:1:texput
`;

describe("SyncTeX", () => {
  const sync = parseSynctex(SYNCTEX);

  test("records in points, `=` the value before", () => {
    expect(sync.inputs).toBe(3);
    const records = sync.pages.get(1) ?? [];
    expect(records.map((r) => [r.kind, r.tag, r.line])).toEqual([
      ["[", 1, 5],
      ["(", 1, 7],
      ["g", 1, 7],
      ["k", 1, 8],
      ["(", 3, 2],
      ["g", 3, 2],
      ["g", 3, 4],
    ]);
    const kern = records[3];
    expect(Math.round(kern?.x ?? 0)).toBe(300);
    expect(Math.round(kern?.y ?? 0)).toBe(100);
  });

  test("tags named from the log, only files the engine has counting", () => {
    const log = `**main.tex
(main
LaTeX2e <2026-06-01> (article.cls
Document Class: article (size option) (see the manual)
(size10.clo)) (sections/one.tex (3.1.11a) Here.) (main.aux)`;
    const known = (n: string) =>
      ["article.cls", "size10.clo", "sections/one.tex", "main.aux"].includes(
        n,
      );
    expect(tagsFromLog(log, 5, "main.tex", known)).toEqual(
      new Map([
        [1, "main.tex"],
        [2, "article.cls"],
        [3, "size10.clo"],
        [4, "sections/one.tex"],
        [5, "main.aux"],
      ]),
    );
    // Not as many as there are tags: none named but the document.
    expect(tagsFromLog(log, 7, "main.tex", known)).toBeNull();
  });

  test("tags named from the log: ./, spaces, parentheses, lines broken at 79", () => {
    const long = `chapters/${"x".repeat(60)}/and-a-long-file-name.tex`;
    const line = `(${long}) (./sections/two.tex) (my file.tex) (par(en).tex)`;
    // TeX breaks its log's lines at 79 columns.
    const broken = (line.match(/.{1,79}/g) ?? []).join("\n");
    const log = `**main.tex\n(./main.tex\n${broken}\n(main.aux (chap.aux))`;
    const files = [long, "sections/two.tex", "my file.tex", "par(en).tex"];
    const known = (n: string) => files.includes(n) || n.endsWith(".aux");
    expect([
      ...(tagsFromLog(log, 7, "main.tex", known)?.values() ?? []),
    ]).toEqual(["main.tex", ...files, "main.aux", "chap.aux"]);
  });

  test("a place's source: the line of the text there, in the line it's in", () => {
    const ours = () => true;
    // A word's line is that of the space or kern after it: before 80 is
    // line 7's; between 80 and 300, line 8's.
    expect(sourceAt(sync, 1, 75, 99, ours)).toEqual({ tag: 1, line: 7 });
    expect(sourceAt(sync, 1, 85, 99, ours)).toEqual({ tag: 1, line: 8 });
    expect(sourceAt(sync, 1, 290, 99, ours)).toEqual({ tag: 1, line: 8 });
    expect(sourceAt(sync, 1, 380, 119, ours)).toEqual({ tag: 3, line: 4 });
    // Between lines of text: the nearest.
    expect(sourceAt(sync, 1, 95, 105, ours)?.tag).toBe(1);
    // Only tags wanted.
    expect(sourceAt(sync, 1, 75, 99, (t) => t === 3)?.tag).toBe(3);
    expect(sourceAt(sync, 2, 85, 99, ours)).toBeNull();
  });

  test("a line's place: its text's box, not the page body it begins", () => {
    const mark = placeOf(sync, new Set([3]), 2);
    expect(mark?.page).toBe(1);
    expect(Math.round(mark?.x ?? 0)).toBe(72);
    expect(Math.round(mark?.y ?? 0)).toBe(112);
    expect(Math.round(mark?.width ?? 0)).toBe(450);
    expect(Math.round(mark?.height ?? 0)).toBe(10);
    // A line with no records of its own: the nearest that has some.
    expect(placeOf(sync, new Set([3]), 3)?.page).toBe(1);
    expect(placeOf(sync, new Set([2]), 1)).toBeNull();
  });
});
