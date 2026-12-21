// Keys' names as shortcuts show them, translated (German's Ctrl is "Strg");
// on a Mac, its symbols, which aren't.

import { i18n } from ".";

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export function ctrlKey(): string {
  return i18n.t(
    "Ctrl",
    {},
    { comment: "The Ctrl key's name on the keyboard." },
  );
}

export function shiftKey(): string {
  return i18n.t(
    "Shift",
    {},
    { comment: "The Shift key's name on the keyboard." },
  );
}

export function altKey(): string {
  return i18n.t(
    "Alt",
    {},
    { comment: "The Alt key's name on the keyboard." },
  );
}

export function enterKey(): string {
  return i18n.t(
    "Enter",
    {},
    { comment: "The Enter key's name on the keyboard." },
  );
}

export function escKey(): string {
  return i18n.t(
    "Esc",
    {},
    { comment: "The Esc key's name on the keyboard." },
  );
}

/** "Ctrl " (with its space) or "⌘": what Vienna's shortcuts start with. */
export function modKey(): string {
  return isMac() ? "⌘" : `${ctrlKey()} `;
}
