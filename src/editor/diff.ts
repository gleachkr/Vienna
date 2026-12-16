// Which lines differ from the repository's version of a file, for the
// change markers in the gutter. Lines are compared whole. Common lines at the
// start and end are trimmed first; the middle is aligned with Myers' diff,
// whose cost grows with how much changed rather than with the file's size.
// Past a very large difference, the middle is marked changed throughout.

export type LineChange = "added" | "changed";

export interface LineDiff {
  /** Changes by 0-based line number in the current text. */
  lines: Map<number, LineChange>;
  /** 0-based current lines with deleted base lines just above them. */
  deletedAbove: Set<number>;
  /** Base lines were deleted after the current text's last line. */
  deletedAtEnd: boolean;
}

/** The most lines added and removed that are aligned (memory grows as its square). */
const MAX_EDITS = 2000;

export function diffLines(
  base: readonly string[],
  current: readonly string[],
): LineDiff {
  const result: LineDiff = {
    lines: new Map(),
    deletedAbove: new Set(),
    deletedAtEnd: false,
  };
  let start = 0;
  while (
    start < base.length &&
    start < current.length &&
    base[start] === current[start]
  )
    start++;
  let endBase = base.length;
  let endCurrent = current.length;
  while (
    endBase > start &&
    endCurrent > start &&
    base[endBase - 1] === current[endCurrent - 1]
  ) {
    endBase--;
    endCurrent--;
  }
  const a = base.slice(start, endBase);
  const b = current.slice(start, endCurrent);

  // One run of base lines `deleted` replaced by current lines [from, to).
  const run = (deleted: number, from: number, to: number) => {
    if (to > from) {
      const kind: LineChange = deleted > 0 ? "changed" : "added";
      for (let line = from; line < to; line++) result.lines.set(line, kind);
    } else if (deleted > 0) {
      if (from < current.length) result.deletedAbove.add(from);
      else result.deletedAtEnd = true;
    }
  };

  const ops = a.length && b.length ? editScript(a, b) : null;
  if (!ops) {
    run(a.length, start, start + b.length);
    return result;
  }
  let j = 0;
  let deleted = 0;
  let runStart = 0;
  for (const op of ops) {
    if (op === KEEP) {
      run(deleted, start + runStart, start + j);
      deleted = 0;
      j++;
      runStart = j;
    } else if (op === INSERT) j++;
    else deleted++;
  }
  run(deleted, start + runStart, start + j);
  return result;
}

const KEEP = 0;
const INSERT = 1;
const DELETE = 2;

/**
 * The shortest edit turning `a` into `b`, line by line (Myers, 1986), or
 * null if it would take more than MAX_EDITS insertions and deletions.
 */
function editScript(
  a: readonly string[],
  b: readonly string[],
): number[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  // v[k + max + 1]: the furthest x reached on diagonal k = x - y.
  const v = new Int32Array(2 * max + 3);
  const at = (k: number) => k + max + 1;
  // Each round's v (diagonals -d-1 .. d+1), for walking back.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(at(-d - 1), at(d + 1) + 1));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d ||
        (k !== d && (v[at(k - 1)] as number) < (v[at(k + 1)] as number))
          ? (v[at(k + 1)] as number)
          : (v[at(k - 1)] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[at(k)] = x;
      if (x >= n && y >= m) return walkBack(trace, n, m);
    }
  }
  return null;
}

function walkBack(trace: Int32Array[], n: number, m: number): number[] {
  const ops: number[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const before = trace[d] as Int32Array;
    // `before` holds diagonals -d-1 .. d+1.
    const get = (k: number) => before[k + d + 1] as number;
    const k = x - y;
    const down = k === -d || (k !== d && get(k - 1) < get(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    // Back along the snake to just after this round's one edit.
    const midX = down ? prevX : prevX + 1;
    while (x > midX) {
      ops.push(KEEP);
      x--;
      y--;
    }
    ops.push(down ? INSERT : DELETE);
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push(KEEP);
    x--;
    y--;
  }
  return ops.reverse();
}
