// What the worker tells the panel: the proof line at the caret, if any.

import type * as lsp from "vscode-languageserver-protocol";

export interface PanelLine {
  label: string;
  /** Where its label starts, to go to it. */
  at: lsp.Position;
}

export type PanelState =
  | { kind: "none" }
  | {
      kind: "line";
      line: PanelLine;
      cites: PanelLine[];
      citedBy: PanelLine[];
      /** The block's last line: it proves the theorem. */
      last: boolean;
    };
