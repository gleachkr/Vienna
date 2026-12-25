// A plugin's `plugin.json`, as its author writes it. Vienna reads it from
// the URL a repository's `vienna.toml` names (or the `plugin.json` in the
// folder it names), and fetches every file it names relative to it.

/** The API this package describes; `api` in a plugin.json. Unstable: v0. */
export const API = 1;

export interface PluginJson {
  /** As people see it, in the consent dialog and elsewhere (else the folder's name). */
  name?: string;
  version?: string;
  /** The API it's written for: {@link API}. */
  api: number;
  /** The worker's script, a classic script, relative to the plugin.json. */
  main: string;
  /**
   * The repository's files it sees, as globs (`*.typ`, `**`, `*` for
   * every one). It's sent their text (LSP's didOpen/didChange) if Vienna
   * has it as text, and may read any of them by `vienna/readFile`.
   */
  files?: string[];
  /** Hosts it may reach (`cdn.example.org`, `*.example.org`, `*` for any). */
  network?: string[];
  /** Panels, on the right of the editor: each its own script. */
  panels?: FrameJson[];
  /** Views, in place of the editor or beside it: each its own script. */
  views?: FrameJson[];
  /** What it may do beyond what every plugin may. */
  permissions?: Permission[];
  /** Its settings, as JSON Schema, in VS Code's `contributes.configuration` shape. */
  configuration?: { properties: Record<string, SettingJson> };
  /** Files Vienna fetches for it, each pinned by hash: a compiler, say. */
  resources?: ResourceJson[];
  /** File types it adds to the project, beyond `.mm0` and `.auf`. */
  languages?: LanguageJson[];
  /**
   * Its words for people in other languages, by language (`de`), each
   * keyed by the English as written here: its `name`, its panels' and
   * views' titles, and its settings' titles, descriptions and choices.
   * The builder fills it from the plugin's catalogs (`locales/`).
   */
  translations?: Record<string, Record<string, string>>;
}

/**
 * `edit`: its `workspace/applyEdit` changes files directly (else its
 * edits are offered as suggestions). `cache`: it may keep files in this
 * browser between visits (`vienna/cache/put`). `git`: it sees the
 * repository's branches, tags and history, opens them, and sets the
 * person's edits aside (`vienna/git/…`); it can't commit.
 */
export type Permission = "edit" | "cache" | "git";

export interface FrameJson {
  /** Named in `vienna/panel/…` and `vienna/view/…` messages. */
  id: string;
  title: string;
  /** Its script, a classic script, relative to the plugin.json. */
  main: string;
}

/**
 * A file at `url` (absolute, or relative to the plugin.json) whose SHA-256
 * is `sha256`, lowercase hex. `size`, in bytes, is said when Vienna asks
 * to run the plugin and checked as the file comes: give it.
 */
export interface ResourceJson {
  url: string;
  sha256: string;
  size?: number;
}

/** `{ id: "typst", extensions: [".typ"] }`. */
export interface LanguageJson {
  id: string;
  extensions: string[];
}

/**
 * A setting: the settings dialog draws a choice (`enum`), a switch
 * (`boolean`), a number (`number`, `integer`) or a line of text
 * (`string`); one of another kind isn't drawn, but its value still
 * reaches the plugin.
 */
export interface SettingJson {
  type?: string;
  title?: string;
  description?: string;
  default?: unknown;
  enum?: Array<string | number>;
  enumItemLabels?: string[];
  enumDescriptions?: string[];
  minimum?: number;
  maximum?: number;
  [more: string]: unknown;
}

/** A word for people in a plugin.json, and what it is, for a translator. */
export interface PluginJsonWord {
  text: string;
  comment: string;
}

/**
 * Its words for people, which `translations` may give in other languages:
 * its name, its panels' and views' titles, its settings' titles,
 * descriptions and choices. What Vienna translates, and what the builder
 * looks up in a plugin's catalogs (build.ts, lingui.ts).
 */
export function pluginJsonWords(json: PluginJson): PluginJsonWord[] {
  const words: PluginJsonWord[] = [];
  const add = (text: unknown, comment: string) => {
    if (typeof text === "string" && text) words.push({ text, comment });
  };
  add(json.name, "plugin.json: the plugin's name.");
  for (const panel of json.panels ?? [])
    add(panel.title, "plugin.json: a panel's title.");
  for (const view of json.views ?? [])
    add(view.title, "plugin.json: a view's title.");
  for (const setting of Object.values(json.configuration?.properties ?? {})) {
    add(setting.title, "plugin.json: a setting's name.");
    add(setting.description, "plugin.json: what a setting does.");
    for (const label of setting.enumItemLabels ?? [])
      add(label, "plugin.json: one of a setting's choices.");
    for (const description of setting.enumDescriptions ?? [])
      add(description, "plugin.json: what one of a setting's choices does.");
  }
  return words;
}
