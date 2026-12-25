// "Git": a Vienna plugin for getting about a repository. Its panel draws
// the tree of commits, its branches and tags on it, and lists the stashes;
// its command opens the forge's page for merging the branch. A small
// language server, as every Vienna plugin is (notes/PLUGINS.md), that
// sees no files: everything comes from Vienna, by the `git` permission's
// requests (`vienna/git/…`), and committing stays Vienna's own.
//
// The panel (panel.ts) gets a PanelState whenever something in it
// changes, and sends back what's clicked (FromPanel).

import type { GitCommit, GitHead, Requests } from "@aufbau/vienna-plugin";
import { missing, visible } from "./graph";
import { i18n, speak } from "./i18n";
import {
  type FromPanel,
  type PanelState,
  tipsOf,
  trunkOf,
} from "./panel-state";

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

let nextId = 1;
const waiting = new Map<
  string,
  { resolve(result: unknown): void; reject(error: Error): void }
>();

function request<M extends keyof Requests>(
  method: M,
  params: Requests[M]["params"],
): Promise<Requests[M]["result"]> {
  const id = `git-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve, reject) =>
    waiting.set(id, {
      resolve: resolve as (result: unknown) => void,
      reject,
    }),
  );
}

const state: PanelState = {
  reading: false,
  stashes: [],
  problem: null,
};
let open = false;

/** The state as last shown: one unchanged isn't drawn over a click. */
let shown = "";

function show(): void {
  const json = JSON.stringify(state);
  if (!open || json === shown) return;
  shown = json;
  send({
    method: "vienna/panel/message",
    params: { panel: "git", message: state },
  });
}

/** Do something, saying in the panel what goes wrong. */
async function attempt(run: () => Promise<unknown>): Promise<void> {
  const before = state.problem;
  try {
    await run();
    // One said by something else meanwhile stays.
    if (state.problem === before) state.problem = null;
  } catch (error) {
    state.problem = error instanceof Error ? error.message : String(error);
  }
  show();
}

/** The commits read, by id. */
const commits = new Map<string, GitCommit>();

/** Read a page of the history from `ref`, unless it's in the tree. */
async function read(ref: string): Promise<void> {
  if (commits.has(ref)) return;
  const log = await request("vienna/git/log", { ref });
  for (const commit of log?.commits ?? []) commits.set(commit.id, commit);
  state.commits = log && [...commits.values()];
}

/** Read the histories of the branches in the tree, the main ones first. */
async function readTree(): Promise<void> {
  const { head, refs } = state;
  if (!head || !refs) return;
  const tips = tipsOf(head, refs);
  state.reading = true;
  try {
    await Promise.all(tips.slice(0, 2).map(read));
    show();
    if (state.commits !== null) await Promise.all(tips.slice(2).map(read));
  } finally {
    state.reading = false;
  }
}

/** How many histories "Older commits" reads at most. */
const OLDER = 4;

/** Go on from where the tree breaks off, at its newest ends first. */
async function older(): Promise<void> {
  const { head, refs } = state;
  if (!head || !refs) return;
  for (let i = 0; i < OLDER; i++) {
    const next = missing(
      visible([...commits.values()], trunkOf(refs), head.commit),
    ).find((id) => !commits.has(id));
    if (!next) return;
    await read(next);
    // Not given, though it's a parent: asking again won't help.
    if (!commits.has(next)) return;
  }
}

/** Everything, for a panel just opened: each part shown as it comes. */
async function refresh(): Promise<void> {
  await attempt(async () => {
    state.head = await request("vienna/git/head", null);
    if (!state.head) return;
    state.stashes = await request("vienna/git/stash/list", null);
    show();
    state.refs = await request("vienna/git/refs", null);
    await readTree();
  });
}

/** Edits made or committed: a commit moves the branch, and is in the tree. */
async function changed(): Promise<void> {
  if (!open || !state.head) return;
  const before = state.head;
  await attempt(async () => {
    const head = await request("vienna/git/head", null);
    if (head && head.commit !== before.commit) {
      if (state.commits !== null) await read(head.commit);
      if (state.refs)
        state.refs = {
          ...state.refs,
          branches: state.refs.branches.map((b) =>
            b.name === head.ref ? { ...b, commit: head.commit } : b,
          ),
        };
    }
    state.head = head;
  });
}

/** The command, by its title: known once the forge is. */
let mergeCommand: string | null = null;

function commandFor(head: GitHead | null): string | null {
  switch (head?.forge.kind) {
    case "github":
    case "forgejo":
      return i18n.t(
        "Open a pull request on {forge}…",
        { forge: head.forge.name },
        {
          comment:
            "A command, and a button: opens the forge's page (GitHub's, say) for merging the branch, in a new tab.",
        },
      );
    case "gitlab":
      return i18n.t(
        "Open a merge request on {forge}…",
        { forge: head.forge.name },
        {
          comment:
            "A command, and a button: GitLab's name for a pull request.",
        },
      );
    default:
      return null;
  }
}

/** Offer the command, where the repository is on a forge. */
async function offerCommand(): Promise<void> {
  const head = await request("vienna/git/head", null);
  mergeCommand = commandFor(head);
  if (!mergeCommand) return;
  await new Promise<unknown>((resolve, reject) => {
    const id = `git-${nextId++}`;
    waiting.set(id, { resolve, reject });
    send({
      id,
      method: "client/registerCapability",
      params: {
        registrations: [
          {
            id: "git-merge-request",
            method: "workspace/executeCommand",
            registerOptions: { commands: [mergeCommand] },
          },
        ],
      },
    });
  });
}

function fromPanel(message: FromPanel): void {
  void attempt(async () => {
    switch (message.ask) {
      case "open":
        return request("vienna/git/open", { ref: message.ref });
      case "older":
        return older();
      case "mergeRequest":
        return request("vienna/git/mergeRequest", null);
      case "stash":
        return request("vienna/git/stash/push", { name: message.name });
      case "pop":
        return request("vienna/git/stash/pop", { id: message.id });
      case "drop":
        await request("vienna/git/stash/drop", { id: message.id });
        state.stashes = await request("vienna/git/stash/list", null);
    }
  });
}

port.onmessage = (event) => {
  const { id, method, params, result, error } = JSON.parse(event.data);
  if (!method) {
    const waiter = waiting.get(id);
    waiting.delete(id);
    if (error) waiter?.reject(new Error(error.message));
    else waiter?.resolve(result);
    return;
  }
  switch (method) {
    case "initialize":
      speak(params?.locale);
      send({
        id,
        result: {
          capabilities: {},
          serverInfo: { name: "git", version: "0.1.0" },
        },
      });
      return;
    case "initialized":
      // Without it, the panel still says what's wrong.
      offerCommand().catch(() => {});
      return;
    case "vienna/panel/didOpen":
      open = true;
      shown = "";
      void refresh();
      return;
    case "vienna/panel/didClose":
      open = false;
      return;
    case "vienna/panel/message":
      fromPanel(params.message as FromPanel);
      return;
    case "vienna/git/didChange":
      void changed();
      return;
    case "workspace/executeCommand":
      if (params?.command !== mergeCommand) {
        send({ id, error: { code: -32602, message: "No such command." } });
        return;
      }
      request("vienna/git/mergeRequest", null).then(
        () => send({ id, result: null }),
        (reason: Error) =>
          send({ id, error: { code: -32603, message: reason.message } }),
      );
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    default:
      // A request this server doesn't know.
      if (id !== undefined)
        send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
};
