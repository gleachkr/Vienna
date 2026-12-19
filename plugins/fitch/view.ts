// What the Fitch worker and its panel say to each other.

import type { Mark } from "@aufbau/vienna-project/marks";
import type { RuleShape } from "./fitch-text";

/** What Aufbau says about one step of the proof. */
export interface StepMark extends Mark {
  step: number;
}

export type FitchView =
  | { kind: "none"; message: string }
  | {
      kind: "proof";
      /** The theorem's (or lemma's) name: which block. */
      name: string;
      /** The theorem's statement, as the theory displays it. */
      statement: string | null;
      /** The proof as Carnap's Fitch text. */
      text: string;
      /** Why it can't be edited here, if it can't. */
      readOnly?: string;
      /**
       * The last of the panel's edits to this proof that this text
       * reflects, or that failed: the panel takes the text only once it
       * has no edits newer than this.
       */
      seq: number;
      /** The assumption rule's names, which open (sub)proofs. */
      assumption: string[];
      /** How each rule is cited, by every name it has. */
      shapes: Record<string, RuleShape>;
      marks: StepMark[];
      /** What Aufbau says about the proof as a whole. */
      mark?: Mark;
      /** The step at Vienna's caret, if it's on one. */
      current: number | null;
    }
  /** Formulas the panel asked to tidy, as the theory displays them. */
  | {
      kind: "tidied";
      formulas: Array<{ line: number; before: string; after: string | null }>;
    };

/** From the panel. */
export type PanelMessage =
  /** Show this step in Vienna's editor. */
  | { show: number; name: string }
  /** The proof is now this text: write it into the file. */
  | { edit: { name: string; text: string; seq: number } }
  /** Print these lines' formulas as the theory displays them. */
  | {
      tidy: { name: string; formulas: Array<{ line: number; text: string }> };
    };
