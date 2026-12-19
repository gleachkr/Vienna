// Citing the project's theorems from Typst: the package `@vienna/project`,
// which the plugin gives the compiler (as shadows: no repository file),
// with the theorems as they stand in data.json, read from the .mm0 and
// .auf files and Aufbau's reports by the Blueprint plugin's reader.
//
//   #import "@vienna/project:0.1.0": theorem, thm, status-marks
//   #theorem("add_comm")   a block: kind, name (a link), its `--|` text,
//                          a mark for how it stands, the statement shown
//   #thm("add_comm")       inline: the name, a link, and the mark
//   #status-marks(false)   no marks (a final copy)
//   #theorem-layout("list") how theorems are laid out from here: "rule"
//                          (premises over a line over the conclusion, the
//                          default), "list", "inline", or a function;
//                          `#theorem(name, layout: …)` for one
//
// A name is a theorem's, lemma's or definition's, or `file.mm0#name` where
// names repeat. Statements are shown as their theories display them, with
// their binders' book letters (display.ts); what @aufbau/syntax doesn't
// read (a lemma, a theory it can't take) is turned into Typst math token
// by token: symbols as written, term names upright, variables italic.

import type * as lsp from "vscode-languageserver-protocol";
import type { Blueprint, BlueprintNode, Notation } from "../blueprint/graph";
import { nameMath, type Shown, symbolMath, wordMath } from "./display";
import { codeOf, lineStarts, positionAt } from "./project";

/** Where the package lives in the compiler's file system. */
export const PACKAGE_DIR = "/@memory/vienna/project/0.1.0";

/** What the package says of a theorem (data.json). */
export interface CitedTheorem {
  id: string;
  name: string;
  kind: "Theorem" | "Lemma" | "Definition";
  /** How it stands; null when unchecked, and for definitions. */
  status: "proved" | "rests" | "open" | "failing" | "missing" | null;
  doc: string | null;
  /** Its premises and conclusion as Typst math. */
  premises: string[];
  conclusion: string | null;
  /** `vienna:` and its id: a click on it in the preview shows it. */
  link: string;
}

/**
 * Both records have no prototype: a theorem may be named `toString` or
 * `__proto__`.
 */
export interface Citations {
  theorems: Record<string, CitedTheorem>;
  /** Each name, to the ids of what has it. */
  names: Record<string, string[]>;
}

/** A statement's tokens: split at spaces, and at delimiters. */
function tokensOf(math: string, delimiters: string): string[] {
  const out: string[] = [];
  let word = "";
  for (const c of math) {
    if (/\s/.test(c) || delimiters.includes(c)) {
      if (word) out.push(word);
      word = "";
      if (!/\s/.test(c)) out.push(c);
    } else word += c;
  }
  if (word) out.push(word);
  return out;
}

/** One token as Typst math. */
function piece(token: string, notation: Notation): string {
  if (/^\p{L}[\p{L}\p{N}_']*$/u.test(token))
    return notation.tokens.has(token)
      ? wordMath(token, "term")
      : nameMath(token, "variable");
  return symbolMath(token);
}

/**
 * A statement as Typst math. An empty context before the turnstile
 * (`_ ⊢ …`, as the Carnap theories write it) is left out.
 */
export function typstMath(math: string, notation: Notation): string {
  const tokens = tokensOf(math, notation.delimiters);
  if (tokens[0] === "_" && tokens[1] === "⊢") tokens.shift();
  return spaced(tokens, notation);
}

const wordlike = (token: string) => /^[\p{L}\p{N}]/u.test(token);

/**
 * Tokens as Typst math, joined. Typst sets letters side by side with no
 * space between (`k a b` is "kab"), so a variable or number next to
 * another gets a thin space; a term's name spaces itself, as `op` does.
 */
function spaced(tokens: readonly string[], notation: Notation): string {
  let out = "";
  tokens.forEach((token, i) => {
    const before = tokens[i - 1];
    if (i > 0)
      out +=
        before !== undefined &&
        wordlike(before) &&
        wordlike(token) &&
        !notation.tokens.has(before)
          ? " thin "
          : " ";
    out += piece(token, notation);
  });
  return out;
}

const KINDS = {
  theorem: "Theorem",
  lemma: "Lemma",
  definition: "Definition",
} as const;

/**
 * What the package says of the project's theorems now; `shown`, a
 * statement as its theory displays it, where there's that.
 */
export function citationsOf(
  print: Blueprint,
  notationFor: (node: BlueprintNode) => Notation,
  shown: (node: BlueprintNode) => Shown | null = () => null,
): Citations {
  const theorems: Record<string, CitedTheorem> = Object.create(null);
  const names: Record<string, string[]> = Object.create(null);
  for (const node of print.nodes) {
    const notation = notationFor(node);
    const math = (m: string) => typstMath(m, notation);
    const definition = node.kind === "definition";
    const displayed = node.kind === "lemma" ? null : shown(node);
    const conclusion = displayed
      ? displayed.conclusion
      : node.statement
        ? definition
          ? `${spaced([node.name, ...(node.params ?? [])], {
              ...notation,
              tokens: new Set([...notation.tokens, node.name]),
            })} := ${math(node.statement)}`
          : math(node.statement)
        : null;
    theorems[node.id] = {
      id: node.id,
      name: node.name,
      kind: KINDS[node.kind],
      status:
        definition || node.status === "unchecked"
          ? null
          : node.status === "proved" && !node.complete
            ? "rests"
            : node.status,
      doc: node.doc?.replace(/\s+/g, " ").trim() || null,
      premises: displayed ? displayed.premises : node.hypotheses.map(math),
      conclusion,
      link: `vienna:${encodeURIComponent(node.id)}`,
    };
    const ids = names[node.name] ?? [];
    ids.push(node.id);
    names[node.name] = ids;
  }
  return { theorems, names };
}

/** The package's manifest. */
export const MANIFEST = `[package]
name = "project"
version = "0.1.0"
entrypoint = "lib.typ"
`;

/** The package's code. */
export const LIBRARY = `// @vienna/project: the project's theorems, for Typst documents. Vienna's
// Typst plugin gives it, and data.json with the theorems as they stand;
// it isn't a file of the repository.

#let _data = json("data.json")
#let _marks = state("vienna-status-marks", true)

/// Whether theorems are marked with how they stand: on unless turned off.
#let status-marks(on) = _marks.update(on)

#let _find(name) = {
  if name in _data.theorems {
    _data.theorems.at(name)
  } else {
    let ids = _data.names.at(name, default: ())
    if ids.len() == 1 { _data.theorems.at(ids.first()) } else { none }
  }
}

#let _colors = (
  proved: rgb("#2f7a4a"),
  rests: rgb("#2f7a4a"),
  open: rgb("#a07a14"),
  failing: rgb("#b3412f"),
  missing: luma(140),
)

#let _mark(t) = context {
  if t.status != none and _marks.get() {
    let color = _colors.at(t.status)
    let filled = t.status in ("proved", "open", "failing")
    h(0.3em)
    box(baseline: -0.12em, circle(
      radius: 0.22em,
      fill: if filled { color } else { none },
      stroke: 0.7pt + color,
    ))
  }
}

#let _unknown(name) = text(fill: rgb("#b3412f"), raw(name + "?"))

// Layouts: each takes the premises and the conclusion (content: math,
// set in display style) and lays the statement out.

// Items in rows, each row as many as fit the width, gap between: the rows
// and the widest one's width. Measured as one row first, since most fit.
#let _rows(items, width, gap) = {
  let one = measure(items.join(h(gap))).width
  if one <= width { return ((items,), one) }
  let rows = ()
  let row = ()
  let used = 0pt
  let widest = 0pt
  for item in items {
    let w = measure(item).width
    if row.len() > 0 and used + gap + w > width {
      rows.push(row)
      widest = calc.max(widest, used)
      row = (item,)
      used = w
    } else {
      used += if row.len() > 0 { gap + w } else { w }
      row.push(item)
    }
  }
  if row.len() > 0 { rows.push(row) }
  (rows, calc.max(widest, used))
}

/// Premises over a line over the conclusion, as an inference rule: the
/// premises in as many rows as the width needs; scaled down to fit if a
/// formula alone is wider than the page, but no further than 60%, below
/// which it couldn't be read: a wider one runs over.
#let _rule(premises, conclusion) = layout(size => {
  let below = measure(conclusion).width
  let (body, wide) = if premises.len() == 0 { (conclusion, below) } else {
    let gap = 2em.to-absolute()
    let (rows, above) = _rows(premises, size.width, gap)
    let width = calc.max(above, below)
    let rule = grid(
      columns: 1,
      align: center,
      row-gutter: 0.45em,
      grid(
        columns: 1,
        align: center,
        row-gutter: 0.7em,
        ..rows.map(row => row.join(h(gap))),
      ),
      line(length: width, stroke: 0.5pt),
      conclusion,
    )
    (rule, width)
  }
  align(center, if wide > size.width {
    let ratio = calc.max(size.width / wide, 0.6) * 100%
    scale(x: ratio, y: ratio, reflow: true, body)
  } else { body })
})

/// The premises numbered, then the conclusion.
#let _list(premises, conclusion) = {
  if premises.len() > 0 {
    [Given:]
    enum(..premises)
    [Then:]
  }
  align(center, conclusion)
}

/// The premises in a paragraph, then the conclusion after an arrow.
#let _inline(premises, conclusion) = align(center, {
  if premises.len() > 0 {
    premises.join([, ])
    [ #h(0.4em)$==>$#h(0.4em) ]
  }
  conclusion
})

#let _layouts = (rule: _rule, list: _list, inline: _inline)
#let _layout = state("vienna-theorem-layout", "rule")

/// How theorems are laid out from here on: "rule" (the default), "list",
/// "inline", or a function taking the premises (an array) and the
/// conclusion, both content, to content.
#let theorem-layout(layout) = _layout.update(layout)

#let _statement(t, layout) = context {
  let chosen = if layout == auto { _layout.get() } else { layout }
  let lay = if type(chosen) == str {
    let known = _layouts.at(chosen, default: none)
    if known == none {
      panic("No theorem layout " + chosen + ": rule, list or inline, or a function.")
    }
    known
  } else { chosen }
  let shown(m) = math.equation(block: false, math.display(eval(m, mode: "math")))
  lay(
    t.premises.map(shown),
    if t.conclusion == none { [] } else { shown(t.conclusion) },
  )
}

/// A theorem of the project, stated: its kind and name (a link to it in
/// Vienna), its description, how it stands, and its statement, laid out
/// by layout (auto: as theorem-layout last set, else "rule").
#let theorem(name, layout: auto) = {
  let t = _find(name)
  if t == none { _unknown(name) } else {
    block(width: 100%, breakable: false, above: 1.2em, below: 1.2em, {
      strong(t.kind)
      [ (#link(t.link, raw(t.name))).]
      if t.doc != none { [ #emph(t.doc)] }
      _mark(t)
      block(width: 100%, above: 0.9em, _statement(t, layout))
    })
  }
}

/// A theorem of the project, named in the text: a link to it in Vienna.
#let thm(name) = {
  let t = _find(name)
  if t == none { _unknown(name) } else {
    link(t.link, raw(t.name))
    _mark(t)
  }
}
`;

/** A function's name: not the end of another (`my-thm`). */
const NAME = String.raw`(?<![\p{L}\p{N}_-])`;
const CITATION = new RegExp(
  String.raw`${NAME}(theorem|thm)\(\s*"([^"\n]*)"`,
  "gu",
);
const SET_LAYOUT = new RegExp(
  String.raw`${NAME}theorem-layout\(\s*"([^"\n]*)"`,
  "gu",
);
/**
 * What a theorem's `layout:` is read among: strings (skipped whole, to
 * their line's end at most), parentheses, `theorem(` and `layout: "…"`.
 */
const CALLS = new RegExp(
  String.raw`(${NAME}layout:\s*"([^"\n]*)")|(${NAME}theorem\()|"(?:[^"\\\n]|\\.)*"?|[()]`,
  "gu",
);
const LAYOUTS = ["rule", "list", "inline"];

/**
 * The layouts `theorem(…)` calls name, by where the name starts: each
 * `layout:` whose innermost call is a `theorem(`, read in one pass.
 */
function theoremLayouts(code: string): Array<{ name: string; from: number }> {
  const out: Array<{ name: string; from: number }> = [];
  /** The calls open, innermost last: whether each is a theorem's. */
  const open: boolean[] = [];
  for (const m of code.matchAll(CALLS)) {
    const [token, layout, name, theorem] = m;
    if (layout && name !== undefined) {
      if (open[open.length - 1])
        out.push({
          name,
          from: (m.index ?? 0) + token.length - name.length - 1,
        });
    } else if (theorem) open.push(true);
    else if (token === "(") open.push(false);
    else if (token === ")") open.pop();
  }
  return out;
}

/**
 * Problems with the names a .typ file cites (if it imports the package):
 * none such, or more than one, at the name; and layouts there are none
 * of, in `theorem-layout(…)` or a `theorem(…)`'s `layout:`. Only code is
 * read: not comments, raw text or markup.
 */
export function citationProblems(
  text: string,
  citations: Citations,
): lsp.Diagnostic[] {
  const code = codeOf(text);
  if (!code.includes("@vienna/project")) return [];
  const out: lsp.Diagnostic[] = [];
  let starts: number[] | undefined;
  const range = (from: number, length: number): lsp.Range => {
    starts ??= lineStarts(text);
    return {
      start: positionAt(starts, from),
      end: positionAt(starts, from + length),
    };
  };
  // Where the name a match ends with (quoted) starts.
  const at = (m: RegExpMatchArray, name: string) =>
    (m.index ?? 0) + m[0].length - name.length - 1;
  // A layout named that there's none of.
  const layouts: Array<{ name: string; from: number }> = [];
  for (const m of code.matchAll(SET_LAYOUT)) {
    const name = m[1] as string;
    layouts.push({ name, from: at(m, name) });
  }
  layouts.push(...theoremLayouts(code));
  layouts.sort((a, b) => a.from - b.from);
  for (const { name, from } of layouts)
    if (!LAYOUTS.includes(name))
      out.push({
        range: range(from, name.length),
        severity: 1,
        source: "Typst",
        message: `There's no theorem layout ${name}: rule, list or inline, or a function.`,
      });
  for (const m of code.matchAll(CITATION)) {
    const name = m[2] as string;
    if (Object.hasOwn(citations.theorems, name)) continue;
    const ids = Object.hasOwn(citations.names, name)
      ? (citations.names[name] ?? [])
      : [];
    if (ids.length === 1) continue;
    out.push({
      range: range(at(m, name), name.length),
      severity: 1,
      source: "Typst",
      message: ids.length
        ? `${name} names ${ids.length} theorems: write one of ${ids.join(", ")}.`
        : `There's no theorem ${name} in the project.`,
    });
  }
  return out;
}
