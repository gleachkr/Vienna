// The page's own text (index.html), in the person's language. The English
// stays in index.html, for when scripts don't run; this replaces it once
// the catalog is in. Text the app sets later anyway (the file list
// toggle's label, the view's split and leave buttons, the search key) is
// translated where it's set.

import { i18n } from "../i18n";
import { escKey } from "../i18n/keys";

/** Translate index.html's fixed text and attributes. */
export function translatePage(): void {
  const close = i18n.t(
    "Close",
    {},
    { comment: "Button: closes a dialog or panel." },
  );
  const detach = i18n.t(
    "Detach",
    {},
    {
      comment:
        "Button: moves a plugin's panel or view into a window of its own.",
    },
  );
  const search = i18n.t(
    "Go to a theorem, file or command",
    {},
    {
      comment: "What the search box finds.",
    },
  );
  const esc = escKey();

  // The welcome screen.
  attr("#open-input", "aria-label", i18n.t("Repository"));
  attr(
    "#open-input",
    "placeholder",
    i18n.t(
      "owner/name, or a repository's URL",
      {},
      {
        comment:
          "Placeholder: a repository, as owner/name on GitHub, or a URL.",
      },
    ),
  );
  text(
    "#open-form button[type=submit]",
    i18n.t(
      "Open (a repository)",
      {},
      {
        message: "Open",
        comment:
          "Disambiguating id; only the word Open is shown. Button: opens the repository typed.",
      },
    ),
  );
  text(
    "#recent-block h2",
    i18n.t("Recent", {}, { comment: "Heading: repositories opened lately." }),
  );
  text(
    "#local-block h2",
    i18n.t(
      "Local",
      {},
      {
        comment: "Heading: projects in a folder on this computer.",
      },
    ),
  );
  text("#open-folder", i18n.t("Open a local project"));
  const examples = document.querySelector("#example-list")
    ?.previousElementSibling as HTMLElement | null | undefined;
  if (examples)
    setText(
      examples,
      i18n.t("Examples", {}, { comment: "Heading: example repositories." }),
    );

  // The workbench.
  text(".search .placeholder", search);
  attr("#files-pane", "aria-label", i18n.t("Files"));
  attr("#outline", "aria-label", i18n.t("Outline"));
  text("#outline-toggle", i18n.t("Outline"));
  attr("#plugin-panel", "aria-label", i18n.t("Plugin panel"));
  text("[data-action=detach-panel]", detach);
  attr(
    "[data-action=detach-panel]",
    "title",
    i18n.t(
      "Into a window of its own",
      {},
      {
        comment:
          "Tooltip of Detach: moves a plugin's panel into a new window.",
      },
    ),
  );
  text("[data-action=close-panel]", close);
  attr("#plugin-view", "aria-label", i18n.t("Plugin view"));
  attr("[data-action=detach-view]", "aria-label", detach);
  attr(
    "[data-action=detach-view]",
    "title",
    i18n.t(
      "Detach, into a window of its own",
      {},
      {
        comment: "Button: moves a plugin's view into a new window.",
      },
    ),
  );

  // The search palette.
  const searchLabel = i18n.t(
    "Search",
    {},
    {
      comment: "Noun: the search box.",
    },
  );
  attr("#palette .palette", "aria-label", searchLabel);
  attr("#palette input", "aria-label", searchLabel);
  attr("#palette input", "placeholder", search);
  attr(
    "#palette-list",
    "aria-label",
    i18n.t("Results", {}, { comment: "The search's results." }),
  );

  // The settings dialog.
  text("#settings-title", i18n.t("Settings"));
  text("#settings [data-close]", close);
  attr(
    "#settings [data-close]",
    "title",
    i18n.t(
      "Close ({key})",
      { key: esc },
      {
        comment: "Tooltip: closes the dialog; {key} is the key that does it.",
      },
    ),
  );
}

function attr(selector: string, name: string, value: string): void {
  document.querySelector(selector)?.setAttribute(name, value);
}

function text(selector: string, value: string): void {
  const el = document.querySelector(selector);
  if (el) setText(el, value);
}

/**
 * Replace an element's text, keeping its child elements (an icon, say):
 * the first non-blank text node takes the text.
 */
function setText(el: Element, value: string): void {
  if (!el.children.length) {
    el.textContent = value;
    return;
  }
  for (const node of el.childNodes)
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
      node.textContent = value;
      return;
    }
}
