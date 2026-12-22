// The project's theorems and the lines of their proofs, as a document cites
// them (Vienna's Typst and LaTeX plugins): what each says, as math in the
// document's markup, how it stands, and a link to it, read from the .mm0
// and .auf files and Aufbau's reports on them.
//
// A name is a theorem's, lemma's or definition's, or `file.mm0#name` where
// names repeat. Statements are shown as their theories display them, with
// their binders' book letters (display.ts); what @aufbau/syntax doesn't
// read (a lemma, a theory it can't take) is translated token by token.

import type * as lsp from "vscode-languageserver-protocol";
import { type AufBlock, aufBlocks } from "./auf";
import {
  type BlueprintNode,
  blueprint,
  type Notation,
  notationOf,
  type Report,
  reportOf,
} from "./blueprint";
import {
  type MathStyle,
  type Shown,
  shownLines,
  shownStatement,
  spaced,
  translated,
} from "./display";
import { linkOf } from "./links";
import {
  type Halts,
  haltsOf,
  type StepStatus,
  soundNode,
  stepStatuses,
} from "./steps";
import { theoryUri } from "./theory";

/** What a document is told of a theorem. */
export interface CitedTheorem {
  id: string;
  name: string;
  kind: "Theorem" | "Lemma" | "Definition" | "Axiom";
  /** How it stands; null when unchecked, and for definitions. */
  status: "proved" | "rests" | "open" | "failing" | "missing" | null;
  doc: string | null;
  /** Its premises and conclusion as math. */
  premises: string[];
  conclusion: string | null;
  /** `vienna:` and its id: a click on it in the preview shows it. */
  link: string;
}

/** What a document is told of a line of a proof. */
export interface CitedStep {
  label: string;
  status: StepStatus;
  /** Its statement as math. */
  formula: string;
  /** `vienna:`, its theorem's id, `/` and its label. */
  link: string;
}

/** Lines, by their theorem's id and their label. */
export type CitedSteps = Record<string, Record<string, CitedStep>>;

/**
 * What names cite. Both records have no prototype: a theorem may be named
 * `toString` or `__proto__`.
 */
export interface Named<T> {
  /** By id. */
  theorems: Record<string, T>;
  /** Each name, to the ids of what has it. */
  names: Record<string, string[]>;
}

export type Citations = Named<CitedTheorem>;

/** What a name cites, by id: one, if it's an id itself. */
export function idsOf(named: Named<unknown>, name: string): string[] {
  if (Object.hasOwn(named.theorems, name)) return [name];
  return Object.hasOwn(named.names, name) ? (named.names[name] ?? []) : [];
}

export const isTheory = (path: string) => /\.(mm0|auf)$/.test(path);

const KINDS = {
  theorem: "Theorem",
  lemma: "Lemma",
  definition: "Definition",
  axiom: "Axiom",
} as const;

/** A theorem, told; `shown`, its statement as its theory displays it. */
export function citedTheorem(
  node: BlueprintNode,
  notation: Notation,
  shown: Shown | null,
  style: MathStyle,
): CitedTheorem {
  const math = (m: string) => translated(m, notation, style);
  const definition = node.kind === "definition";
  return {
    id: node.id,
    name: node.name,
    kind: KINDS[node.kind],
    // A definition or an axiom is given: no mark for how it stands.
    status:
      definition || node.kind === "axiom" || node.status === "unchecked"
        ? null
        : node.status === "proved" && !node.complete
          ? "rests"
          : node.status,
    doc: node.doc?.replace(/\s+/g, " ").trim() || null,
    premises: shown ? shown.premises : node.hypotheses.map(math),
    conclusion: shown
      ? shown.conclusion
      : node.statement
        ? definition
          ? `${spaced(
              [node.name, ...(node.params ?? [])],
              {
                ...notation,
                tokens: new Set([...notation.tokens, node.name]),
              },
              style,
            )} ${style.symbol(":=")} ${math(node.statement)}`
          : math(node.statement)
        : null,
    link: linkOf(node.id),
  };
}

/** One reading of the project: the same until a text or a report changes. */
interface Reading extends Named<BlueprintNode> {
  read: (uri: string) => string | undefined;
  notation: (uri: string) => Notation;
  told: Map<string, CitedTheorem>;
}

/**
 * The project, for citing. It's given the .mm0 and .auf files as they
 * change, and Aufbau's reports on them, and read when it's next asked.
 */
export class CitedProject {
  private readonly texts = new Map<string, string>();
  private readonly reports = new Map<string, Report>();
  /** Where Aufbau stopped reading each file's proofs. */
  private readonly halts = new Map<string, Halts>();
  /** The proof files' proofs, kept while their text is the same. */
  private readonly proofs = new Map<
    string,
    { text: string; blocks: AufBlock[] }
  >();
  private last: Reading | null = null;
  private all: Citations | null = null;

  constructor(
    private readonly root: string,
    private readonly style: MathStyle,
  ) {}

  private changed(): void {
    this.last = null;
    this.all = null;
  }

  /** A file opened or changed: true if it's a theory's or a proof's. */
  set(uri: string, text: string): boolean {
    if (!isTheory(uri)) return false;
    if (this.texts.get(uri) !== text) this.changed();
    this.texts.set(uri, text);
    return true;
  }

  delete(uri: string): boolean {
    if (!isTheory(uri)) return false;
    this.changed();
    this.reports.delete(uri);
    this.halts.delete(uri);
    this.proofs.delete(uri);
    return this.texts.delete(uri);
  }

  /** What Aufbau says of a file, as the file is now. */
  report(uri: string, diagnostics: lsp.Diagnostic[]): boolean {
    const text = this.texts.get(uri);
    if (text === undefined) return false;
    this.reports.set(uri, reportOf(text, uri, diagnostics));
    if (uri.endsWith(".auf")) this.halts.set(uri, haltsOf(text, diagnostics));
    this.changed();
    return true;
  }

  private reading(): Reading {
    if (this.last) return this.last;
    // As they are now: a reading's texts mustn't change (display.ts).
    const texts = new Map(this.texts);
    const theorems: Record<string, BlueprintNode> = Object.create(null);
    const names: Record<string, string[]> = Object.create(null);
    for (const node of blueprint(texts, this.reports, this.root).nodes) {
      theorems[node.id] = node;
      names[node.name] = [...(names[node.name] ?? []), node.id];
    }
    const notations = new Map<string, Notation>();
    this.last = {
      theorems,
      names,
      read: (uri) => texts.get(uri),
      notation: (uri) => {
        const notation =
          notations.get(uri) ?? notationOf(texts, this.root, uri);
        notations.set(uri, notation);
        return notation;
      },
      told: new Map(),
    };
    return this.last;
  }

  /** The theorems, by id and name; the same object until something changes. */
  named(): Named<BlueprintNode> {
    return this.reading();
  }

  /** A theorem, told, by its id. */
  theorem(id: string): CitedTheorem | null {
    const { theorems, read, notation, told } = this.reading();
    const node = theorems[id];
    if (!node) return null;
    const known = told.get(id);
    if (known) return known;
    // A lemma reads with the theory its .auf pairs with.
    const theory = theoryUri(node.stated.uri);
    const theorem = citedTheorem(
      node,
      notation(theory),
      node.kind === "lemma"
        ? null
        : shownStatement(theory, node.name, read, this.root, this.style),
      this.style,
    );
    told.set(id, theorem);
    return theorem;
  }

  /** Every theorem, told; the same object until something changes. */
  citations(): Citations {
    if (this.all) return this.all;
    const { theorems, names } = this.reading();
    const told: Citations["theorems"] = Object.create(null);
    for (const id of Object.keys(theorems)) {
      const theorem = this.theorem(id);
      if (theorem) told[id] = theorem;
    }
    this.all = { theorems: told, names };
    return this.all;
  }

  /** A theorem's proof, by its id; null if it has none. */
  proofOf(
    id: string,
  ): { node: BlueprintNode; uri: string; block: AufBlock } | null {
    const node = this.reading().theorems[id];
    const uri = node?.proof?.uri;
    const text = uri ? this.texts.get(uri) : undefined;
    if (!node || !uri || text === undefined || node.kind === "definition")
      return null;
    let kept = this.proofs.get(uri);
    if (kept?.text !== text) {
      kept = { text, blocks: aufBlocks(text) };
      this.proofs.set(uri, kept);
    }
    const block = kept.blocks.find((b) => b.name === node.name);
    return block ? { node, uri, block } : null;
  }

  /** The labels of a theorem's proof, by its id; null if it has none. */
  labelsOf(id: string): ReadonlySet<string> | null {
    const proof = this.proofOf(id);
    return proof && new Set(proof.block.lines.map((l) => l.label));
  }

  /**
   * The lines a document may cite, told: those of the proofs the names and
   * labels it says name. Only those: a project's proofs may have a million
   * lines.
   */
  steps(said: ReadonlySet<string>): CitedSteps {
    const steps: CitedSteps = Object.create(null);
    const reading = this.reading();
    const { theorems, read, notation } = reading;
    for (const id of new Set([...said].flatMap((s) => idsOf(reading, s)))) {
      const proof = this.proofOf(id);
      if (!proof) continue;
      const { node, uri, block } = proof;
      const seen = new Set<string>();
      const lines = block.lines.filter(({ label }) => {
        // A label given twice: the first is the line.
        if (seen.has(label) || !said.has(label)) return false;
        seen.add(label);
        return true;
      });
      if (!lines.length) continue;
      const report = this.reports.get(uri);
      const uses = new Map(
        [...node.uses, ...node.axioms].flatMap((use) => {
          const used = theorems[use];
          return used ? [[used.name, used] as const] : [];
        }),
      );
      const statuses = stepStatuses(
        block,
        report ? (report.blocks[block.name] ?? { lines: {} }) : null,
        this.halts.get(uri)?.get(block.name),
        (name) => {
          const used = uses.get(name);
          return used ? soundNode(used) : null;
        },
      );
      const shown =
        node.kind === "lemma"
          ? []
          : shownLines(
              node.stated.uri,
              node.name,
              lines.map((l) => l.math),
              read,
              this.root,
              this.style,
            );
      const byLabel: CitedSteps[string] = Object.create(null);
      lines.forEach((line, i) => {
        byLabel[line.label] = {
          label: line.label,
          status: statuses.get(line.label) ?? null,
          formula:
            shown[i] ??
            translated(line.math, notation(theoryUri(uri)), this.style),
          link: linkOf(id, line.label),
        };
      });
      steps[id] = byLabel;
    }
    return steps;
  }

  /** Where a theorem is stated, or a line of its proof is. */
  placeOf(
    id: string,
    label?: string,
  ): { uri: string; line: number; character: number } | null {
    if (label === undefined) {
      const stated = this.reading().theorems[id]?.stated;
      return stated ? { ...stated, character: 0 } : null;
    }
    const proof = this.proofOf(id);
    const line = proof?.block.lines.find((l) => l.label === label);
    return proof && line
      ? { uri: proof.uri, line: line.first, character: line.column }
      : null;
  }

  /** The theorems, to complete a name with; `edit` writes one in. */
  nameItems(edit: (name: string) => lsp.TextEdit): lsp.CompletionItem[] {
    const { theorems, names } = this.reading();
    return Object.entries(names).flatMap(([name, ids]) =>
      ids.flatMap((id) => {
        const node = theorems[id];
        if (!node) return [];
        // A name had by more than one: each by its id.
        const label = ids.length === 1 ? name : id;
        return {
          label,
          kind: node.kind === "definition" ? (12 as const) : (3 as const),
          detail: KINDS[node.kind],
          documentation: [
            node.doc?.replace(/\s+/g, " ").trim(),
            node.statement ? `$ ${node.statement} $` : null,
          ]
            .filter(Boolean)
            .join("\n"),
          textEdit: edit(label),
        };
      }),
    );
  }

  /** The lines of a named theorem's proof, to complete a label with. */
  labelItems(
    name: string,
    edit: (label: string) => lsp.TextEdit,
  ): lsp.CompletionItem[] {
    const [id, another] = idsOf(this.reading(), name);
    const proof =
      id !== undefined && another === undefined ? this.proofOf(id) : null;
    return (proof?.block.lines ?? []).map((line, i) => ({
      label: line.label,
      kind: 18,
      detail: line.rule,
      documentation: `$ ${line.math.trim()} $`,
      // In the proof's order, not l1, l10, l2.
      sortText: String(i).padStart(7, "0"),
      textEdit: edit(line.label),
    }));
  }
}
