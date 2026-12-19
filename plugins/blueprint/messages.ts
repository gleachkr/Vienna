// What the Blueprint worker and its view say to each other.

import type { BlueprintNode } from "@aufbau/vienna-project/blueprint";

/** From the worker. */
export type ToView =
  /** The blueprint as it is now. */
  | { kind: "graph"; nodes: BlueprintNode[]; paths: string[] }
  /** The theorem at Vienna's caret, if it's in one. */
  | { kind: "current"; id: string | null }
  /** The plugin's settings (plugin.json's `configuration`). */
  | { kind: "settings"; settings: BlueprintSettings };

export interface BlueprintSettings {
  routing: "orthogonal" | "splines";
  /** What folds into the one theorem citing it (scope.ts, `folds`). */
  fold: Folding;
}

export const DEFAULT_SETTINGS: BlueprintSettings = {
  routing: "orthogonal",
  fold: "lemmas",
};

export type Folding = "lemmas" | "any" | "none";

/**
 * From the view: show a theorem's proof, or its statement, in the editor;
 * the keyboard going there too unless `focus` is false.
 */
export type FromView = {
  show: string;
  part: "proof" | "statement";
  focus?: boolean;
};
