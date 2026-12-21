// Settings: per-browser preferences kept in localStorage. Each setting is
// declared once in SETTINGS, which the settings dialog renders from, so a new
// setting is one entry here plus whatever reacts to it. Its words are
// getters, translated when read: SETTINGS is made before the catalog is in.

import { i18n } from "./i18n";
import {
  LOCALE_NAMES,
  PSEUDO_LOCALE,
  SELECTABLE_LOCALES,
  type SupportedLocale,
} from "./i18n/locales";

export interface Settings {
  theme: "system" | "light" | "dark";
  /** A language, or "browser": the browser's (i18n/locales.ts). */
  language: "browser" | SupportedLocale;
}

export interface ChoiceSetting<K extends keyof Settings> {
  key: K;
  section: string;
  label: string;
  description?: string;
  choices: ReadonlyArray<{ value: Settings[K]; label: string }>;
  /** Values kept though not offered. */
  unlisted?: ReadonlyArray<Settings[K]>;
}

export const SETTINGS: ReadonlyArray<ChoiceSetting<keyof Settings>> = [
  {
    key: "theme",
    get section() {
      return i18n.t("Appearance", {}, { comment: "A settings section." });
    },
    get label() {
      return i18n.t("Theme", {}, { comment: "The colour theme setting." });
    },
    choices: [
      {
        value: "system",
        get label() {
          return i18n.t(
            "System",
            {},
            { comment: "Theme choice: follow the operating system's." },
          );
        },
      },
      {
        value: "light",
        get label() {
          return i18n.t("Light", {}, { comment: "Theme choice." });
        },
      },
      {
        value: "dark",
        get label() {
          return i18n.t("Dark", {}, { comment: "Theme choice." });
        },
      },
    ],
  },
  {
    key: "language",
    get section() {
      return i18n.t("Language", {}, { comment: "A settings section." });
    },
    get label() {
      return i18n.t("Vienna's language");
    },
    get description() {
      return i18n.t("Changing it reloads Vienna.");
    },
    choices: [
      {
        value: "browser",
        get label() {
          return i18n.t(
            "Match my browser",
            {},
            { comment: "Language choice: the browser's language." },
          );
        },
      },
      // Each named in itself, untranslated.
      ...SELECTABLE_LOCALES.map((value) => ({
        value,
        label: LOCALE_NAMES[value],
      })),
    ],
    unlisted: [PSEUDO_LOCALE],
  },
];

const DEFAULTS: Settings = { theme: "system", language: "browser" };
const STORAGE_KEY = "vienna:settings";

/** Keep only values a setting actually allows. */
export function sanitize(raw: unknown): Settings {
  const result: Settings = { ...DEFAULTS };
  if (!raw || typeof raw !== "object") return result;
  const record = raw as Record<string, unknown>;
  for (const setting of SETTINGS) {
    const value = record[setting.key];
    if (
      setting.choices.some((choice) => choice.value === value) ||
      setting.unlisted?.includes(value as never)
    ) {
      (result as unknown as Record<string, unknown>)[setting.key] = value;
    }
  }
  return result;
}

let current: Settings = load();
const listeners = new Set<(settings: Settings) => void>();

function load(): Settings {
  try {
    return sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return { ...DEFAULTS };
  }
}

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = sanitize({ ...current, ...patch });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Unsaved settings still apply for this session.
  }
  for (const listener of listeners) listener(current);
}

export function onSettingsChange(
  listener: (settings: Settings) => void,
): void {
  listeners.add(listener);
}

/** Apply the theme: "system" follows the operating system. */
export function applyTheme(settings: Settings = current): void {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
}
