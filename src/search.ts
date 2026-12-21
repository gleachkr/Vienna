// Finding text in every file: what the palette's `/` lists.
//
// A large project (Lean0's is 440 MB) takes a tenth of a second or more to
// read through, too long to hold up typing. So a search goes a slice at a
// time (`step`), listing lines as it finds them, and is dropped for the
// next as soon as the query changes. A query that adds to the last one
// (`add_c` after `add_`) reads only the lines the last one found.

import type { Text } from "@codemirror/state";

export interface SearchFile {
  path: string;
  doc: Text;
}

export interface SearchHit {
  path: string;
  /** The line's number, from 1. */
  line: number;
  /** The line's text. */
  text: string;
  /** Where in the document the line starts. */
  from: number;
  /** Each match on the line, as offsets into its text. */
  matches: Array<[number, number]>;
}

/** Lines found kept for a narrower query to read, at most. */
const KEPT_LIMIT = 300_000;

export class Search {
  /** The lines found, up to the limit, in the files' order. */
  readonly hits: SearchHit[] = [];
  /** Lines found beyond the limit, not listed. */
  more = 0;
  done = false;
  readonly caseSensitive: boolean;
  private readonly test: RegExp;
  private readonly every: RegExp;
  /** The file being read, by index. */
  private file = -1;
  /** Reading all of it: its lines, and the number of the last read. */
  private lines: Iterator<string> | null = null;
  private number = 0;
  /** Or reading only these, which a wider search found. */
  private only: readonly number[] | null = null;
  /** Every line found, by file, while there aren't too many. */
  private found: number[][] | null = [];
  private kept = 0;

  constructor(
    readonly query: string,
    readonly files: readonly SearchFile[],
    private readonly limit = 200,
    /** A finished search this one may narrow. */
    private wider: Search | null = null,
  ) {
    // Smart case: ignored unless the query has a capital. Matched in the
    // text itself, not a lowercased copy, so offsets are the text's. Not
    // with `u`, which makes ignoring case three times slower in Chromium;
    // without it, case is still ignored a UTF-16 unit at a time (α, Α).
    this.caseSensitive = query !== query.toLowerCase();
    const source = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.test = new RegExp(source, this.caseSensitive ? "" : "i");
    this.every = new RegExp(source, this.caseSensitive ? "g" : "gi");
    // Kept only while it's of use, so searches don't hold on to each other.
    if (!this.narrows(wider)) this.wider = null;
    if (!query) this.done = true;
    else this.nextFile();
  }

  /** Whether every line this query matches, `wider` found. */
  private narrows(wider: Search | null): wider is Search {
    if (!wider?.done || !wider.found) return false;
    return wider.caseSensitive
      ? this.query.includes(wider.query)
      : this.query.toLowerCase().includes(wider.query.toLowerCase());
  }

  private nextFile(): void {
    this.file++;
    this.lines = null;
    this.only = null;
    this.number = 0;
    const file = this.files[this.file];
    if (!file) {
      this.done = true;
      this.wider = null;
      return;
    }
    const wider = this.wider;
    if (this.narrows(wider) && wider.files[this.file]?.doc === file.doc)
      this.only = wider.found?.[this.file] ?? [];
    else this.lines = file.doc.iterLines();
  }

  /** Read on for about `ms` milliseconds; true once done. */
  step(ms: number): boolean {
    const until = performance.now() + ms;
    let count = 0;
    while (!this.done) {
      // Not the clock every line: reading it costs about what a line does.
      if (++count % 1024 === 0 && performance.now() >= until) break;
      const file = this.files[this.file] as SearchFile;
      if (this.only) {
        const n = this.only[this.number++];
        if (n === undefined) {
          this.nextFile();
          continue;
        }
        const text = file.doc.line(n).text;
        if (this.test.test(text)) this.add(file, n, text);
      } else {
        const next = (this.lines as Iterator<string>).next();
        if (next.done) {
          this.nextFile();
          continue;
        }
        const n = ++this.number;
        if (this.test.test(next.value)) this.add(file, n, next.value);
      }
    }
    return this.done;
  }

  private add(file: SearchFile, n: number, text: string): void {
    if (this.found) {
      const lines = this.found[this.file] ?? [];
      this.found[this.file] = lines;
      lines.push(n);
      if (++this.kept > KEPT_LIMIT) this.found = null;
    }
    if (this.hits.length >= this.limit) {
      this.more++;
      return;
    }
    const matches: Array<[number, number]> = [];
    for (const match of text.matchAll(this.every))
      matches.push([match.index, match.index + match[0].length]);
    this.hits.push({
      path: file.path,
      line: n,
      text,
      from: file.doc.line(n).from,
      matches,
    });
  }
}

/** A search run to the end at once. */
export function searchFiles(
  query: string,
  files: readonly SearchFile[],
  limit = 200,
  wider: Search | null = null,
): Search {
  const search = new Search(query, files, limit, wider);
  search.step(Number.POSITIVE_INFINITY);
  return search;
}
