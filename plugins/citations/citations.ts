// Which proof lines cite which. A proof block is a header (a theorem's
// or lemma's name) over a line of dashes, then proof lines, each starting
// `label:` on a fresh line, maybe running on over further lines. Its last
// line proves the theorem; any other that no line of the block cites
// does nothing. This reads the text as Aufbau's docs describe it
// (docs/proof.md), roughly: comments and math strings are set aside, and a
// citation is any token of a justification that is a label of the block.

export interface ProofLine {
  label: string;
  /** Lines of the file it spans, from 0, first and last. */
  first: number;
  last: number;
  /** Labels it cites. */
  cites: Set<string>;
}

const UNDERLINE = /^\s*-{2,}\s*$/;
const LABELED = /^\s*([^\s:$[\](),]+)\s*:/;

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

/** Every proof block's lines. */
export function proofBlocks(text: string): ProofLine[][] {
  const lines = text.split("\n");
  const blocks: ProofLine[][] = [];
  let block: ProofLine[] | null = null;
  let current: { line: ProofLine; text: string } | null = null;
  const finish = () => {
    if (current && block) {
      current.line.cites = citations(current.text);
      block.push(current.line);
    }
    current = null;
  };
  let inMath = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    // A header: a name over dashes. It ends the block before it.
    if (!inMath && UNDERLINE.test(lines[i + 1] ?? "") && raw.trim()) {
      finish();
      if (block?.length) blocks.push(block);
      block = [];
      i++;
      continue;
    }
    const [code, math] = withoutComment(raw, inMath);
    const labeled = inMath ? null : LABELED.exec(code);
    if (labeled && block) {
      finish();
      current = {
        line: {
          label: labeled[1] ?? "",
          first: i,
          last: i,
          cites: new Set(),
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
  if (block?.length) blocks.push(block);
  return blocks;
}

/** The tokens of a line's justification: after its statement, math removed. */
function citations(text: string): Set<string> {
  const outside = text.replace(/\$[^$]*\$/g, " ");
  const by = /\bby\b/.exec(outside);
  const justification = by ? outside.slice(by.index + 2) : "";
  return new Set(justification.match(/[^\s[\](),:=]+/g) ?? []);
}

/** The lines of each block that no other line cites, the last aside. */
export function uncited(text: string): ProofLine[] {
  const out: ProofLine[] = [];
  for (const block of proofBlocks(text)) {
    const cited = new Set<string>();
    for (const line of block)
      for (const token of line.cites)
        if (token !== line.label) cited.add(token);
    for (const line of block.slice(0, -1))
      if (!cited.has(line.label)) out.push(line);
  }
  return out;
}

/** A proof line, with what it cites in its block and what cites it. */
export interface Citations {
  line: ProofLine;
  /** The block's lines it cites, in order. */
  cites: ProofLine[];
  /** The block's lines that cite it, in order. */
  citedBy: ProofLine[];
  /** Whether it's the block's last line, the one proving the theorem. */
  last: boolean;
}

/** The citations of the proof line on file line `at` (from 0), if any. */
export function citationsAt(text: string, at: number): Citations | null {
  for (const block of proofBlocks(text)) {
    const line = block.find((l) => l.first <= at && at <= l.last);
    if (!line) continue;
    return {
      line,
      cites: block.filter((l) => l !== line && line.cites.has(l.label)),
      citedBy: block.filter((l) => l !== line && l.cites.has(line.label)),
      last: line === block[block.length - 1],
    };
  }
  return null;
}
