// The blueprint: the project's theorems, what each proof cites, and how
// far each has got, as Aufbau reports it. Pure: the worker builds it from
// the files' text and Aufbau's reports, the tests from fixtures.
//
// A theorem is stated in an .mm0 file and proved in the .auf beside it,
// a block under its name; an .auf block that proves no theorem of its
// theory is a lemma. A proof cites a theorem by naming it as a line's
// rule or in its references; a name means what the proof file's theory
// (its .mm0, the imports joined in) or its own lemmas say it means.
// An axiom is a node too, given: what cites it is kept apart from what
// a proof cites of theorems (`axioms`, not `uses`), for most proofs rest
// on the rules, and the view draws them only when asked.

import {
  type AssertStatement,
  type DefStatement,
  parseStatements,
} from "@aufbau/syntax";
import type * as lsp from "vscode-languageserver-protocol";
import { type AufBlock, aufBlocks } from "./auf";
import { type BlockMarks, type Mark, markOf, marksOf } from "./marks";

export type Status = "proved" | "open" | "failing" | "missing" | "unchecked";

export interface BlueprintNode {
  /** Unique: the declaring file's path and the name. */
  id: string;
  name: string;
  /** The file it is stated in, from the project's root. */
  path: string;
  /**
   * A definition's status is a theorem's, read as defined: "proved" has
   * its body (in the .mm0, or filled in by the proof file), "missing" not.
   * An axiom's is "proved", it being given (or "failing", its statement).
   */
  kind: "theorem" | "lemma" | "definition" | "axiom";
  status: Status;
  /** Proved, and so is everything it cites, all the way down. */
  complete: boolean;
  /** Its hypotheses that are formulas, then its conclusion, as written. */
  hypotheses: string[];
  statement: string | null;
  /** A definition's parameters, by name, in order (others: none). */
  params?: string[];
  /** Its `--|` comment, annotations left out. */
  doc: string | null;
  /** Why it is open or failing, as Aufbau says. */
  message: string | null;
  /** The theorems and lemmas its proof cites, by id. */
  uses: string[];
  /** The axioms its proof cites, by id. */
  axioms: string[];
  /**
   * The definitions its statement mentions (a definition's: its body),
   * by id. What its proof unfolds isn't counted.
   */
  mentions: string[];
  /**
   * Where its proof's header is, if it has one; a definition's, where the
   * proof file fills in its body. Lines from 0.
   */
  proof: Place | null;
  /** Where it is stated: for a lemma, where its block is. */
  stated: Place;
}

export interface Place {
  uri: string;
  line: number;
}

export interface Blueprint {
  /** In the files' order, each file's in the order written. */
  nodes: BlueprintNode[];
  /** The files with nodes, imported files before their importers. */
  paths: string[];
}

/**
 * What Aufbau last said about a file: for an .auf, by block (marks.ts);
 * for an .mm0, by line.
 */
export interface Report {
  blocks: Record<string, BlockMarks>;
  lines: Array<{ line: number; mark: Mark }>;
}

/** Aufbau's report on a file, against the text it is about. */
export function reportOf(
  text: string,
  uri: string,
  diagnostics: lsp.Diagnostic[],
): Report {
  if (uri.endsWith(".auf"))
    return { blocks: marksOf(text, diagnostics), lines: [] };
  const lines = [];
  for (const diagnostic of diagnostics) {
    const mark = markOf(diagnostic);
    if (mark) lines.push({ line: diagnostic.range.start.line, mark });
  }
  return { blocks: {}, lines };
}

/** The project's notation, every theory's together. */
export interface Notation {
  /** The tokens naming terms and definitions (`suc`, `+`, `0`). */
  tokens: Set<string>;
  /** The characters that stand as tokens alone. */
  delimiters: string;
}

/**
 * The notation a theory reads its statements with: its own, and its
 * imports', all the way down (not other theories': one may make letters
 * terms that are another's variables).
 */
export function notationOf(
  texts: ReadonlyMap<string, string>,
  root: string,
  uri: string,
): Notation {
  const tokens = new Set<string>();
  let delimiters = "()";
  const seen = new Set<string>();
  const visit = (at: string) => {
    const text = texts.get(at);
    if (seen.has(at) || text === undefined) return;
    seen.add(at);
    const theory = theoryOf(at, text, root);
    for (const imported of theory.imports) visit(imported);
    for (const token of theory.tokens.keys()) tokens.add(token);
    for (const c of theory.delimiters)
      if (!delimiters.includes(c)) delimiters += c;
  };
  visit(uri);
  return { tokens, delimiters };
}

const IMPORT = /^\s*import\s+"([^"]+)"\s*;/gm;

interface Theory {
  uri: string;
  imports: string[];
  statements: Array<{
    statement: AssertStatement;
    line: number;
    end: number;
  }>;
  defs: Array<{ statement: DefStatement; line: number; end: number }>;
  /** What each token names: a term's or definition's name, or notation's. */
  tokens: Map<string, string>;
  /** The characters that stand as tokens alone (`delimiter`). */
  delimiters: string;
  lines: string[];
}

/** A text's line at an offset, from 0, by binary search of line starts. */
function lineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
}

/** Each file's reading, kept while its text is the same. */
const theoryCache = new Map<string, { text: string; theory: Theory }>();
const blockCache = new Map<
  string,
  { text: string; blocks: AufBlock[]; lines: string[] }
>();

/** Each theory's vocabulary, kept while it and its imports read the same. */
const vocabularyCache = new Map<
  string,
  { root: string; reading: Array<Theory | undefined>; vocabulary: Vocabulary }
>();
/** What a file's statements mention, by name, under one vocabulary. */
const mentionCache = new WeakMap<
  object,
  { vocabulary: Vocabulary; byName: Map<string, string[]> }
>();

function theoryOf(uri: string, text: string, root: string): Theory {
  const cached = theoryCache.get(uri);
  if (cached?.text === text) return cached.theory;
  const theory = readTheory(uri, text, root);
  theoryCache.set(uri, { text, theory });
  return theory;
}

function blocksOf(uri: string, text: string) {
  const cached = blockCache.get(uri);
  if (cached?.text === text) return cached;
  const read = { text, blocks: aufBlocks(text), lines: text.split("\n") };
  blockCache.set(uri, read);
  return read;
}

function readTheory(uri: string, text: string, root: string): Theory {
  const imports: string[] = [];
  for (const match of text.matchAll(IMPORT)) {
    const path = match[1] ?? "";
    imports.push(
      path.startsWith("/")
        ? new URL(path.slice(1), root).href
        : new URL(path, uri).href,
    );
  }
  // Imports blanked, not cut, so offsets stay the file's own.
  const { statements } = parseStatements(
    text.replace(IMPORT, (m) => m.replace(/[^\n]/g, " ")),
  );
  const lineAt = lineIndex(text);
  // Its line is its keyword's, past the `--|` lines its span takes in.
  const placed = (statement: AssertStatement | DefStatement) => {
    const last = statement.annotations[statement.annotations.length - 1];
    let start = last ? last.span.end : statement.span.start;
    while (/\s/.test(text[start] ?? "")) start++;
    return { line: lineAt(start), end: lineAt(statement.span.end) };
  };
  const asserts = [];
  const defs = [];
  const tokens = new Map<string, string>();
  let delimiters = "()";
  for (const statement of statements) {
    switch (statement.kind) {
      case "axiom":
      case "theorem":
        asserts.push({ statement, ...placed(statement) });
        break;
      case "def":
        defs.push({ statement, ...placed(statement) });
        tokens.set(statement.name, statement.name);
        break;
      case "term":
        tokens.set(statement.name, statement.name);
        break;
      case "simple-notation":
        tokens.set(statement.token, statement.term);
        break;
      case "notation": {
        // A general notation is known by its first constant.
        const first = statement.literals.find((l) => l.kind === "constant");
        if (first?.kind === "constant")
          tokens.set(first.token, statement.term);
        break;
      }
      case "delimiter":
        delimiters += [...statement.left, ...statement.right].join("");
        break;
    }
  }
  return {
    uri,
    imports,
    statements: asserts,
    defs,
    tokens,
    delimiters,
    lines: text.split("\n"),
  };
}

/** A theory's words, with its imports': which tokens name definitions. */
interface Vocabulary {
  /** Token to the id of the definition it names. */
  defs: Map<string, string>;
  /** The delimiters' character codes. */
  delimiters: Set<number>;
  /** The first character codes of the tokens in `defs`, and the longest. */
  firsts: Set<number>;
  longest: number;
}

/** The definitions a math string mentions, by id, but for `skip`'s names. */
function mentioned(
  math: string,
  vocabulary: Vocabulary,
  skip: ReadonlySet<string>,
  into: Set<string>,
): void {
  const { defs, delimiters, firsts, longest } = vocabulary;
  if (!defs.size) return;
  const take = (from: number, to: number) => {
    // Most words can't be a definition's: not by their first character,
    // or not by their length.
    if (
      to <= from ||
      to - from > longest ||
      !firsts.has(math.charCodeAt(from))
    )
      return;
    const word = math.slice(from, to);
    const id = defs.get(word);
    if (id && !skip.has(word)) into.add(id);
  };
  let start = 0;
  for (let i = 0; i < math.length; i++) {
    const code = math.charCodeAt(i);
    if (code <= 32) {
      take(start, i);
      start = i + 1;
    } else if (delimiters.has(code)) {
      take(start, i);
      take(i, i + 1);
      start = i + 1;
    }
  }
  take(start, math.length);
}

/** The names a binder list gives its variables, hypotheses' among them. */
const binderNames = (binders: readonly { name: string }[]) =>
  new Set(binders.map((b) => b.name));

/** A proof file's `def name (.d: s) = $ … $`, filling in a body. */
const FILLER = /^def\s+([^\s(:=$]+)((?:\s*\([^()]*\))*)\s*=\s*\$([^$]*)\$/;

/** The `--|` lines just above `line`, annotations left out. */
function docAbove(lines: readonly string[], line: number): string | null {
  const out: string[] = [];
  for (let i = line - 1; i >= 0; i--) {
    const match = /^\s*--\|\s?(.*)$/.exec(lines[i] ?? "");
    if (!match) break;
    out.unshift(match[1] ?? "");
  }
  const kept = out.filter((l) => !l.trimStart().startsWith("@"));
  const doc = kept.join("\n").trim();
  return doc || null;
}

const RANK: Record<Mark["status"], number> = {
  warning: 1,
  goal: 2,
  error: 3,
};

/** The gravest of a block's marks, on it or on its lines. */
function gravest(marks: BlockMarks | undefined): Mark | null {
  let worst: Mark | null = null;
  for (const mark of [marks?.block, ...Object.values(marks?.lines ?? {})]) {
    if (mark && (!worst || RANK[mark.status] > RANK[worst.status]))
      worst = mark;
  }
  return worst;
}

const firstLine = (message: string) => message.split("\n")[0] ?? message;

export function blueprint(
  texts: ReadonlyMap<string, string>,
  reports: ReadonlyMap<string, Report>,
  root: string,
): Blueprint {
  const pathOf = (uri: string) =>
    decodeURIComponent(uri.startsWith(root) ? uri.slice(root.length) : uri);
  const theories = new Map<string, Theory>();
  for (const [uri, text] of texts)
    if (uri.endsWith(".mm0")) theories.set(uri, theoryOf(uri, text, root));

  // Imported files first.
  const order: string[] = [];
  const placed = new Set<string>();
  const place = (uri: string) => {
    if (placed.has(uri)) return;
    placed.add(uri);
    for (const imported of theories.get(uri)?.imports ?? [])
      if (theories.has(imported)) place(imported);
    order.push(uri);
  };
  for (const uri of [...theories.keys()].sort()) place(uri);

  const closure = (uri: string): string[] => {
    const seen: string[] = [];
    const visit = (at: string) => {
      if (seen.includes(at) || !theories.has(at)) return;
      seen.push(at);
      for (const imported of theories.get(at)?.imports ?? []) visit(imported);
    };
    visit(uri);
    return seen;
  };

  // Which tokens name definitions, in a theory and its imports: the same
  // as last time while none of those files has changed.
  const vocabularies = new Map<string, Vocabulary>();
  const vocabularyOf = (uri: string): Vocabulary => {
    const known = vocabularies.get(uri);
    if (known) return known;
    const files = closure(uri).reverse();
    const reading = files.map((f) => theories.get(f));
    const last = vocabularyCache.get(uri);
    if (
      last &&
      last.root === root &&
      last.reading.length === reading.length &&
      last.reading.every((t, i) => t === reading[i])
    ) {
      vocabularies.set(uri, last.vocabulary);
      return last.vocabulary;
    }
    const defIds = new Map<string, string>();
    const delimiters = new Set<number>();
    for (const file of files) {
      const theory = theories.get(file);
      for (const { statement } of theory?.defs ?? [])
        defIds.set(statement.name, `${pathOf(file)}#${statement.name}`);
      for (const c of theory?.delimiters ?? "")
        delimiters.add(c.charCodeAt(0));
    }
    const defs = new Map<string, string>();
    for (const file of files)
      for (const [token, term] of theories.get(file)?.tokens ?? []) {
        const id = defIds.get(term);
        if (id) defs.set(token, id);
        else defs.delete(token);
      }
    const firsts = new Set<number>();
    let longest = 0;
    for (const token of defs.keys()) {
      firsts.add(token.charCodeAt(0));
      longest = Math.max(longest, token.length);
    }
    const vocabulary = { defs, delimiters, firsts, longest };
    vocabularies.set(uri, vocabulary);
    vocabularyCache.set(uri, { root, reading, vocabulary });
    return vocabulary;
  };
  /** What each statement read from `source` mentions, kept as long as it. */
  const mentionsIn = (source: object, vocabulary: Vocabulary) => {
    let known = mentionCache.get(source);
    if (known?.vocabulary !== vocabulary) {
      known = { vocabulary, byName: new Map() };
      mentionCache.set(source, known);
    }
    return known.byName;
  };

  const nodes = new Map<string, BlueprintNode>();
  const byFile = new Map<string, BlueprintNode[]>();
  const add = (node: BlueprintNode, file: string) => {
    nodes.set(node.id, node);
    const list = byFile.get(file) ?? [];
    list.push(node);
    byFile.set(file, list);
  };
  for (const uri of order) {
    const theory = theories.get(uri);
    if (!theory) continue;
    const vocabulary = vocabularyOf(uri);
    // Its axioms, theorems and definitions, in the order written.
    const items = [...theory.statements, ...theory.defs].sort(
      (a, b) => a.line - b.line,
    );
    const known = mentionsIn(theory, vocabulary);
    for (const { statement, line } of items) {
      const id = `${pathOf(uri)}#${statement.name}`;
      const mentions = new Set<string>();
      const skip = binderNames(statement.binders);
      const read = (math: string) =>
        mentioned(math, vocabulary, skip, mentions);
      const before = known.get(statement.name);
      const base = {
        id,
        name: statement.name,
        path: pathOf(uri),
        complete: false,
        doc: docAbove(theory.lines, line),
        message: null,
        uses: [],
        axioms: [],
        proof: null,
        stated: { uri, line },
      };
      if (!before)
        for (const binder of statement.binders)
          if ("text" in binder.type) read(binder.type.text);
      if (statement.kind === "def") {
        const body = statement.definiens?.text.trim() ?? null;
        if (!before && body) read(body);
        mentions.delete(id);
        if (!before) known.set(statement.name, [...mentions]);
        add(
          {
            ...base,
            kind: "definition",
            status: body ? "proved" : "missing",
            hypotheses: [],
            statement: body,
            params: statement.binders
              .filter((b) => !b.dummy)
              .map((b) => b.name),
            mentions: before ?? [...mentions],
          },
          uri,
        );
        continue;
      }
      const hypotheses = statement.hypotheses
        .filter((h) => "text" in h)
        .map((h) => ("text" in h ? h.text.trim() : ""));
      if (!before) {
        for (const math of [...hypotheses, statement.conclusion.text])
          read(math);
        known.set(statement.name, [...mentions]);
      }
      const axiom = statement.kind === "axiom";
      add(
        {
          ...base,
          kind: axiom ? "axiom" : "theorem",
          status: axiom ? "proved" : "missing",
          hypotheses,
          statement: statement.conclusion.text.trim(),
          mentions: before ?? [...mentions],
        },
        uri,
      );
    }
  }

  // The proofs: each .auf against its theory.
  const read = new Set<string>();
  const aufs = [...texts.keys()].filter((u) => u.endsWith(".auf")).sort();
  for (const auf of aufs) {
    const text = texts.get(auf) ?? "";
    const mm0 = auf.replace(/\.auf$/, ".mm0");
    const theory = theories.get(mm0);
    const reading = blocksOf(auf, text);
    const { blocks, lines } = reading;
    const report = reports.get(auf);
    // What a name means in this file: its lemmas, then its theory's.
    const scope = new Map<string, string | { axiom: string }>();
    for (const file of closure(mm0).reverse())
      for (const { statement } of theories.get(file)?.statements ?? []) {
        const id = `${pathOf(file)}#${statement.name}`;
        scope.set(
          statement.name,
          statement.kind === "theorem" ? id : { axiom: id },
        );
      }
    const own = new Set(
      theory?.statements
        .filter((s) => s.statement.kind === "theorem")
        .map((s) => s.statement.name),
    );
    const vocabulary: Vocabulary = theory
      ? vocabularyOf(mm0)
      : {
          defs: new Map(),
          delimiters: new Set(),
          firsts: new Set(),
          longest: 0,
        };
    const knownLemmas = mentionsIn(reading, vocabulary);
    for (const block of blocks) {
      if (own.has(block.name)) continue;
      const id = `${pathOf(auf)}#${block.name}`;
      scope.set(block.name, id);
      const at = { uri: auf, line: block.header };
      // Its statement: the math in its header, its binders' names aside.
      let mentions = knownLemmas.get(block.name);
      if (!mentions) {
        const header = lines.slice(block.header, block.underline).join("\n");
        const skip = new Set(
          [...header.matchAll(/[({]([^(){}:$]+):/g)].flatMap((m) =>
            (m[1] ?? "").trim().split(/\s+/),
          ),
        );
        const found = new Set<string>();
        for (const math of header.matchAll(/\$([^$]*)\$/g))
          mentioned(math[1] ?? "", vocabulary, skip, found);
        mentions = [...found];
        knownLemmas.set(block.name, mentions);
      }
      add(
        {
          id,
          name: block.name,
          path: pathOf(auf),
          kind: "lemma",
          status: "missing",
          complete: false,
          hypotheses: [],
          statement: null,
          doc: docAbove(lines, block.header),
          message: null,
          uses: [],
          axioms: [],
          mentions,
          proof: at,
          stated: at,
        },
        theory ? mm0 : auf,
      );
    }
    // Bodies the proof file fills in for its theory's definitions.
    lines.forEach((source, line) => {
      const filler = FILLER.exec(source);
      const node = filler && nodes.get(`${pathOf(mm0)}#${filler[1]}`);
      if (!filler || node?.kind !== "definition" || node.proof) return;
      const body = (filler[3] ?? "").trim();
      const skip = new Set(
        [...(filler[2] ?? "").matchAll(/\.([^\s.:()]+)/g)].map(
          (m) => m[1] ?? "",
        ),
      );
      for (const binder of theory?.defs.find(
        (d) => d.statement.name === node.name,
      )?.statement.binders ?? [])
        skip.add(binder.name);
      const mentions = new Set(node.mentions);
      mentioned(body, vocabulary, skip, mentions);
      mentions.delete(node.id);
      node.mentions = [...mentions];
      node.statement = body;
      node.status = "proved";
      node.proof = { uri: auf, line };
    });
    for (const block of blocks) {
      const id = own.has(block.name)
        ? `${pathOf(mm0)}#${block.name}`
        : `${pathOf(auf)}#${block.name}`;
      const node = nodes.get(id);
      // A second block under one name: Aufbau says what's wrong with it.
      if (!node || read.has(id)) continue;
      read.add(id);
      node.proof = { uri: auf, line: block.header };
      const uses = new Set<string>();
      const axioms = new Set<string>();
      for (const line of block.lines) {
        const cited = [line.rule, ...line.refs.map(citedName)];
        for (const name of cited) {
          const meaning = name ? scope.get(name) : undefined;
          if (meaning === undefined) continue;
          if (typeof meaning === "string") {
            if (meaning !== id) uses.add(meaning);
          } else axioms.add(meaning.axiom);
        }
      }
      node.uses = [...uses];
      node.axioms = [...axioms];
      if (!report) {
        node.status = "unchecked";
        continue;
      }
      const mark = gravest(report.blocks[block.name]);
      node.status =
        mark?.status === "error"
          ? "failing"
          : mark?.status === "goal"
            ? "open"
            : "proved";
      node.message =
        mark && mark.status !== "warning" ? firstLine(mark.message) : null;
    }
  }

  // A statement Aufbau finds fault with fails, whatever its proof.
  for (const [uri, theory] of theories) {
    const faults = reports
      .get(uri)
      ?.lines.filter(({ mark }) => mark.status === "error");
    if (!faults?.length) continue;
    for (const { statement, line, end } of [
      ...theory.statements,
      ...theory.defs,
    ]) {
      const fault = faults.find((f) => line <= f.line && f.line <= end);
      const node = nodes.get(`${pathOf(uri)}#${statement.name}`);
      if (!fault || node?.kind === "lemma" || !node) continue;
      node.status = "failing";
      node.message = firstLine(fault.mark.message);
    }
  }

  // Complete: proved, all the way down.
  const complete = new Map<string, boolean>();
  const isComplete = (id: string): boolean => {
    const known = complete.get(id);
    if (known !== undefined) return known;
    complete.set(id, false); // A cycle proves nothing.
    const node = nodes.get(id);
    const result =
      !!node &&
      node.status === "proved" &&
      node.uses.every((use) => isComplete(use));
    complete.set(id, result);
    return result;
  };
  for (const node of nodes.values()) node.complete = isComplete(node.id);

  const files = [...order, ...aufs].filter((f) => byFile.get(f)?.length);
  return {
    nodes: files.flatMap((f) => byFile.get(f) ?? []),
    paths: [
      ...new Set(
        files.flatMap((f) => byFile.get(f) ?? []).map((n) => n.path),
      ),
    ],
  };
}

/** The name a reference cites, if it cites one: `add_comm`, `foo(x := t)`. */
function citedName(ref: string): string | null {
  const match = /^([^\s([\]#,]+)/.exec(ref.trim());
  return match?.[1] ?? null;
}

/** The node whose proof or statement is at `line` of `uri`, if any. */
export function nodeAt(
  print: Blueprint,
  texts: ReadonlyMap<string, string>,
  uri: string,
  line: number,
): string | null {
  if (uri.endsWith(".auf")) {
    const blocks = aufBlocks(texts.get(uri) ?? "");
    let block: AufBlock | undefined;
    for (const b of blocks) if (b.header <= line) block = b;
    if (!block) return null;
    return (
      print.nodes.find(
        (n) => n.proof?.uri === uri && n.proof.line === block.header,
      )?.id ?? null
    );
  }
  let best: BlueprintNode | null = null;
  for (const node of print.nodes)
    if (
      node.kind !== "lemma" &&
      node.stated.uri === uri &&
      node.stated.line <= line &&
      (!best || node.stated.line > best.stated.line)
    )
      best = node;
  return best?.id ?? null;
}
