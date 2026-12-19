import { describe, expect, test } from "bun:test";
import { readBib } from "../plugins/latex/bib";
import {
  completion,
  definition,
  hover,
  Index,
  prepareRename,
  references,
  rename,
  symbols,
  TOKEN_TYPES,
  tokens,
} from "../plugins/latex/features";
import { Lines, scan } from "../plugins/latex/scan";

const MAIN = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{lemma}{Lemma}
\newcommand{\nat}{\mathbb{N}}
\begin{document}
\section{Intro}\label{sec:intro}
See Lemma~\ref{lem:chain} and \cite[p.~2]{leibniz, frege}. % a comment
\input{sections/two}
\section*{Close, with $x$ and \emph{emphasis}}
\begin{lemma}[Chains]\label{lem:chain}
$\nat$ is closed.
\end{lemma}
\bibliography{refs}
\end{document}
`;
const TWO = String.raw`\subsection{Two}
As in Section~\ref{sec:intro}, and \cref{lem:chain,sec:intro}.
\begin{verbatim}
\ref{not:this} % nor this
\end{verbatim}
`;
const BIB = `@book{leibniz,
  author = {Gottfried Wilhelm Leibniz},
  title = "Discourse on {M}etaphysics",
  year = 1686,
}
@string{fr = "Frege"}
@article{frege, author = fr # { Gottlob}, title={Begriffsschrift}, year={1879}}
`;

const root = "file:///r/";
const files = new Map([
  ["paper/main.tex", MAIN],
  ["paper/sections/two.tex", TWO],
  ["paper/refs.bib", BIB],
]);
const index = new Index(() => files);

/** The position of the `n`th `needle` in a file, `offset` into it. */
function where(path: string, needle: string, offset = 0, n = 0) {
  const text = files.get(path) as string;
  let at = -1;
  for (let k = 0; k <= n; k++) at = text.indexOf(needle, at + 1);
  if (at < 0) throw new Error(`no ${needle} in ${path}`);
  return new Lines(text).position(at + offset);
}

describe("a LaTeX file, scanned", () => {
  const s = scan(MAIN);
  test("sections, labels, references, citations, inputs, definitions", () => {
    expect(s.sections.map((x) => [x.command, x.level, x.title])).toEqual([
      ["section", 2, "Intro"],
      ["section*", 2, "Close, with $x$ and \\emph{emphasis}"],
    ]);
    expect(s.labels.map((l) => l.name)).toEqual(["sec:intro", "lem:chain"]);
    expect(s.refs.map((r) => [r.command, r.name])).toEqual([
      ["ref", "lem:chain"],
    ]);
    expect(s.cites.map((c) => c.name)).toEqual(["leibniz", "frege"]);
    expect(MAIN.slice(s.cites[1]?.from, s.cites[1]?.to)).toBe("frege");
    expect(s.inputs.map((i) => i.name)).toEqual(["sections/two"]);
    expect(s.bibliographies.map((b) => b.name)).toEqual(["refs"]);
    expect(s.commands.map((c) => c.name)).toEqual(["nat"]);
    expect(s.theorems.map((t) => t.name)).toEqual(["lemma"]);
    expect(s.environments.map((e) => [e.name, e.title ?? null])).toEqual([
      ["document", null],
      ["lemma", "Chains"],
    ]);
  });

  test("a verbatim body, and comments, aren't read as LaTeX", () => {
    const t = scan(TWO);
    expect(t.refs.map((r) => r.name)).toEqual([
      "sec:intro",
      "lem:chain",
      "sec:intro",
    ]);
    expect(t.tokens.some((k) => k.type === "string")).toBe(true);
  });

  test("tokens: in order, apart, on one line each", () => {
    const kinds = (type: string) =>
      s.tokens
        .filter((t) => t.type === type)
        .map((t) => MAIN.slice(t.from, t.to));
    // Math in a heading is heading too; braces are syntax.
    expect(kinds("heading")).toEqual(["Intro", "Close, with ", "x", " and "]);
    expect(kinds("emph")).toEqual(["emphasis"]);
    expect(kinds("comment")).toEqual(["% a comment"]);
    expect(kinds("label")).toEqual(["sec:intro", "lem:chain"]);
    expect(kinds("keyword")).toContain("lemma");
    for (let n = 1; n < s.tokens.length; n++)
      expect((s.tokens[n - 1]?.to ?? 0) <= (s.tokens[n]?.from ?? 0)).toBe(
        true,
      );
    for (const t of s.tokens)
      expect(MAIN.slice(t.from, t.to)).not.toContain("\n");
  });
});

describe("a .bib file, read", () => {
  test("entries, their fields as text; @string skipped", () => {
    const { entries } = readBib(BIB);
    expect(
      entries.map((e) => [e.type, e.name, e.fields.title, e.fields.year]),
    ).toEqual([
      ["book", "leibniz", "Discourse on Metaphysics", "1686"],
      ["article", "frege", "Begriffsschrift", "1879"],
    ]);
    expect(BIB.slice(entries[1]?.from, entries[1]?.to)).toBe("frege");
  });
});

describe("the LaTeX features", () => {
  test("a \\ref goes to its \\label, in another file of the document", () => {
    expect(
      definition(
        index,
        root,
        "paper/sections/two.tex",
        where("paper/sections/two.tex", "sec:intro", 2),
      ),
    ).toEqual([
      {
        uri: "file:///r/paper/main.tex",
        range: {
          start: { line: 5, character: 22 },
          end: { line: 5, character: 31 },
        },
      },
    ]);
  });

  test("a citation goes to its .bib entry; an input to its file", () => {
    const [entry] =
      definition(
        index,
        root,
        "paper/main.tex",
        where("paper/main.tex", "frege"),
      ) ?? [];
    expect(entry?.uri).toBe("file:///r/paper/refs.bib");
    const [input] =
      definition(
        index,
        root,
        "paper/main.tex",
        where("paper/main.tex", "sections/two", 3),
      ) ?? [];
    expect(input?.uri).toBe("file:///r/paper/sections/two.tex");
  });

  test("a label's references, across the document", () => {
    const found = references(
      index,
      root,
      "paper/main.tex",
      where("paper/main.tex", "lem:chain"),
      false,
    );
    expect(
      found?.map((l) => [l.uri.slice(root.length), l.range.start.line]),
    ).toEqual([
      ["paper/main.tex", 6],
      ["paper/sections/two.tex", 1],
    ]);
  });

  test("a label renamed, with its references", () => {
    const at = where("paper/sections/two.tex", "lem:chain");
    expect(prepareRename(index, "paper/sections/two.tex", at)).not.toBeNull();
    const edit = rename(
      index,
      root,
      "paper/sections/two.tex",
      at,
      "lem:links",
    );
    expect(
      Object.fromEntries(
        Object.entries(edit?.changes ?? {}).map(([u, e]) => [
          u.slice(root.length),
          e.length,
        ]),
      ),
    ).toEqual({
      "paper/main.tex": 2,
      "paper/sections/two.tex": 1,
    });
    expect(() =>
      rename(index, root, "paper/sections/two.tex", at, "two words"),
    ).toThrow("can't be a label");
  });

  test("completion: labels in \\ref, keys in \\cite, environments, commands", () => {
    const at = (line: string) => {
      const texts = new Map(files);
      texts.set("paper/x.tex", line);
      const i = new Index(() => texts);
      // Not in the document: its own labels only, and every .bib file.
      return completion(i, "paper/x.tex", {
        line: 0,
        character: line.length,
      });
    };
    const two = new Map(files);
    two.set("paper/sections/two.tex", `${TWO}\\eqref{le`);
    const labels = completion(
      new Index(() => two),
      "paper/sections/two.tex",
      { line: 5, character: 10 },
    );
    expect(labels?.items.map((i) => i.label)).toEqual([
      "sec:intro",
      "lem:chain",
    ]);
    expect(labels?.items[1]?.detail).toBe(
      "lemma (Chains) in Close, with $x$ and \\emph{emphasis}",
    );
    const keys = at("\\citep[see][]{leibniz, fr");
    expect(keys?.items.map((i) => i.label)).toEqual(["leibniz", "frege"]);
    expect(keys?.items[1]?.textEdit).toMatchObject({ newText: "frege" });
    expect(at("\\begin{ali")?.items.some((i) => i.label === "align")).toBe(
      true,
    );
    expect(at("text \\empha")?.items.some((i) => i.label === "\\emph")).toBe(
      true,
    );
    expect(at("plain text")).toBeNull();
  });

  test("a file naming its document in a comment shares its labels", () => {
    const texts = new Map(files);
    // Not input by main.tex: its root comment makes it the paper's.
    texts.set(
      "paper/notes.tex",
      "% !TeX root = main.tex\nSee \\ref{lem:chain}.",
    );
    const i = new Index(() => texts);
    const [label] =
      definition(i, root, "paper/notes.tex", { line: 1, character: 10 }) ??
      [];
    expect(label?.uri).toBe("file:///r/paper/main.tex");
    // And the comment's name goes to the document.
    const [document] =
      definition(i, root, "paper/notes.tex", { line: 0, character: 16 }) ??
      [];
    expect(document?.uri).toBe("file:///r/paper/main.tex");
  });

  test("hover: a citation's entry, a reference's label", () => {
    const cite = hover(
      index,
      "paper/main.tex",
      where("paper/main.tex", "leibniz"),
    );
    expect(cite?.contents).toEqual({
      kind: "markdown",
      value:
        "**Discourse on Metaphysics**\n\nGottfried Wilhelm Leibniz (1686)",
    });
    const ref = hover(
      index,
      "paper/main.tex",
      where("paper/main.tex", "lem:chain"),
    );
    expect((ref?.contents as { value: string }).value).toContain(
      "lemma (Chains)",
    );
  });

  test("the outline: sections, and theorems in them", () => {
    const out = symbols(index, "paper/main.tex") ?? [];
    expect(
      out.map((s) => [
        s.name,
        s.detail,
        (s.children ?? []).map((c) => [c.name, c.detail]),
      ]),
    ).toEqual([
      ["Intro", "section", []],
      [
        "Close, with $x$ and \\emph{emphasis}",
        "section",
        [["Chains", "lemma"]],
      ],
    ]);
  });

  test("highlighting, in .tex and .bib files", () => {
    const tex = tokens(index, "paper/main.tex")?.data ?? [];
    expect(tex.length % 5).toBe(0);
    // The first: \documentclass, a macro, at 0:0.
    expect(tex.slice(0, 4)).toEqual([0, 0, 14, TOKEN_TYPES.indexOf("macro")]);
    const bib = tokens(index, "paper/refs.bib")?.data ?? [];
    expect(bib.slice(0, 4)).toEqual([
      0,
      0,
      5,
      TOKEN_TYPES.indexOf("keyword"),
    ]);
  });
});

/** An index of one file, `a.tex` (and `refs.bib`, if given). */
function alone(tex: string, bib?: string) {
  const texts = new Map([["a.tex", tex]]);
  if (bib !== undefined) texts.set("refs.bib", bib);
  return new Index(() => texts);
}

describe("as it's typed, and other awkward LaTeX", () => {
  test("a backslash ending the file: highlighted, not hung", () => {
    for (const text of ["Hello \\", "\\renewcommand\\", "\\newcommand{\\"]) {
      const data = tokens(alone(text), "a.tex")?.data ?? [];
      expect(data.length % 5).toBe(0);
      // The last token ends within the text.
      const last = data.slice(-5);
      expect((last[1] ?? 0) + (last[2] ?? 0)).toBeLessThanOrEqual(
        text.length,
      );
    }
  });

  test("the outline: a theorem's label, found among many fast", () => {
    const block = (n: number) =>
      `\\section{S${n}}\\label{s:${n}}\n\\begin{theorem}[T${n}]\\label{t:${n}}\nx\n\\end{theorem}\n\\begin{equation}\\label{e:${n}}x\\end{equation}\n`;
    const text = `\\documentclass{article}\n\\begin{document}\n${Array.from({ length: 4000 }, (_, n) => block(n)).join("")}\\end{document}\n`;
    const i = alone(text);
    const started = performance.now();
    const out = symbols(i, "a.tex") ?? [];
    expect(performance.now() - started).toBeLessThan(200);
    expect(out[1]?.children?.[0]?.name).toBe("T1");
  });
  test("a group left open ends at the line (a key's) or the paragraph", () => {
    for (const typing of ["\\ref{", "\\label{", "\\cite{", "\\begin{eq"]) {
      const s = scan(`${typing}\n\\section{B}\\label{b}\n\\section{C}\n`);
      expect(s.sections.map((x) => x.title)).toEqual(["B", "C"]);
      expect(s.labels.map((l) => l.name)).toEqual(["b"]);
      expect(s.refs).toEqual([]);
    }
    // Still being typed: what's typed is the name.
    expect(scan("\\ref{sec:a\nmore").refs.map((r) => r.name)).toEqual([
      "sec:a",
    ]);
    // A list carried on by a comma (a comment after it) is read whole.
    expect(scan("\\cite{a,% first\n  b}").cites.map((c) => c.name)).toEqual([
      "a",
      "b",
    ]);
    // A heading's runs on over a line, not over a paragraph.
    const s = scan("\\section{Long\ntitle}\n\\emph{open\n\n\\label{x}");
    expect(s.sections.map((x) => x.title)).toEqual(["Long title"]);
    expect(s.labels.map((l) => l.name)).toEqual(["x"]);
  });

  test("a name with a space in it isn't renamed", () => {
    const i = alone("\\label{a b}\\ref{a b}");
    expect(prepareRename(i, "a.tex", { line: 0, character: 8 })).toBeNull();
    expect(
      rename(i, root, "a.tex", { line: 0, character: 8 }, "c"),
    ).toBeNull();
  });

  test("a token over lines is cut into a token a line", () => {
    const text = "\\begin{comment}\nline one\r\nline two\n\\end{comment}\n";
    const data = tokens(alone(text), "a.tex")?.data ?? [];
    const comments = [];
    for (let n = 0; n < data.length; n += 5)
      if (data[n + 3] === TOKEN_TYPES.indexOf("comment"))
        comments.push(data.slice(n, n + 3));
    // [line delta, start, length]: the \r left out.
    expect(comments).toEqual([
      [1, 0, 8],
      [1, 0, 8],
    ]);
  });

  test("\\verb, URLs and verbatim environments are read as they are", () => {
    const s = scan(String.raw`\verb|\section{no}| \verb*+%+ \ref{a}
\url{http://x.org/a%20b} \href{http://y.org/%7E}{see \ref{b}}
\begin{lstlisting}[language=C]
printf("%d"); \label{no}
\end{lstlisting}
\begin{minted}[linenos]{python}
\section{no}
\end{minted}
\begin{Verbatim*}
\label{no}
\end{Verbatim*}
\label{yes}`);
    expect(s.sections).toEqual([]);
    expect(s.refs.map((r) => r.name)).toEqual(["a", "b"]);
    expect(s.labels.map((l) => l.name)).toEqual(["yes"]);
    expect(s.tokens.some((t) => t.type === "comment")).toBe(false);
    expect(s.environments.map((e) => e.name)).toEqual([
      "lstlisting",
      "minted",
      "Verbatim*",
    ]);
  });

  test("\\hyperref's label is a reference; \\crefrange's two", () => {
    const text = "\\label{a}\\label{b}\\hyperref[a]{see}\\crefrange{a}{b}";
    expect(scan(text).refs.map((r) => [r.command, r.name])).toEqual([
      ["hyperref", "a"],
      ["crefrange", "a"],
      ["crefrange", "b"],
    ]);
    const edit = rename(
      alone(text),
      root,
      "a.tex",
      { line: 0, character: 7 },
      "c",
    );
    expect(edit?.changes?.["file:///r/a.tex"]?.length).toBe(3);
    const done = completion(alone("\\label{a}\\hyperref["), "a.tex", {
      line: 0,
      character: 19,
    });
    expect(done?.items.map((i) => i.label)).toEqual(["a"]);
  });

  test("a label's context: the theorem it's in, titled; a figure, not", () => {
    const text = String.raw`\section{One}
\begin{figure}[htbp]\label{fig}\end{figure}
\begin{lemma}[Zorn]\begin{equation}\label{eq}\end{equation}\label{lem}\end{lemma}
\section{Two}\label{two}
\ref{`;
    const done = completion(alone(text), "a.tex", { line: 4, character: 5 });
    expect(done?.items.map((i) => [i.label, i.detail])).toEqual([
      ["fig", "figure in One"],
      ["eq", "equation in One"],
      ["lem", "lemma (Zorn) in One"],
      ["two", "in Two"],
    ]);
  });

  test("a definition's body isn't the document's", () => {
    const s = scan(String.raw`\newcommand{\thm}[1]{\section{#1}\label{sec:#1}}
\def\x#1{\label{x:#1}}
\newenvironment{box}[1][x]{\begin{center}}{\end{center}}
\section{Real}`);
    expect(s.sections.map((x) => x.title)).toEqual(["Real"]);
    expect(s.labels).toEqual([]);
    expect(s.environments).toEqual([]);
    expect(s.commands.map((c) => c.name)).toEqual(["thm", "x"]);
  });

  test("completion: not after `\\\\`; what's typed of a key replaced", () => {
    const i = alone("a \\\\");
    expect(completion(i, "a.tex", { line: 0, character: 4 })).toBeNull();
    expect(
      completion(alone("a \\\\\\emp"), "a.tex", { line: 0, character: 8 })
        ?.items.length,
    ).toBeGreaterThan(0);
    // Not what follows the cursor: the editor matches that too, so
    // `\cite{abc|text}` would offer nothing.
    const bib = "@book{abcdef, title={T}}";
    const done = completion(alone("\\cite{abcdef}", bib), "a.tex", {
      line: 0,
      character: 9,
    });
    expect(done?.items[0]?.textEdit).toEqual({
      range: {
        start: { line: 0, character: 6 },
        end: { line: 0, character: 9 },
      },
      newText: "abcdef",
    });
  });

  test("CRLF: a comment without its \\r; past a line's end is its end", () => {
    const text = "% hi\r\nab\r\ncd";
    expect(scan(text).tokens).toEqual([{ from: 0, to: 4, type: "comment" }]);
    const lines = new Lines(text);
    expect(lines.offset({ line: 1, character: 99 })).toBe(8);
    expect(lines.offset({ line: 2, character: 99 })).toBe(12);
  });

  test("the outline: each section up to the next at its level or above", () => {
    const text =
      "\\section{A}\n\\subsection{B}\n\\subsection{C}\n\\section{D}\n";
    const out = symbols(alone(text), "a.tex") ?? [];
    expect(
      out.map((s) => [
        s.name,
        s.range.end.line,
        (s.children ?? []).map((c) => [c.name, c.range.end.line]),
      ]),
    ).toEqual([
      [
        "A",
        3,
        [
          ["B", 2],
          ["C", 3],
        ],
      ],
      ["D", 4, []],
    ]);
  });
});

describe("a .bib file, read, awkward", () => {
  test("parentheses, an entry without fields, biblatex's field names", () => {
    const { entries } = readBib(`@article(k1, year = 2020)
@misc{k2}
@book{k3, author+an = {1=highlight}, 1bad = {x}, date:short = 2001, title = {T}}
@string(s = "a@b{c")
@misc{k4, title={U}}`);
    expect(entries.map((e) => [e.name, e.fields])).toEqual([
      ["k1", { year: "2020" }],
      ["k2", {}],
      [
        "k3",
        { "author+an": "1=highlight", "date:short": "2001", title: "T" },
      ],
      ["k4", { title: "U" }],
    ]);
  });
});
