import { describe, expect, test } from "bun:test";
import {
  blanked,
  diagnosticsOf,
  documentFor,
  documentsOf,
  includesComputed,
  lineStarts,
  pathOf,
  pathsNamedIn,
  positionAt,
  referencesOf,
  uriOf,
} from "../plugins/typst/project";

const root = "file:///fixture-typst/";

describe("the Typst plugin's project", () => {
  test("paths are from the project root, URIs as Vienna writes them", () => {
    const uri = `${root}paper/a%20b.typ`;
    expect(pathOf(uri, root)).toBe("/paper/a b.typ");
    expect(uriOf("/paper/a b.typ", root)).toBe(uri);
    expect(pathOf("file:///elsewhere/a.typ", root)).toBeNull();
    // Not well formed: as written.
    expect(pathOf(`${root}100%.typ`, root)).toBe("/100%.typ");
  });

  test("references are read against the file's folder", () => {
    const text = [
      '#include "intro.typ"',
      '#import "../lib/defs.typ": *',
      '#import "/top.typ"',
      '#import "@preview/cetz:0.3.4"',
      '#image("fig.png")',
    ].join("\n");
    expect(referencesOf("/paper/main.typ", text)).toEqual([
      "/paper/intro.typ",
      "/lib/defs.typ",
      "/top.typ",
    ]);
  });

  test("an include is one wherever it is, and not in a comment", () => {
    const text = [
      '#{ include "a.typ" }',
      '#show: doc => include "b.typ"',
      '#let defs = { import "c.typ": x }',
      '// #include "old.typ"',
      '/* #include "older.typ" /* nested */ #include "oldest.typ" */',
      '```typ\n#include "shown.typ"\n```',
      '#my-include "not.typ"',
      'Chapters included: "x.typ"',
    ].join("\n");
    expect(referencesOf("/main.typ", text)).toEqual([
      "/a.typ",
      "/b.typ",
      "/c.typ",
    ]);
    // A computed name: every .typ file the text names may be included.
    expect(
      referencesOf(
        "/book/main.typ",
        '#for c in ("ch1.typ", "ch2.typ") { include c }',
      ),
    ).toEqual(["/book/ch1.typ", "/book/ch2.typ"]);
    const documents = documentsOf(
      new Map([
        ["/main.typ", '#{ include "ch1.typ" }'],
        ["/ch1.typ", "= One"],
      ]),
    );
    expect([...documents.keys()]).toEqual(["/main.typ"]);
  });

  test("comments and raw text are blanked, offsets kept", () => {
    const text =
      'a // b\n#("// c") `// d` https://x.org /* e\n/* f */ g */ h\n``` \n```';
    const out = blanked(text);
    expect(out.length).toBe(text.length);
    expect(out).toBe(
      'a     \n#("// c")        https://x.org     \n             h\n    \n   ',
    );
  });

  test("include and import count in code, not in markup", () => {
    // Prose: neither "include" nor a quoted name is code.
    expect(
      referencesOf(
        "/main.typ",
        '#include "a.typ"\nWe include a proof in "appendix.typ".',
      ),
    ).toEqual(["/a.typ"]);
    expect(
      referencesOf("/x.typ", 'This will include a note on "notes.typ".'),
    ).toEqual([]);
    // In code: a statement to its line's end, a block, a content block's
    // code, a call's arguments.
    const code = [
      '#show: doc => include "a.typ"',
      '#for c in xs {\n  include "b.typ"\n}',
      '#emph[#{ include "c.typ" } include "no.typ"]',
      '#f(include "d.typ") include "no2.typ"',
      '#let x = 1; include "no3.typ"',
    ].join("\n");
    expect(referencesOf("/m.typ", code)).toEqual([
      "/a.typ",
      "/b.typ",
      "/c.typ",
      "/d.typ",
    ]);
    expect(
      includesComputed('#for i in (1, 2) { include "ch" + str(i) }'),
    ).toBe(true);
    expect(includesComputed("As we include below.")).toBe(false);
    // A standalone document stays one; the root of a computed include is
    // the root, prose in a chapter naming it notwithstanding.
    const documents = documentsOf(
      new Map([
        ["/main.typ", '#for c in ("ch1.typ", "ch2.typ") { include c }'],
        ["/ch1.typ", 'As we include below, see "main.typ".'],
        ["/ch2.typ", "= Two"],
        ["/appendix.typ", '#set page(paper: "a4")'],
      ]),
    );
    expect([...documents.keys()]).toEqual(["/appendix.typ", "/main.typ"]);
  });

  test("a quotation mark in markup starts no string", () => {
    // A quotation wrapping to the next line: the comment and raw after
    // it are still blanked, the include after them still read.
    const text = [
      'He said "hello',
      'there." /* old',
      '#include "old.typ" */ ```',
      '#include "shown.typ"',
      "```",
      '#include "a.typ" // "',
      '#include "b.typ"',
    ].join("\n");
    expect(referencesOf("/m.typ", text)).toEqual(["/a.typ", "/b.typ"]);
    // In code and math, it does.
    expect(blanked('#let s = "// no" $ "/* no" $ x')).toBe(
      '#let s = "// no" $ "/* no" $ x',
    );
  });

  test("a link in markup is no comment", () => {
    const text = [
      "Docs at https://example.com/api/* here.",
      '#include "ch1.typ"',
      "See https://x.org//a (http://y.org/(b)) or file://no",
      '#include "ch2.typ"',
    ].join("\n");
    expect(referencesOf("/m.typ", text)).toEqual(["/ch1.typ", "/ch2.typ"]);
    expect(blanked(text).split("\n")[2]).toBe(
      "See https://x.org//a (http://y.org/(b)) or file:    ",
    );
  });

  test("if, for, while and context are one expression; prose follows", () => {
    // Each as Typst 0.15 reads it: what follows on the line is markup.
    for (const text of [
      '#if true [x] else [y] we include "b.typ" here',
      '#if true [x]\n\nelse [y] we include "b.typ"',
      '#if a [x] else if b [y] else [z] include "b.typ"',
      '#if f[a] == [a] [b] include "b.typ"',
      '#if x [a] elsewhere include "b.typ"',
      '#for x in (1, 2) {x} include "b.typ"',
      '#while false {} include "b.typ"',
      '#context [x] and we include "b.typ" here',
      '#context if a [x] else [y] include "b.typ"',
      // A parenthesis in prose opens no code.
      'Page #context counter(page).display() (draft\n\nThe old chapter was import "c.typ" style.',
    ])
      expect(referencesOf("/m.typ", text)).toEqual([]);
    // Their bodies are code still, the else's too.
    expect(
      referencesOf(
        "/m.typ",
        '#if a { include "a.typ" }\n// c\nelse { include "b.typ" }\n#context { include "c.typ" }',
      ),
    ).toEqual(["/a.typ", "/b.typ", "/c.typ"]);
  });

  test("a string in code runs over lines to its closing quote", () => {
    const text = '#{\n  let s = "one\n  two [x"\n  include "b.typ"\n}';
    expect(referencesOf("/m.typ", text)).toEqual(["/b.typ"]);
    expect(referencesOf("/m.typ", '$ "a\nb" $ #include "b.typ"')).toEqual([
      "/b.typ",
    ]);
  });

  test("include in a string is no computed include", () => {
    for (const text of [
      '#set document(title: "How we include things")\n#include "a.typ"\n#let x = "b.typ"',
      '#import "include/a.typ"\n#let x = "b.typ"',
      '#raw("include \\"b.typ\\"")',
    ]) {
      expect(includesComputed(text)).toBe(false);
      expect(referencesOf("/m.typ", text)).not.toContain("/b.typ");
    }
    expect(includesComputed('#include "ch" + "1.typ"')).toBe(true);
    expect(includesComputed('#{ include "a\nb" + x }')).toBe(true);
  });

  test("the scan is linear", () => {
    const line =
      'He said "so // and https://x.org/* #emph[a] $x$ #let y = (1) `r`\n';
    const big = line.repeat(Math.ceil((1 << 20) / line.length));
    const started = performance.now();
    blanked(big);
    referencesOf("/a.typ", big);
    blanked("(".repeat(1 << 20));
    blanked("#f(".repeat(1 << 18));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("files a text names are its literals that look like file names", () => {
    const text = [
      '#image("fig.png") #bibliography("../refs.bib")',
      '#read("/data/x.csv") #import "@preview/cetz:0.3.4"',
      '#link("https://example.org/a.html")[a] "no extension" #image("fig.png")',
      '#include "ch.typ" // #image("old.png")',
    ].join("\n");
    expect(pathsNamedIn("/paper/main.typ", text)).toEqual([
      "/paper/fig.png",
      "/refs.bib",
      "/data/x.csv",
      "/paper/ch.typ",
    ]);
  });

  test("a file the compiler couldn't have is said to be missing", () => {
    const out = diagnosticsOf(
      [
        {
          package: "",
          path: "/main.typ",
          severity: "error",
          range: "0:7-0:16",
          message:
            "failed to load file (access denied), hints: cannot read file outside of project root",
        },
      ],
      "/main.typ",
      () => '#image("gone.png")',
    );
    expect(out.get("/main.typ")?.[0]?.message).toBe(
      "There's no such file in the repository.",
    );
  });

  test("a file Vienna wouldn't give says why, at its name or a computed one", () => {
    const denied = (range: string) => ({
      package: "",
      path: "/paper/main.typ",
      severity: "error",
      range,
      message: "failed to load file (access denied)",
    });
    const text = '#image("big.png")\n#read("da" + "ta.txt")';
    const asked: Array<string | null> = [];
    const out = diagnosticsOf(
      [denied("0:7-0:16"), denied("1:6-1:21")],
      "/paper/main.typ",
      () => text,
      (path) => {
        asked.push(path);
        return path === "/paper/big.png"
          ? "big.png is too large."
          : undefined;
      },
    );
    expect(asked).toEqual(["/paper/big.png", null]);
    expect(out.get("/paper/main.typ")?.map((d) => d.message)).toEqual([
      "big.png is too large.",
      "There's no such file in the repository.",
    ]);
  });

  test("documents are the files nothing includes, with what they reach", () => {
    const texts = new Map([
      ["/paper/main.typ", '#include "intro.typ"\n#include "body.typ"'],
      ["/paper/intro.typ", "Hello."],
      ["/paper/body.typ", '#import "defs.typ": *'],
      ["/paper/defs.typ", "#let x = 1"],
      ["/notes.typ", "Alone."],
      // Two including each other, nothing including them: one document.
      ["/loop/a.typ", '#include "b.typ"'],
      ["/loop/b.typ", '#include "a.typ"'],
    ]);
    const documents = documentsOf(texts);
    expect([...documents.keys()]).toEqual([
      "/notes.typ",
      "/paper/main.typ",
      "/loop/a.typ",
    ]);
    expect([...(documents.get("/paper/main.typ") ?? [])].sort()).toEqual([
      "/paper/body.typ",
      "/paper/defs.typ",
      "/paper/intro.typ",
      "/paper/main.typ",
    ]);
    expect(documentFor(documents, "/paper/defs.typ")).toBe("/paper/main.typ");
    expect(documentFor(documents, "/loop/b.typ")).toBe("/loop/a.typ");
    expect(documentFor(documents, "/notes.typ")).toBe("/notes.typ");
    expect(documentFor(documents, null)).toBe("/notes.typ");
    expect(documentFor(new Map(), null)).toBeNull();
  });

  test("diagnostics come in LSP's terms, columns in UTF-16", () => {
    const texts = new Map([
      ["/main.typ", "= Title\n😀é #nope\n"],
      ["/other.typ", "fine"],
    ]);
    const out = diagnosticsOf(
      [
        {
          package: "",
          path: "/main.typ",
          severity: "error",
          // Characters: 😀 é and a space before #, "nope" from 4 to 8.
          range: "1:4-1:8",
          message: "unknown variable: nope",
        },
        // Where the error came through: left out.
        {
          package: "",
          path: "/main.typ",
          severity: "hint",
          range: "0:0-0:1",
          message: "import",
        },
        {
          package: "@preview/cetz:0.3.4",
          path: "/src/lib.typ",
          severity: "warning",
          range: "3:1-3:2",
          message: "deprecated",
        },
      ],
      "/main.typ",
      (path) => texts.get(path),
    );
    expect([...out.keys()]).toEqual(["/main.typ"]);
    const [error, warning] = out.get("/main.typ") ?? [];
    expect(error?.range).toEqual({
      start: { line: 1, character: 5 },
      end: { line: 1, character: 9 },
    });
    const line = texts.get("/main.typ")?.split("\n")[1] ?? "";
    expect(line.slice(5, 9)).toBe("nope");
    expect(error?.severity).toBe(1);
    expect(warning?.severity).toBe(2);
    expect(warning?.message).toBe(
      "In @preview/cetz:0.3.4/src/lib.typ: deprecated",
    );
    expect(warning?.range.start).toEqual({ line: 0, character: 0 });
  });

  test("Typst's lines are mapped onto the editor's", () => {
    const at = (text: string, range: string) =>
      diagnosticsOf(
        [
          {
            package: "",
            path: "/m.typ",
            severity: "error",
            range,
            message: "m",
          },
        ],
        "/m.typ",
        () => text,
      ).get("/m.typ")?.[0]?.range;
    // Typst breaks lines at a line separator, VT, FF and NEL; the editor
    // doesn't.
    for (const sep of ["\u2028", "\u2029", "\v", "\f", "\u0085"])
      expect(at(`a${sep}b #x\nc #y`, "1:2-1:4")).toEqual({
        start: { line: 0, character: 4 },
        end: { line: 0, character: 6 },
      });
    // Both break at CR LF, and a lone CR, once.
    expect(at("a\r\nb\rc #x", "2:2-2:4")).toEqual({
      start: { line: 2, character: 2 },
      end: { line: 2, character: 4 },
    });
    // Past the last line or a line's end: at the end.
    expect(at("a b\nc #x", "2:2-2:4")).toEqual({
      start: { line: 1, character: 4 },
      end: { line: 1, character: 4 },
    });
    expect(at("ab\nc", "0:1-0:9")?.end).toEqual({ line: 0, character: 2 });
  });

  test("offsets are positions by the lines' starts", () => {
    const text = "ab\r\ncd\re\nf";
    const starts = lineStarts(text);
    expect(starts).toEqual([0, 4, 7, 9]);
    expect(positionAt(starts, 0)).toEqual({ line: 0, character: 0 });
    expect(positionAt(starts, 5)).toEqual({ line: 1, character: 1 });
    expect(positionAt(starts, 9)).toEqual({ line: 3, character: 0 });
    expect(positionAt(starts, 10)).toEqual({ line: 3, character: 1 });
  });
});
