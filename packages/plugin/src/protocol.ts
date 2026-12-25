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

  // With permission `git`. The last five only while one of its panels or
  // views is open, or a command of its runs; those that open a place, or
  // move edits, open the page afresh (a panel open is opened again).

  /** What's open; null if it's a folder, without git. */
  "vienna/git/head": { params: null; result: GitHead | null };
  "vienna/git/refs": { params: null; result: GitRefs };
  /**
   * The commits reached from a ref, newest first, a page at a time (from
   * 1); null on a plain git server, which can't say.
   */
  "vienna/git/log": {
    params: { ref: string; page?: number };
    result: { commits: GitCommit[]; more: boolean } | null;
  };
  /** Edits set aside, newest first: in this browser, not in git. */
  "vienna/git/stash/list": { params: null; result: GitStash[] };
  /** Open a branch, tag or commit; edits stay with the one they're on. */
  "vienna/git/open": { params: { ref: string }; result: null };
  /**
   * The forge's page for merging the branch open (from the default branch,
   * its list of such requests), in a new tab.
   */
  "vienna/git/mergeRequest": { params: null; result: null };
  /** Set aside every edit to the ref open. */
  "vienna/git/stash/push": { params: { name?: string }; result: null };
  /** Put a stash's edits on the ref open, whichever they came from. */
  "vienna/git/stash/pop": { params: { id: string }; result: null };
  /** Delete a stash, once the person confirms: whether they did. */
  "vienna/git/stash/drop": { params: { id: string }; result: boolean };
}

export interface GitHead {
  /** The branch, tag or commit open. */
  ref: string;
  /** Its commit. */
  commit: string;
  /** What it's on: `git` is a server with no forge, and no requests. */
  forge: { kind: "github" | "gitlab" | "forgejo" | "git"; name: string };
  /** The files with edits not committed. */
  edited: string[];
}

export interface GitRefs {
  branches: Array<{ name: string; commit: string }>;
  tags: Array<{ name: string; commit: string }>;
  /** The default branch. */
  default: string;
  /** There are more than these. */
  truncated: boolean;
}

export interface GitCommit {
  id: string;
  /** The commits it was made on: two or more for a merge, none at first. */
  parents: string[];
  /** The message's first line. */
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
}

export interface GitStash {
  id: string;
  /** What the person called it, or "". */
  name: string;
  /** The ref the edits were made on. */
  ref: string;
  /** Milliseconds since 1970. */
  created: number;
  files: string[];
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
  /** What `vienna/git/head` answers changed (permission `git`). */
  "vienna/git/didChange": Record<string, never>;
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
