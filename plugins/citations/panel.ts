// The Citations panel: the proof line at the caret, what it cites and what
// cites it. Clicking a line goes there. It runs in Vienna's panel frame,
// which provides `vienna` and Vienna's colours and fonts as CSS variables
// (src/plugins/panel.ts).

import type { FrameVienna } from "@aufbau/vienna-plugin";
import type * as lsp from "vscode-languageserver-protocol";
import { i18n, speak } from "./i18n";
import type { PanelLine, PanelState } from "./panel-state";

declare const vienna: FrameVienna<unknown, unknown>;

speak(vienna.locale);

const style = document.createElement("style");
style.textContent = `
main { padding: 12px 14px; }
.none { color: var(--muted); margin: 0; }
h1 { font: 500 15px var(--mono); margin: 0 0 10px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; margin: 0; }
dt { color: var(--muted); font-size: 13px; }
dd { margin: 0; display: flex; flex-wrap: wrap; gap: 4px 10px; }
dd.quiet { color: var(--muted); font-size: 13px; }
button {
  font: 14px var(--mono); color: var(--ink); background: none;
  border: 0; padding: 0; cursor: pointer;
  text-decoration: underline; text-decoration-color: var(--rule);
  text-underline-offset: 3px;
}
button:hover { color: var(--gold-text); text-decoration-color: currentColor; }
button:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
`;
document.head.append(style);

const main = document.createElement("main");
document.body.append(main);

function go(at: lsp.Position): void {
  vienna.post({ show: at });
}

function lines(lines: PanelLine[], none: string): HTMLElement {
  const dd = document.createElement("dd");
  if (!lines.length) {
    dd.className = "quiet";
    dd.textContent = none;
  }
  for (const line of lines) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = line.label;
    button.addEventListener("click", () => go(line.at));
    dd.append(button);
  }
  return dd;
}

function term(text: string): HTMLElement {
  const dt = document.createElement("dt");
  dt.textContent = text;
  return dt;
}

function render(state: PanelState): void {
  if (state.kind === "none") {
    const p = document.createElement("p");
    p.className = "none";
    p.textContent = i18n.t("Put the caret on a proof line.");
    main.replaceChildren(p);
    return;
  }
  const title = document.createElement("h1");
  title.textContent = state.line.label;
  const list = document.createElement("dl");
  list.append(
    term(
      i18n.t(
        "Cites",
        {},
        {
          comment: "A heading: the proof lines the line at the caret cites.",
        },
      ),
    ),
    lines(
      state.cites,
      i18n.t(
        "no earlier line",
        {},
        {
          comment:
            "Under “Cites”: the line at the caret cites no other line.",
        },
      ),
    ),
    term(
      i18n.t(
        "Cited by",
        {},
        {
          comment:
            "A heading: the proof lines that cite the line at the caret.",
        },
      ),
    ),
    lines(
      state.citedBy,
      state.last
        ? i18n.t(
            "nothing: it proves the theorem",
            {},
            {
              comment:
                "Under “Cited by”: no line cites it, as it's the proof's last line.",
            },
          )
        : i18n.t(
            "nothing",
            {},
            {
              comment:
                "Under “Cited by”: no line cites the line at the caret.",
            },
          ),
    ),
  );
  main.replaceChildren(title, list);
}

render({ kind: "none" });
vienna.onMessage((message) => render(message as PanelState));
