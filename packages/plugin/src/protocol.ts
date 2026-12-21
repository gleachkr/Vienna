// What Vienna and a plugin's worker say beyond LSP, under `vienna/`. The
// rest is LSP: Vienna is the client, the plugin a server, its capabilities
// saying what it does (diagnostics, code actions, commands, hover,
// completion, semantic tokens, and so on).

import type { Diagnostic, Position } from "vscode-languageserver-protocol";

/** A file as Vienna names it: a URI under the repository's `rootUri`. */
export type Uri = string;

/** Requests the plugin sends Vienna: `params`, and the `result` answered. */
export interface Requests {
  /** A repository file it sees, as bytes; null if there's none. */
  "vienna/readFile": {
    params: { uri: Uri };
    result: { base64: string } | null;
  };
  /** The repository files it sees, any type: names only. */
  "vienna/listFiles": { params: null | Record<string, never>; result: Uri[] };
  /** A file for the person to keep (a download): `type` a media type. */
  "vienna/saveFile": {
    params: { name: string; base64: string; type?: string };
    result: { saved: true };
  };
  /** What it kept under `key`, if anything (permission `cache`). */
  "vienna/cache/get": {
    params: { key: string };
    result: { base64: string } | null;
  };
  /**
   * Keep bytes under `key` (permission `cache`): at most 32 MB a key, a
   * key at most 512 characters, naming fixed contents (nothing is ever
   * invalidated). Shared by every repository using the plugin.
   */
  "vienna/cache/put": { params: { key: string; base64: string }; result: null };
}

/** Notifications Vienna sends the plugin. */
export interface FromVienna {
  /**
   * Where the caret is, while one of its panels or views is open; with
   * the version of the text it's in, or null if the plugin has another.
   */
  "vienna/caret": {
    textDocument: { uri: Uri; version: number | null };
    position: Position;
  };
  /**
   * What Aufbau said of a file, if the plugin asks: capability
   * `experimental.vienna.diagnostics`, true (files as they're checked) or
   * "project" (every file, checked when the plugin starts).
   */
  "vienna/diagnostics": {
    textDocument: { uri: Uri; version: number | null };
    diagnostics: Diagnostic[];
  };
  "vienna/panel/didOpen": { panel: string };
  "vienna/panel/didClose": { panel: string };
  /** A message from one of its panels. */
  "vienna/panel/message": { panel: string; message: unknown };
  "vienna/view/didOpen": { view: string };
  "vienna/view/didClose": { view: string };
  "vienna/view/message": { view: string; message: unknown };
}

/**
 * Notifications the plugin sends Vienna: to an open panel or view; or
 * that it's broken.
 */
export interface ToVienna {
  "vienna/panel/message": { panel: string; message: unknown };
  "vienna/view/message": { view: string; message: unknown };
  /**
   * It runs, but broken (its WebAssembly crashed, say), and running it
   * afresh would mend it: Vienna says `message` and offers to restart it.
   * (A worker that stops on an error nothing caught is offered the same.)
   */
  "vienna/failed": { message: string };
}

/** Its server capabilities' `experimental.vienna`. */
export interface ViennaCapabilities {
  diagnostics?: true | "project";
}
