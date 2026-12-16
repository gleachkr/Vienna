// Settings: per-browser preferences kept in localStorage. Each setting is
// declared once in SETTINGS, which the settings dialog renders from, so a new
// setting is one entry here plus whatever reacts to it.

export interface Settings {
  theme: "system" | "light" | "dark";
}

export interface ChoiceSetting<K extends keyof Settings> {
  key: K;
  section: string;
  label: string;
  description?: string;
  choices: ReadonlyArray<{ value: Settings[K]; label: string }>;
}

export const SETTINGS: ReadonlyArray<ChoiceSetting<keyof Settings>> = [
  {
    key: "theme",
    section: "Appearance",
    label: "Theme",
    choices: [
      { value: "system", label: "System" },
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ],
  },
];

const DEFAULTS: Settings = { theme: "system" };
const STORAGE_KEY = "vienna:settings";

/** Keep only values a setting actually allows. */
export function sanitize(raw: unknown): Settings {
  const result: Settings = { ...DEFAULTS };
  if (!raw || typeof raw !== "object") return result;
  const record = raw as Record<string, unknown>;
  for (const setting of SETTINGS) {
    const value = record[setting.key];
    if (setting.choices.some((choice) => choice.value === value)) {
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
