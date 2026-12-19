import { describe, expect, test } from "bun:test";
import {
  diagnosticsOf,
  documentFor,
  documentsOf,
  engineName,
  inputsOf,
  neededOf,
  pathOf,
  projectPath,
  rootProblem,
  rootsOf,
  type TexDiagnostic,
  uriOf,
  wantedOf,
} from "../plugins/latex/project";

const root = "file:///r/";

describe("the LaTeX plugin's project", () => {
  test("paths are the project's, and back to URIs", () => {
    expect(pathOf("file:///r/paper/My%20Paper.tex", root)).toBe(
      "paper/My Paper.tex",
    );
    expect(pathOf("file:///elsewhere/a.tex", root)).toBeNull();
    expect(uriOf("paper/My Paper.tex", root)).toBe(
      "file:///r/paper/My%20Paper.tex",
    );
  });

  test("a document is a .tex file with a \\documentclass, not in a comment", () => {
    const texts = new Map([
      [
        "paper/main.tex",
        "\\documentclass[11pt]{article}\n\\input{sections/one}",
      ],
      ["paper/sections/one.tex", "\\input{two}\n% \\documentclass{article}"],
      ["paper/two.tex", "Two."],
      ["paper/sections/two.tex", "Not this one."],
      ["notes.tex", "Just notes."],
    ]);
    const documents = documentsOf(texts);
    expect([...documents.keys()]).toEqual(["paper/main.tex"]);
    // Inputs are read against the document's folder, wherever written.
    expect([...(documents.get("paper/main.tex") ?? [])]).toEqual([
      "paper/main.tex",
      "paper/sections/one.tex",
      "paper/two.tex",
    ]);
  });

  test("inputs: \\input, \\include, \\subfile, with or without .tex", () => {
    expect(
      inputsOf(
        "\\input{a}\\include{b.tex}\n\\subfile{c/d}\n% \\input{e}\n\\input{../up}",
        "paper/",
      ),
    ).toEqual(["paper/a.tex", "paper/b.tex", "paper/c/d.tex", "up.tex"]);
    // Out of the project: nothing.
    expect(inputsOf("\\input{../../x}", "paper/")).toEqual([]);
    // Out of the document's folder, in the project: read.
    const texts = new Map([
      ["paper/main.tex", "\\documentclass{article}\\input{../shared/macros}"],
      ["shared/macros.tex", "\\newcommand{\\x}{x}"],
    ]);
    expect([...(documentsOf(texts).get("paper/main.tex") ?? [])]).toEqual([
      "paper/main.tex",
      "shared/macros.tex",
    ]);
  });

  test("a root comment names a file's document", () => {
    const texts = new Map([
      ["paper/main.tex", "\\documentclass{book}\n\\input{chapters/one}"],
      [
        "slides/talk.tex",
        "\\documentclass{beamer}\n\\input{../paper/chapters/one}",
      ],
      // Input by both; its comment says the paper.
      ["paper/chapters/one.tex", "% !TeX root = ../main.tex\nOne."],
      // Input by neither, a document of the subfiles kind: the paper's.
      [
        "paper/chapters/two.tex",
        "%!TEX root=../main\n\\documentclass[../main.tex]{subfiles}\n\\input{figs}",
      ],
      ["paper/figs.tex", "Figures."],
      ["paper/chapters/three.tex", "% !TeX root = ../nowhere.tex\nThree."],
      ["paper/chapters/four.tex", "% !TeX root = ../figs.tex\nFour."],
    ]);
    const roots = rootsOf(texts);
    expect([...roots]).toEqual([
      ["paper/chapters/one.tex", "paper/main.tex"],
      ["paper/chapters/two.tex", "paper/main.tex"],
    ]);
    const documents = documentsOf(texts, roots);
    // two.tex, with its \\documentclass, isn't a document of its own.
    expect([...documents.keys()]).toEqual([
      "paper/main.tex",
      "slides/talk.tex",
    ]);
    // two.tex and what it inputs (against the document's folder) are the paper's.
    expect([...(documents.get("paper/main.tex") ?? [])].sort()).toEqual([
      "paper/chapters/one.tex",
      "paper/chapters/two.tex",
      "paper/figs.tex",
      "paper/main.tex",
    ]);
    // one.tex is input by both: shown with the paper it names.
    expect(documentFor(documents, "paper/chapters/one.tex", roots)).toBe(
      "paper/main.tex",
    );
    expect(
      [...documents].filter(([, r]) => r.has("paper/chapters/one.tex"))
        .length,
    ).toBe(2);
    // A comment naming no file, or no document: said so, on the name.
    const problem = (path: string) =>
      rootProblem(path, texts.get(path) as string, texts);
    expect(problem("paper/chapters/three.tex")).toMatchObject({
      message: "There's no ../nowhere.tex in the project.",
    });
    const four = problem("paper/chapters/four.tex");
    expect(four?.message).toBe(
      "../figs.tex isn't a document: it has no \\documentclass.",
    );
    expect(
      texts.get("paper/chapters/four.tex")?.slice(four?.from, four?.to),
    ).toBe("../figs.tex");
    expect(problem("paper/chapters/one.tex")).toBeNull();
  });

  test("the document shown is the one reaching the caret's file", () => {
    const documents = new Map([
      ["a/main.tex", new Set(["a/main.tex", "a/one.tex"])],
      ["b/main.tex", new Set(["b/main.tex"])],
    ]);
    expect(documentFor(documents, "a/one.tex")).toBe("a/main.tex");
    expect(documentFor(documents, "notes.tex")).toBeNull();
    const one = new Map([["main.tex", new Set(["main.tex"])]]);
    expect(documentFor(one, "notes.tex")).toBe("main.tex");
  });

  test("the engine names a document's files against its folder", () => {
    expect(engineName("paper/main.tex", "paper/sections/one.tex")).toBe(
      "sections/one.tex",
    );
    // Outside the document's folder: by `..`, as TeX would read them.
    expect(engineName("paper/main.tex", "shared/macros.tex")).toBe(
      "../shared/macros.tex",
    );
    expect(engineName("a/b/main.tex", "a/c/d.tex")).toBe("../c/d.tex");
    expect(engineName("paper/main.tex", "paper/main.tex")).toBe("main.tex");
    expect(engineName("paper/main.tex", "notes.tex")).toBe("../notes.tex");
    expect(engineName("main.tex", "x/y.png")).toBe("x/y.png");
    expect(projectPath("paper/main.tex", "./figure.png")).toBe(
      "paper/figure.png",
    );
    expect(projectPath("paper/main.tex", "../shared/macros.tex")).toBe(
      "shared/macros.tex",
    );
  });

  test("of the files missed, the names tried first, and \\input's .tex", () => {
    // As the engine reports them, for the fixture's paper.
    const missing = [
      "chapter",
      "chapter.tex",
      "cmmi10",
      "cmmi10.ofm",
      "figure.bb",
      "figure.png",
      "figure.png.tex",
      "figure.png.AI.tex",
      "hyperref.cfg",
      "hyperref.cfg.sty",
      "hyperref.cfg.tex",
      "lmroman10-bold",
      "lmroman10-bold.pfb",
      "lmroman10-bold/rsrc.ttf",
      "lmroman10-bold:0-0-GID",
      "main.aux",
      "main.bbl",
    ];
    expect(wantedOf(missing)).toEqual([
      "chapter.tex",
      "figure.bb",
      "figure.png",
      "hyperref.cfg",
    ]);
  });

  test("what to fetch is what TeX said it needed, not every file it tried", () => {
    const said = (message: string): TexDiagnostic => ({
      severity: "error",
      file: null,
      line: 4,
      message,
      package: null,
    });
    expect(
      neededOf([
        said("LaTeX Error: File `bussproofs.sty' not found."),
        said(
          "Font \\stmary=stmary10 at 10.0pt not loadable: Metric (TFM) file not found.",
        ),
        {
          ...said(
            "Font shape `U/stmry/m/n' undefined(Font) using `U/cmr/m/n' instead.",
          ),
          severity: "warning",
        },
        said("Undefined control sequence."),
        // XeTeX's wording, broken at 79 columns; and NFSS's font names.
        said(
          "Font \\x=cmbsy5 at 5.0pt not loadable: Metric (TFM) file or install\ned font not found.",
        ),
        said(
          "Font T1/cmr/bx/n/10=ecbx1000 at 10.0pt not loadable: Metric (TFM) file or installed font not found.",
        ),
        // The project's own file, missing: not TeX Live's to give.
        said("LaTeX Error: File `chapter3.tex' not found."),
        { ...said("File `pgfmanual.tex' not found."), file: "pgf.sty" },
      ]),
    ).toEqual([
      "bussproofs.sty",
      "stmary10.tfm",
      "ustmry.fd",
      "cmbsy5.tfm",
      "ecbx1000.tfm",
      "pgfmanual.tex",
    ]);
    // Font shapes substituted, which only the log says.
    expect(
      neededOf(
        [],
        "LaTeX Font Warning: Font shape `U/stmry/m/n' undefined\n(Font)              using `U/cmr/m/n' instead on input line 5.",
      ),
    ).toEqual(["ustmry.fd"]);
  });

  test("diagnostics go on their files' lines; others on the document", () => {
    const texts = new Map([
      [
        "paper/main.tex",
        "\\documentclass{article}\n\\begin{document}\n  \\ref{x}\n",
      ],
      ["paper/sections/one.tex", "One\n\\nope\n"],
    ]);
    const said = (d: Partial<TexDiagnostic>): TexDiagnostic => ({
      severity: "error",
      file: null,
      line: null,
      message: "m",
      package: null,
      ...d,
    });
    const out = diagnosticsOf(
      [
        said({
          file: "sections/one.tex",
          line: 2,
          message: "Undefined control sequence.",
        }),
        said({
          severity: "warning",
          line: 3,
          message: "Reference `x' undefined.",
        }),
        said({ message: "xdvipdfmx failed." }),
        said({ file: "hyperref.sty", line: 120, message: "Bad option." }),
        said({
          severity: "warning",
          file: "hyperref.sty",
          line: 9,
          message: "Quiet.",
        }),
        said({ severity: "info", line: 1, message: "Overfull \\hbox." }),
      ],
      "paper/main.tex",
      (p) => texts.get(p),
    );
    expect(out.get("paper/sections/one.tex")).toEqual([
      {
        range: {
          start: { line: 1, character: 0 },
          end: { line: 1, character: 5 },
        },
        severity: 1,
        source: "LaTeX",
        message: "Undefined control sequence.",
      },
    ]);
    const main = out.get("paper/main.tex") ?? [];
    expect(
      main.map((d) => [
        d.range.start.line,
        d.range.start.character,
        d.severity,
        d.message,
      ]),
    ).toEqual([
      [2, 2, 2, "Reference `x' undefined."],
      [0, 0, 1, "xdvipdfmx failed."],
      [0, 0, 1, "hyperref.sty: Bad option."],
    ]);
  });
});
