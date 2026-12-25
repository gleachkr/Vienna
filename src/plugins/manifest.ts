// A repository's plugins, from its `vienna.toml`, and each plugin's own
// `plugin.json`. See notes/PLUGINS.md. A plugin is named by URL: Vienna's
// own are served from its site like anyone else's, and none ship inside
// the app.

import { API } from "@aufbau/vienna-plugin";
import { parse } from "smol-toml";
import { i18n } from "../i18n";
import { type ConfigSpec, parseConfiguration } from "./configuration";
import { repositoryUrl } from "./repository";

/**
 * The API version this Vienna speaks; a plugin.json names the one it
 * needs. @aufbau/vienna-plugin's: unstable while it's 1 (v0).
 */
export const API_VERSION = API;

/** A plugin as the manifest names it. */
export interface PluginRef {
  /** Its key in the manifest: `[plugins.<name>]`. */
  name: string;
  /**
   * Where its `plugin.json` is, which also names it for what this browser
   * keeps (consent, settings, its cache): its URL, or for a plugin in the
   * repository itself, one only Vienna reads (repository.ts).
   */
  descriptor: string;
  /** The folder it's in, for one in the repository itself. */
  path?: string;
  /** Passed to the plugin as they are (`initializationOptions`). */
  settings: unknown;
}

export interface Manifest {
  plugins: PluginRef[];
  /** What couldn't be read, in words, one entry per thing. */
  problems: string[];
}

/** A plugin.json or vienna.toml key, as messages show it. */
const code = (key: string) => `\`${key}\``;

/** Whether Vienna fetches from `url`: https, or http on this computer. */
function fetchable(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

/**
 * The `plugin.json` a manifest's `url` names: the URL itself when it names
 * the file, else `plugin.json` in the folder it names.
 */
export function descriptorUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.pathname.endsWith(".json")) return parsed.href;
  if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
  return new URL("plugin.json", parsed).href;
}

/**
 * A `path` in vienna.toml, tidied: a folder under vienna.toml's own, never
 * outside it. Null if it isn't one.
 */
function folderPath(path: string): string | null {
  const parts = path.split("/").filter((part) => part && part !== ".");
  return !path.startsWith("/") && parts.length && !parts.includes("..")
    ? parts.join("/")
    : null;
}

/** Where a manifest is: its repository's key, and its folder in it. */
export interface ManifestPlace {
  repo: string;
  /** With its slash, or empty. */
  folder: string;
}

export function parseManifest(
  text: string,
  place: ManifestPlace = { repo: "", folder: "" },
): Manifest {
  const problems: string[] = [];
  let data: Record<string, unknown>;
  try {
    data = parse(text) as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plugins: [],
      problems: [
        i18n.t("vienna.toml can't be read: {reason}", {
          reason: message.split("\n")[0],
        }),
      ],
    };
  }
  const table = data.plugins;
  if (table === undefined) return { plugins: [], problems };
  if (!isRecord(table)) {
    return {
      plugins: [],
      problems: [
        i18n.t("vienna.toml: {field} isn't a table.", {
          field: code("plugins"),
        }),
      ],
    };
  }
  const plugins: PluginRef[] = [];
  for (const [name, entry] of Object.entries(table)) {
    if (!isRecord(entry)) {
      problems.push(i18n.t('Plugin "{name}" isn\'t a table.', { name }));
      continue;
    }
    if (typeof entry.path === "string" && entry.url === undefined) {
      const path = folderPath(entry.path);
      if (path === null) {
        problems.push(
          i18n.t(
            'Plugin "{name}": "{path}" isn\'t a folder inside the project.',
            { name, path: entry.path },
          ),
        );
        continue;
      }
      plugins.push({
        name,
        descriptor: repositoryUrl(
          place.repo,
          `${place.folder}${path}/plugin.json`,
        ),
        path,
        settings: entry.settings ?? null,
      });
      continue;
    }
    if (typeof entry.url !== "string") {
      problems.push(
        i18n.t('Plugin "{name}" has no {url} or {path}.', {
          name,
          url: code("url"),
          path: code("path"),
        }),
      );
      continue;
    }
    let descriptor: string;
    try {
      descriptor = descriptorUrl(entry.url);
    } catch {
      problems.push(
        i18n.t('Plugin "{name}": "{url}" isn\'t a URL.', {
          name,
          url: entry.url,
        }),
      );
      continue;
    }
    if (!fetchable(new URL(descriptor))) {
      problems.push(
        i18n.t(
          'Plugin "{name}": Vienna loads plugins only over https (or http from this computer).',
          { name },
        ),
      );
      continue;
    }
    plugins.push({ name, descriptor, settings: entry.settings ?? null });
  }
  return { plugins, problems };
}

/** A plugin's `plugin.json`, checked. */
export interface Descriptor {
  /** As people see it. */
  title: string;
  version: string;
  api: number;
  /** The worker script, relative to the descriptor. */
  main: string;
  /** The files it wants to see, as globs. */
  files: string[];
  /** Hosts it may reach; `*` for any. */
  network: string[];
  /** Panels it can draw in, each its own script. */
  panels: PanelSpec[];
  /** Whole-window views it can draw in, each its own script. */
  views: ViewSpec[];
  /**
   * What it may do beyond what every plugin may: `edit`, change files
   * directly; `cache`, keep files in this browser between visits
   * (`vienna/cache/put`).
   */
  permissions: Permission[];
  /** Its settings, for the settings dialog (configuration.ts). */
  configuration: ConfigSpec[];
  /**
   * Files it needs that Vienna fetches for it, each pinned by its hash:
   * a compiler, say, too large to send with the plugin.
   */
  resources: ResourceSpec[];
  /** File types it adds to the project, beyond `.mm0` and `.auf`. */
  languages: LanguageSpec[];
}

/**
 * A file a plugin needs, at `url` (absolute, or relative to its
 * plugin.json), whose SHA-256 must be `sha256`. Vienna fetches it, checks
 * it, keeps it, and hands it to the plugin (`vienna.resource(url)`).
 */
export interface ResourceSpec {
  url: string;
  /** Lowercase hex. */
  sha256: string;
  /** Its size in bytes, if given: said when asking, checked when fetched. */
  size?: number;
}

/** A kind of file a plugin adds: `{ id: "typst", extensions: [".typ"] }`. */
export interface LanguageSpec {
  id: string;
  /** Each with its dot. */
  extensions: string[];
}

/** The permissions a plugin may ask for. */
export const PERMISSIONS = ["edit", "cache", "git"] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** A panel a plugin declares: shown on the right, drawn by `main`. */
export interface PanelSpec {
  id: string;
  title: string;
  /** The panel's script, relative to the descriptor. */
  main: string;
}

/** A view a plugin declares: in place of the editor, drawn by `main`. */
export type ViewSpec = PanelSpec;

/** A host name for a content security policy: nothing that could break out. */
const HOST = /^(\*|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?)$/i;

/**
 * `parseDescriptor(text, name, locale)`: the plugin.json in `text`, its
 * words for people in `locale`'s language where its `translations` have
 * them (see `translated`).
 */
export function parseDescriptor(
  text: string,
  name: string,
  locale = i18n.locale,
): Descriptor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(i18n.t("{name}'s plugin.json isn't JSON.", { name }));
  }
  if (!isRecord(parsed))
    throw new Error(
      i18n.t("{name}'s plugin.json isn't an object.", { name }),
    );
  const data = translated(parsed, locale, name);
  const strings = (key: string): string[] => {
    const value = data[key] ?? [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string"))
      throw new Error(
        i18n.t("{name}'s plugin.json: {field} isn't a list of strings.", {
          name,
          field: code(key),
        }),
      );
    return value as string[];
  };
  const api = data.api;
  if (api !== API_VERSION) {
    throw new Error(
      i18n.t(
        "{name} needs version {needed} of Vienna's plugin API; this Vienna has version {version}.",
        { name, needed: String(api), version: API_VERSION },
      ),
    );
  }
  if (typeof data.main !== "string" || !data.main)
    throw new Error(
      i18n.t("{name}'s plugin.json has no {field}.", {
        name,
        field: code("main"),
      }),
    );
  const network = strings("network");
  const bad = network.find((host) => !HOST.test(host));
  if (bad)
    throw new Error(
      i18n.t("{name}'s plugin.json: \"{host}\" isn't a host.", {
        name,
        host: bad,
      }),
    );
  return {
    title: typeof data.name === "string" && data.name ? data.name : name,
    version: typeof data.version === "string" ? data.version : "",
    api,
    main: data.main,
    files: strings("files"),
    network,
    panels: framesOf(data.panels, name, "panels"),
    views: framesOf(data.views, name, "views"),
    permissions: permissionsOf(strings("permissions"), name),
    configuration: parseConfiguration(data.configuration, name),
    resources: resourcesOf(data.resources, name),
    languages: languagesOf(data.languages, name),
  };
}

/**
 * A plugin.json with its words for people in `locale`'s language: its
 * name, its panels' and views' titles, and its settings' titles,
 * descriptions and choices, each as `translations[locale]` has it, keyed
 * by the English (a language's own table, else its primary subtag's:
 * `de` for `de-AT`), else as written.
 */
function translated(
  data: Record<string, unknown>,
  locale: string,
  name: string,
): Record<string, unknown> {
  const all = data.translations;
  if (all === undefined) return data;
  if (
    !isRecord(all) ||
    Object.values(all).some(
      (table) =>
        !isRecord(table) ||
        Object.values(table).some((text) => typeof text !== "string"),
    )
  )
    throw new Error(
      i18n.t(
        "{name}'s plugin.json: {field} isn't an object of languages, each of English text to its translation.",
        { name, field: code("translations") },
      ),
    );
  const table = (all[locale] ?? all[locale.split("-")[0] ?? ""]) as
    | Record<string, string>
    | undefined;
  if (!table) return data;
  const one = (text: unknown) =>
    typeof text === "string" && Object.hasOwn(table, text)
      ? table[text]
      : text;
  const each = (texts: unknown) =>
    Array.isArray(texts) ? texts.map(one) : texts;
  const frames = (list: unknown) =>
    Array.isArray(list)
      ? list.map((frame) =>
          isRecord(frame) ? { ...frame, title: one(frame.title) } : frame,
        )
      : list;
  const out: Record<string, unknown> = {
    ...data,
    name: one(data.name),
    panels: frames(data.panels),
    views: frames(data.views),
  };
  const configuration = data.configuration;
  if (isRecord(configuration) && isRecord(configuration.properties)) {
    const properties: Record<string, unknown> = {};
    for (const [key, setting] of Object.entries(configuration.properties))
      properties[key] = isRecord(setting)
        ? {
            ...setting,
            title: one(setting.title),
            description: one(setting.description),
            enumItemLabels: each(setting.enumItemLabels),
            enumDescriptions: each(setting.enumDescriptions),
          }
        : setting;
    out.configuration = { ...configuration, properties };
  }
  return out;
}

const SHA256 = /^[0-9a-f]{64}$/;

function resourcesOf(value: unknown, name: string): ResourceSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new Error(
      i18n.t("{name}'s plugin.json: {field} isn't a list.", {
        name,
        field: code("resources"),
      }),
    );
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.url !== "string" || !entry.url)
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has an entry without a {property}.",
          { name, field: code("resources"), property: code("url") },
        ),
      );
    const sha256 =
      typeof entry.sha256 === "string" ? entry.sha256.toLowerCase() : "";
    if (!SHA256.test(sha256))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} gives {url} no {property} (64 hex digits).",
          {
            name,
            field: code("resources"),
            url: entry.url,
            property: code("sha256"),
          },
        ),
      );
    if (entry.size === undefined) return { url: entry.url, sha256 };
    const size = entry.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} gives {url} a {property} that isn't a number of bytes.",
          {
            name,
            field: code("resources"),
            url: entry.url,
            property: code("size"),
          },
        ),
      );
    return { url: entry.url, sha256, size };
  });
}

const LANGUAGE_ID = /^[a-z][a-z0-9-]*$/;
const EXTENSION = /^\.[a-z0-9]+(\.[a-z0-9]+)*$/i;
/** Aufbau's own: no plugin takes them over. */
const RESERVED = [".mm0", ".auf", ".toml"];

function languagesOf(value: unknown, name: string): LanguageSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new Error(
      i18n.t("{name}'s plugin.json: {field} isn't a list.", {
        name,
        field: code("languages"),
      }),
    );
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string")
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has an entry without an {property}.",
          { name, field: code("languages"), property: code("id") },
        ),
      );
    if (!LANGUAGE_ID.test(entry.id))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has \"{id}\", which isn't a language id.",
          { name, field: code("languages"), id: entry.id },
        ),
      );
    const extensions = entry.extensions;
    if (
      !Array.isArray(extensions) ||
      !extensions.length ||
      extensions.some((e) => typeof e !== "string" || !EXTENSION.test(e))
    )
      throw new Error(
        i18n.t(
          '{name}\'s plugin.json: {field} gives {id} no extensions such as ".typ".',
          { name, field: code("languages"), id: entry.id },
        ),
      );
    const taken = (extensions as string[]).find((e) =>
      RESERVED.includes(e.toLowerCase()),
    );
    if (taken)
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} claims {extension}, which is Aufbau's.",
          { name, field: code("languages"), extension: taken },
        ),
      );
    return {
      id: entry.id,
      extensions: (extensions as string[]).map((e) => e.toLowerCase()),
    };
  });
}

/** A permission this Vienna doesn't know refuses the plugin: never ignored. */
function permissionsOf(asked: string[], name: string): Permission[] {
  const unknown = asked.find(
    (p) => !(PERMISSIONS as readonly string[]).includes(p),
  );
  if (unknown)
    throw new Error(
      i18n.t(
        '{name} asks for the permission "{permission}", which this Vienna doesn\'t have.',
        { name, permission: unknown },
      ),
    );
  return [...new Set(asked)] as Permission[];
}

/** Its panels, or its views: the same shape. */
function framesOf(
  value: unknown,
  name: string,
  key: "panels" | "views",
): PanelSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new Error(
      i18n.t("{name}'s plugin.json: {field} isn't a list.", {
        name,
        field: code(key),
      }),
    );
  const panels = value.map((panel): PanelSpec => {
    if (!isRecord(panel))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has an entry that isn't an object.",
          { name, field: code(key) },
        ),
      );
    const { id, title, main } = panel;
    if (typeof id !== "string" || !/^[a-z0-9-]+$/i.test(id))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has an entry without an {property} of letters, digits and -.",
          { name, field: code(key), property: code("id") },
        ),
      );
    if (typeof main !== "string" || !main)
      throw new Error(
        i18n.t(
          '{name}\'s plugin.json: {field} has "{id}" without a {property}.',
          { name, field: code(key), id, property: code("main") },
        ),
      );
    return {
      id,
      title: typeof title === "string" && title ? title : id,
      main,
    };
  });
  const ids = new Set(panels.map((p) => p.id));
  if (ids.size < panels.length)
    throw new Error(
      key === "panels"
        ? i18n.t("{name}'s plugin.json: {field} names a panel twice.", {
            name,
            field: code(key),
          })
        : i18n.t("{name}'s plugin.json: {field} names a view twice.", {
            name,
            field: code(key),
          }),
    );
  return panels;
}

/**
 * Whether `path` matches one of `globs`. A glob without a slash matches a
 * file's name anywhere (`*.auf`); one with a slash matches the whole path,
 * `**` standing for any number of folders.
 */
export function matchesGlobs(
  path: string,
  globs: readonly string[],
): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return globs.some((glob) =>
    globToRegExp(glob).test(glob.includes("/") ? path : name),
  );
}

function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*" && glob[i + 1] === "*") {
      // `**/` is any number of folders, none included.
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
