// Reading an .auf file's proof blocks, as far as Vienna's plugins need:
// each block's name and its proof lines, each line's label, statement
// (the math string), rule and references, and where it sits in the file.
// Aufbau's own grammar is docs/proof.md in the Aufbau repository:
//
//   proof-line ::= label ':' formula 'by' rule-application
//   rule-application ::= rule-name ('(' arg-bindings ')')? ('[' refs ']')?
//
// Comments (`--` outside math) are set aside; a line may run on over
// several lines of the file.

export interface AufLine {
  label: string;
  /** The statement's math, between its `$`s, as written. */
  math: string;
  /** The rule as cited, or "" if the line has none yet. */
  rule: string;
  /** Each reference as written: a label, `#1`, an inline application. */
  refs: string[];
  /** Lines of the file it spans, from 0. */
  first: number;
  last: number;
  /** Where its label starts. */
  column: number;
}

export interface AufBlock {
  /** The theorem's or lemma's name. */
  name: string;
  /** The header's first line, from 0. */
  header: number;
  /** The line of dashes under it. */
  underline: number;
  lines: AufLine[];
}

const UNDERLINE = /^\s*-{2,}\s*$/;
const LABELED = /^(\s*)([^\s:$[\](),#]+)\s*:(?!=)/;
/** Lines that end a proof line without being one. */
const ITEM = /^\s*(lemma\b|def\b|include\b|--\|)/;

/** A line with its `--` comment removed, unless the `--` is inside math. */
function withoutComment(line: string, inMath: boolean): [string, boolean] {
  let math = inMath;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "$") math = !math;
    else if (!math && c === "-" && line[i + 1] === "-")
      return [line.slice(0, i), math];
  }
  return [line, math];
}

/** Every proof block in `text`. */
export function aufBlocks(text: string): AufBlock[] {
  const lines = text.split("\n");
  const blocks: AufBlock[] = [];
  let block: AufBlock | null = null;
  let current: { line: AufLine; text: string } | null = null;
  const finish = () => {
    if (current && block)
      block.lines.push(readLine(current.line, current.text));
    current = null;
  };
  let inMath = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const [code, math] = withoutComment(raw, inMath);
    if (!inMath && raw.trim() && UNDERLINE.test(lines[i + 1] ?? "")) {
      // A header: a theorem's name, or the last line of a lemma's.
      finish();
      const name = headerName(lines, i);
      block = {
        name: name.name,
        header: name.line,
        underline: i + 1,
        lines: [],
      };
      blocks.push(block);
      i++;
      inMath = false;
      continue;
    }
    if (!inMath && ITEM.test(code)) {
      finish();
      if (/^\s*lemma\b/.test(code)) block = null;
      inMath = math;
      continue;
    }
    const labeled = inMath ? null : LABELED.exec(code);
    if (labeled && block) {
      finish();
      current = {
        line: {
          label: labeled[2] ?? "",
          math: "",
          rule: "",
          refs: [],
          first: i,
          last: i,
          column: (labeled[1] ?? "").length,
        },
        text: code.slice(labeled[0].length),
      };
    } else if (current && code.trim()) {
      current.line.last = i;
      current.text += `\n${code}`;
    }
    inMath = math;
  }
  finish();
  return blocks;
}

/** A block's name, from its header line (and a lemma's lines before it). */
function headerName(
  lines: string[],
  at: number,
): { name: string; line: number } {
  // A lemma's header may run over many lines, a hypothesis to a line
  // (Lean0's run past thirty): find where it starts.
  for (let i = at; i >= 0 && at - i < 1000; i--) {
    const lemma = /^\s*lemma\s+([^\s(:]+)/.exec(lines[i] ?? "");
    if (lemma) return { name: lemma[1] ?? "", line: i };
    const line = lines[i] ?? "";
    if (
      i < at &&
      (!line.trim() || UNDERLINE.test(line) || LABELED.test(line))
    )
      break;
  }
  return { name: (lines[at] ?? "").trim(), line: at };
}

/** Index of the bracket closing the one at `open`, skipping math. */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]" };
  const stack: string[] = [];
  let math = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "$") math = !math;
    if (math) continue;
    if (pairs[c]) stack.push(pairs[c] as string);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) return i;
    }
  }
  return text.length;
}

/** Split at commas outside brackets and math. */
export function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let math = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "$") math = !math;
    if (math) continue;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * The rules a line applies: its own, and those of the applications in its
 * references, however deep (`by a [b [c []], l1]`: a, b, c). A bare name
 * in the references is a line's label, whatever else has that name.
 */
export function rulesOf(line: AufLine): string[] {
  const rules = line.rule ? [line.rule] : [];
  for (const ref of line.refs) {
    if (!ref.includes("[") && !ref.includes("(")) continue;
    for (const match of ref
      .replace(/\$[^$]*\$/g, "$")
      .matchAll(/([^\s()[\],#$]+)\s*[([]/g))
      rules.push(match[1] as string);
  }
  return rules;
}

function readLine(line: AufLine, text: string): AufLine {
  const open = text.indexOf("$");
  const close = open < 0 ? -1 : text.indexOf("$", open + 1);
  if (open < 0 || close < 0) return line;
  const math = text.slice(open + 1, close);
  const rest = text.slice(close + 1);
  const by = /^\s*by\s+([^\s([\]]+)/.exec(rest);
  if (!by) return { ...line, math };
  let after = by[0].length;
  let tail = rest.slice(after);
  // Named bindings, `(a := $ … $)`, before the references.
  const paren = /^\s*\(/.exec(tail);
  if (paren) {
    const end = closing(rest, after + paren[0].length - 1);
    after = end + 1;
    tail = rest.slice(after);
  }
  const bracket = /^\s*\[/.exec(tail);
  let refs: string[] = [];
  if (bracket) {
    const start = after + bracket[0].length - 1;
    refs = splitTopLevel(rest.slice(start + 1, closing(rest, start)));
  }
  return { ...line, math, rule: by[1] ?? "", refs };
}
