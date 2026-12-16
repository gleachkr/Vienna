// Quiet highlighting for MM0 theories and Aufbau proof scripts. Structure
// (keywords, line labels, `$` delimiters, underlines) recedes to grey;
// formulas and rule names stay in ink. Color is saved for problems, which
// the diagnostics layer draws.

import {
  HighlightStyle,
  StreamLanguage,
  type StreamParser,
  syntaxHighlighting,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags as t } from "@lezer/highlight";

const KEYWORDS = new Set([
  // MM0
  "sort",
  "term",
  "def",
  "axiom",
  "theorem",
  "notation",
  "infixl",
  "infixr",
  "prefix",
  "coercion",
  "delimiter",
  "provable",
  "strict",
  "free",
  "pure",
  "import",
  "input",
  "output",
  "prec",
  "max",
  "local",
  // Aufbau
  "lemma",
  "include",
  "by",
]);

interface State {
  inMath: boolean;
  /** The previous token was `by`, so the next word names a rule. */
  afterBy: boolean;
}

const parser: StreamParser<State> = {
  name: "aufbau",
  startState: () => ({ inMath: false, afterBy: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.inMath) {
      if (stream.eat("$")) {
        state.inMath = false;
        return "meta";
      }
      stream.eatWhile(/[^$]/);
      return "content";
    }
    if (stream.sol() && stream.match(/^\s*-{3,}\s*$/)) return "meta";
    if (stream.eatSpace()) return null;
    if (stream.match("--")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.eat("$")) {
      state.inMath = true;
      state.afterBy = false;
      return "meta";
    }
    if (stream.match(/^[A-Za-z_][\w.'-]*[?!]?/)) {
      const word = stream.current();
      const next = stream.peek();
      if (state.afterBy) {
        state.afterBy = false;
        return "rule";
      }
      if (word === "by") {
        state.afterBy = true;
        return "keyword";
      }
      if (KEYWORDS.has(word)) return "keyword";
      // A proof line's label: `l1:` at the start of a line.
      if (
        next === ":" &&
        /^\s*$/.test(stream.string.slice(0, stream.start))
      ) {
        stream.next();
        return "label";
      }
      return null;
    }
    if (stream.match(/^"[^"]*"/)) return "string";
    stream.next();
    return null;
  },
  tokenTable: {
    meta: t.processingInstruction,
    content: t.content,
    rule: t.function(t.variableName),
    label: t.labelName,
  },
};

const language = StreamLanguage.define(parser);

const quiet = HighlightStyle.define([
  {
    tag: [t.keyword, t.processingInstruction, t.labelName],
    color: "var(--structure)",
  },
  { tag: t.comment, color: "var(--comment)", fontStyle: "italic" },
  { tag: t.function(t.variableName), fontWeight: "500" },
  { tag: t.string, color: "var(--structure)" },
]);

export function aufbauLanguage(): Extension {
  return [language, syntaxHighlighting(quiet)];
}
