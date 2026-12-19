// Between the Typst plugin's worker and its Preview view.

export type ToView =
  /** The document, drawn: every page, in one SVG. */
  | { kind: "pages"; svg: string; document: string }
  /** The document no longer compiles: what's drawn is from before. */
  | { kind: "stale"; document: string }
  /** Nothing drawn yet: why. */
  | { kind: "waiting"; message: string };

/** A cited theorem clicked in the preview: show it, by id. */
export type FromView = { show: string };
