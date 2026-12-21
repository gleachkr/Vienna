// The Kit view: what the worker was given, each said on a line of its own,
// the caret, how the view is placed, and a link back to the editor.

document.body.innerHTML = `
  <ul>
    <li data-probe="list"></li><li data-probe="read"></li>
    <li data-probe="huge"></li><li data-probe="cache"></li>
    <li data-probe="setting"></li><li data-probe="worker"></li>
    <li data-probe="locale"></li><li data-probe="frame-locale"></li>
    <li data-probe="caret"></li><li data-probe="layout"></li>
  </ul>
  <button id="go">Go to part</button>`;

const say = (probe, text) => {
  const li = document.querySelector(`[data-probe="${probe}"]`);
  if (li) li.textContent = text;
};
const placed = (layout) =>
  say(
    "layout",
    layout.detached
      ? "in its own window"
      : layout.split
        ? "beside the editor"
        : "in its place",
  );

placed(vienna.layout);
say(
  "frame-locale",
  `frame: ${vienna.locale}, lang ${document.documentElement.lang}`,
);
vienna.onLayout(placed);
vienna.onMessage((message) => {
  for (const [probe, text] of Object.entries(message.said ?? {}))
    say(probe, text);
  if (message.caret) say("caret", message.caret);
});
document
  .querySelector("#go")
  .addEventListener("click", () => vienna.post({ go: "part" }));
