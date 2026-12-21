// "Fitch": a Vienna plugin showing the proof at the caret as a Fitch proof,
// in a panel where it can be edited as Carnap's users write one. A small
// language server, as every Vienna plugin is (notes/PLUGINS.md); it sees
// the project's .auf and .mm0 files, joins the proof file's theory as
// Aufbau does (theory.ts), reads it with @aufbau/syntax, and works out
// the subproofs from each line's sequent (fitch.ts). It applies to
// theories that declare the Fitch roles.
//
// The panel (panel.ts) shows the proof as Fitch text (reverse.ts) and
// sends back edits to it, which the worker translates (fitch-text.ts,
// forward.ts) and writes into the file over the block's lines, directly:
// its plugin.json asks for the `edit` permission. While the block is what
// the panel's text made it, the panel is given its own text back, not a
// reprint, so what was typed stays as typed.
//
// It asks for Aufbau's diagnostics (`vienna/diagnostics`), and marks the
// steps they fall on (marks.ts).

import { parseSpec, SurfaceLanguage } from "@aufbau/syntax";
import { type AufBlock, aufBlocks } from "@aufbau/vienna-project/auf";
import { type BlockMarks, marksOf } from "@aufbau/vienna-project/marks";
import { joinedTheory, theoryUri } from "@aufbau/vienna-project/theory";
import type * as lsp from "vscode-languageserver-protocol";
import {
  type FitchRoles,
  fitchProof,
  fitchRoles,
  isAssumptionRule,
  ruleShapes,
  spellingFor,
  statementOf,
  tidyFormula,
} from "./fitch";
import type { RuleShape } from "./fitch-text";
import { readFitchText } from "./fitch-text";
import { fitchToAuf } from "./forward";
import { i18n, speak } from "./i18n";
import { fitchSource } from "./reverse";
import type { FitchView, PanelMessage, StepMark } from "./view";

const port = self as unknown as {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
};

const send = (message: object) =>
  port.postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

const texts = new Map<string, { text: string; version: number }>();
let root = "file:///";
const panels = new Set<string>();
let caret: { uri: string; position: lsp.Position } | null = null;
let lastView = "";
/**
 * Aufbau's last report on each file, as marks by block and label: read
 * against the text it was about, so kept while that text is edited.
 */
const marks = new Map<string, Record<string, BlockMarks>>();

/** The last theory read, by its joined text: reading one takes a while. */
let theory: {
  text: string;
  language: SurfaceLanguage;
  roles: FitchRoles | { missing: string[] };
} | null = null;

function theoryFor(aufUri: string): typeof theory | string {
  const mm0 = theoryUri(aufUri);
  const text = joinedTheory(mm0, (uri) => texts.get(uri)?.text, root);
  if (text === null) {
    const name = decodeURIComponent(mm0.slice(mm0.lastIndexOf("/") + 1));
    return i18n.t(
      "No theory for this file: {name} isn't in the project.",
      { name },
      { comment: "name: the theory's file name (logic.mm0)." },
    );
  }
  if (theory?.text !== text) {
    const language = new SurfaceLanguage(parseSpec(text).spec);
    theory = { text, language, roles: fitchRoles(language.spec) };
  }
  return theory;
}

/** A block's proof lines, as they stand in the file's text. */
function bodyOf(text: string, block: AufBlock): string {
  const first = block.lines[0];
  const last = block.lines[block.lines.length - 1];
  if (!first || !last) return "";
  return text
    .split("\n")
    .slice(first.first, last.last + 1)
    .join("\n");
}

const keyOf = (uri: string, name: string) => `${uri}\n${name}`;

/**
 * The panel's edits, per block: the text it asked for, what that made of
 * the block's lines, and where the writing of it stands.
 */
const authored = new Map<
  string,
  {
    fitch: string;
    body: string;
    seq: number;
    state: "sending" | "sent" | "failed";
    tries: number;
  }
>();

function blockAt(text: string, line: number): AufBlock | undefined {
  const blocks = aufBlocks(text);
  return blocks.find((b, i) => {
    const next = blocks[i + 1];
    return b.header <= line && (!next || line < next.header);
  });
}

function view(): FitchView {
  const file = caret && texts.get(caret.uri);
  if (!caret || !file || !caret.uri.endsWith(".auf"))
    return { kind: "none", message: i18n.t("Put the caret in a proof.") };
  const at = caret.position.line;
  const block = blockAt(file.text, at);
  if (!block)
    return { kind: "none", message: i18n.t("Put the caret in a proof.") };
  const found = theoryFor(caret.uri);
  if (typeof found === "string" || !found)
    return { kind: "none", message: found || i18n.t("No theory.") };
  if ("missing" in found.roles) {
    return {
      kind: "none",
      message: i18n.t(
        "This theory doesn't say how to read a Fitch proof: it has no @syntax role {roles}.",
        { roles: found.roles.missing.join(", ") },
        {
          comment:
            "@syntax role is the theory's own syntax (code); roles: the roles missing, as written in code (turnstile, context-join).",
        },
      ),
    };
  }
  const { language, roles } = found;
  const proof = fitchProof(language, roles, block);
  const said = marks.get(caret.uri)?.[block.name];
  const stepMarks: StepMark[] = [];
  block.lines.forEach((line, i) => {
    const mark = said?.lines[line.label];
    if (mark) stepMarks.push({ step: i + 1, ...mark });
  });
  const current = block.lines.findIndex((l) => l.first <= at && at <= l.last);

  // The panel's own text while the block is what it made; else a reading.
  const mine = authored.get(keyOf(caret.uri, block.name));
  const body = bodyOf(file.text, block);
  let source: { text: string; readOnly?: string };
  let seq = 0;
  if (mine && mine.body === body) {
    source = { text: mine.fitch };
    seq = mine.seq;
  } else {
    source = fitchSource(proof.lines);
    // An edit still on its way: not yet the text to show. One that was
    // written, or failed, the file has moved on from (Undo, say).
    if (mine) seq = mine.state === "sending" ? mine.seq - 1 : mine.seq;
  }
  const spec = language.spec;
  // Each rule's shape, by every name a citation may use.
  const shapes: Record<string, RuleShape> = {};
  for (const [rule, shape] of ruleShapes(language, roles)) {
    shapes[rule] = shape;
    for (const alias of spec.rules.get(rule)?.aliases ?? [])
      shapes[alias] = shape;
  }
  return {
    kind: "proof",
    name: block.name,
    statement: statementOf(language, roles, block.name),
    shapes,
    text: source.text,
    ...(source.readOnly ? { readOnly: source.readOnly } : {}),
    seq,
    assumption: [
      roles.assumption,
      ...(spec.rules.get(roles.assumption)?.aliases ?? []),
    ],
    marks: stepMarks,
    ...(said?.block ? { mark: said.block } : {}),
    current: current < 0 ? null : current + 1,
  };
}

/** Tell the open panels what to show, if it changed. */
function update(): void {
  if (!panels.size) return;
  let state: FitchView;
  try {
    state = view();
  } catch (error) {
    state = {
      kind: "none",
      message: i18n.t(
        "This proof couldn't be read: {reason}",
        { reason: error instanceof Error ? error.message : String(error) },
        { comment: "reason: what went wrong, in English." },
      ),
    };
  }
  const json = JSON.stringify(state);
  if (json === lastView) return;
  lastView = json;
  for (const panel of panels)
    send({
      method: "vienna/panel/message",
      params: { panel, message: state },
    });
}

let nextId = 1;
/** Requests of ours awaiting an answer: what to do with it. */
const waiting = new Map<string, (result: unknown) => void>();

function request(
  method: string,
  params: object,
  then?: (result: unknown) => void,
): void {
  const id = `fitch-${nextId++}`;
  if (then) waiting.set(id, then);
  send({ id, method, params });
}

/** Write the panel's text for a block into the file, over its lines. */
function write(uri: string, name: string): void {
  const key = keyOf(uri, name);
  const mine = authored.get(key);
  const file = texts.get(uri);
  const found = theoryFor(uri);
  if (!mine || !file || !found || typeof found === "string") return;
  if ("missing" in found.roles) return;
  const block = aufBlocks(file.text).find((b) => b.name === name);
  if (!block) {
    mine.state = "failed";
    update();
    return;
  }
  const { language, roles } = found;
  const fitch = readFitchText(mine.fitch, (rule) =>
    isAssumptionRule(language.spec, roles, rule),
  );
  const body = fitchToAuf(
    fitch,
    spellingFor(language, roles, name),
  ).lines.join("\n");
  mine.body = body;
  if (bodyOf(file.text, block) === body) {
    mine.state = "sent";
    update();
    return;
  }
  const lines = file.text.split("\n");
  const first = block.lines[0];
  const last = block.lines[block.lines.length - 1];
  let edit: lsp.TextEdit;
  if (first && last) {
    edit = {
      range: {
        start: { line: first.first, character: 0 },
        end: { line: last.last, character: (lines[last.last] ?? "").length },
      },
      newText: body,
    };
  } else if (block.underline + 1 < lines.length) {
    // No lines yet: they go under the dashes.
    const at = { line: block.underline + 1, character: 0 };
    edit = {
      range: { start: at, end: at },
      newText: body ? `${body}\n` : "",
    };
  } else {
    const at = {
      line: block.underline,
      character: (lines[block.underline] ?? "").length,
    };
    edit = {
      range: { start: at, end: at },
      newText: body ? `\n${body}` : "",
    };
  }
  mine.state = "sending";
  mine.tries++;
  const seq = mine.seq;
  request(
    "workspace/applyEdit",
    { label: "Fitch", edit: { changes: { [uri]: [edit] } } },
    (result) => {
      const current = authored.get(key);
      if (!current || current.seq !== seq) return;
      if ((result as lsp.ApplyWorkspaceEditResult | undefined)?.applied)
        current.state = "sent";
      else if (current.tries < 3) {
        // Refused, the file having changed (Vienna has sent the new text
        // by now): write it again over that.
        setTimeout(() => write(uri, name), 50);
        return;
      } else current.state = "failed";
      update();
    },
  );
}

/** A message from the panel. */
function fromPanel(message: PanelMessage): void {
  if (!caret) return;
  if ("show" in message) {
    const file = texts.get(caret.uri);
    const block =
      file && aufBlocks(file.text).find((b) => b.name === message.name);
    const line = block?.lines[message.show - 1];
    if (!line) return;
    const at = { line: line.first, character: line.column };
    request("window/showDocument", {
      uri: caret.uri,
      selection: { start: at, end: at },
      takeFocus: true,
    });
    return;
  }
  if ("tidy" in message) {
    const found = theoryFor(caret.uri);
    if (!found || typeof found === "string") return;
    const { name, formulas } = message.tidy;
    const tidied: FitchView = {
      kind: "tidied",
      formulas: formulas.map(({ line, text }) => ({
        line,
        before: text,
        after: tidyFormula(found.language, name, text),
      })),
    };
    for (const panel of panels)
      send({
        method: "vienna/panel/message",
        params: { panel, message: tidied },
      });
    return;
  }
  const { name, text, seq } = message.edit;
  authored.set(keyOf(caret.uri, name), {
    fitch: text,
    body: "",
    seq,
    state: "sending",
    tries: 0,
  });
  write(caret.uri, name);
}

port.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const { id, method, params } = message;
  if (!method) {
    // An answer to a request of ours.
    const then = waiting.get(id);
    waiting.delete(id);
    then?.(message.result);
    return;
  }
  switch (method) {
    case "initialize":
      speak(params?.locale);
      if (typeof params?.rootUri === "string") root = params.rootUri;
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            experimental: { vienna: { diagnostics: true } },
          },
          serverInfo: { name: "fitch", version: "0.2.0" },
        },
      });
      return;
    case "textDocument/didOpen": {
      const { uri, text, version } = params.textDocument;
      texts.set(uri, { text, version });
      update();
      return;
    }
    case "textDocument/didChange": {
      const { uri, version } = params.textDocument;
      const changes = params.contentChanges as Array<{ text: string }>;
      const text = changes[changes.length - 1]?.text;
      if (typeof text === "string") texts.set(uri, { text, version });
      update();
      return;
    }
    case "textDocument/didClose":
      texts.delete(params.textDocument.uri);
      return;
    case "vienna/diagnostics": {
      const { uri, version } = params.textDocument;
      const file = texts.get(uri);
      // About a text this plugin no longer has: keep the marks it has.
      if (!file || version !== file.version) return;
      marks.set(uri, marksOf(file.text, params.diagnostics));
      update();
      return;
    }
    case "vienna/panel/didOpen":
      panels.add(params.panel);
      lastView = "";
      update();
      return;
    case "vienna/panel/didClose":
      panels.delete(params.panel);
      return;
    case "vienna/panel/message":
      fromPanel(params.message as PanelMessage);
      return;
    case "vienna/caret":
      caret = { uri: params.textDocument.uri, position: params.position };
      update();
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    default:
      if (id !== undefined && method)
        send({ id, error: { code: -32601, message: `No ${method} here.` } });
  }
};
