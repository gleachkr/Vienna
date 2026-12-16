// Change markers beside the line numbers, showing how the file differs from
// the repository's version: a green bar for added lines, a gold bar for
// changed ones, and a red wedge where lines were deleted.

import {
  type Extension,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  type EditorView,
  GutterMarker,
  gutter,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { diffLines } from "./diff";

class ChangeMarker extends GutterMarker {
  constructor(readonly kinds: string) {
    super();
  }
  override eq(other: ChangeMarker) {
    return other.kinds === this.kinds;
  }
  override toDOM() {
    const el = document.createElement("div");
    el.className = this.kinds
      .split(" ")
      .map((kind) => `cm-change-${kind}`)
      .join(" ");
    return el;
  }
}

const markerCache = new Map<string, ChangeMarker>();
const marker = (kinds: string) => {
  let m = markerCache.get(kinds);
  if (!m) {
    m = new ChangeMarker(kinds);
    markerCache.set(kinds, m);
  }
  return m;
};

function computeMarkers(
  view: EditorView,
  base: readonly string[],
): RangeSet<GutterMarker> {
  const doc = view.state.doc;
  const current: string[] = [];
  for (const line of doc.iterLines()) current.push(line);
  if (current.length === 0) current.push("");
  const diff = diffLines(base, current);
  const builder = new RangeSetBuilder<GutterMarker>();
  for (let n = 0; n < doc.lines; n++) {
    const kinds: string[] = [];
    const change = diff.lines.get(n);
    if (change) kinds.push(change);
    if (diff.deletedAbove.has(n)) kinds.push("deleted-above");
    if (diff.deletedAtEnd && n === doc.lines - 1) kinds.push("deleted-below");
    if (kinds.length) {
      const line = doc.line(n + 1);
      builder.add(line.from, line.from, marker(kinds.join(" ")));
    }
  }
  return builder.finish();
}

/** Replace the text changes are marked against (after a commit, say). */
export const setChangeBase = StateEffect.define<string>();

// CodeMirror normalizes line breaks, so the base is split the same way.
const splitLines = (text: string) => text.split(/\r\n?|\n/);

export function changeMarkers(baseText: string): Extension {
  const baseField = StateField.define<readonly string[]>({
    create: () => splitLines(baseText),
    update(base, tr) {
      for (const effect of tr.effects)
        if (effect.is(setChangeBase)) return splitLines(effect.value);
      return base;
    },
  });
  const plugin = ViewPlugin.fromClass(
    class {
      markers: RangeSet<GutterMarker>;
      constructor(view: EditorView) {
        this.markers = computeMarkers(view, view.state.field(baseField));
      }
      update(update: ViewUpdate) {
        const base = update.state.field(baseField);
        if (update.docChanged || base !== update.startState.field(baseField))
          this.markers = computeMarkers(update.view, base);
      }
    },
  );
  return [
    baseField,
    plugin,
    gutter({
      class: "cm-changeGutter",
      markers: (view) => view.plugin(plugin)?.markers ?? RangeSet.empty,
    }),
  ];
}
