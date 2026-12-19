// A repository's plugins, from its `vienna.toml`, and each plugin's own
// `plugin.json`. See notes/PLUGINS.md. A plugin is named by URL: Vienna's
// own are served from its site like anyone else's, and none ship inside
// the app.

import { API } from "@aufbau/vienna-plugin";
import { parse } from "smol-toml";
import { type ConfigSpec, parseConfiguration } from "./configuration";

/**
 * The API version this Vienna speaks; a plugin.json names the one it
 * needs. @aufbau/vienna-plugin's: unstable while it's 1 (v0).
 */
export const API_VERSION = API;

/** A plugin as the manifest names it. */
export interface PluginRef {
  /** Its key in the manifest: `[plugins.<name>]`. */
  name: string;
  /** Where its `plugin.json` is. */
  descriptor: string;
  /** Passed to the plugin as they are (`initializationOptions`). */
  settings: unknown;
}

export interface Manifest {
  plugins: PluginRef[];
  /** What couldn't be read, in words, one entry per thing. */
  problems: string[];
}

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

export function parseManifest(text: string): Manifest {
  const problems: string[] = [];
  let data: Record<string, unknown>;
  try {
    data = parse(text) as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plugins: [],
      problems: [`vienna.toml can't be read: ${message.split("\n")[0]}`],
    };
  }
  const table = data.plugins;
  if (table === undefined) return { plugins: [], problems };
  if (!isRecord(table)) {
    return {
      plugins: [],
      problems: ["vienna.toml: `plugins` isn't a table."],
    };
  }
  const plugins: PluginRef[] = [];
  for (const [name, entry] of Object.entries(table)) {
    if (!isRecord(entry)) {
      problems.push(`Plugin "${name}" isn't a table.`);
      continue;
    }
    if (typeof entry.path === "string" && entry.url === undefined) {
      problems.push(
        `Plugin "${name}": plugins from the repository itself (\`path\`) aren't supported yet; name it by \`url\`.`,
      );
      continue;
    }
    if (typeof entry.url !== "string") {
      problems.push(`Plugin "${name}" has no \`url\`.`);
      continue;
    }
    let descriptor: string;
    try {
      descriptor = descriptorUrl(entry.url);
    } catch {
      problems.push(`Plugin "${name}": "${entry.url}" isn't a URL.`);
      continue;
    }
    if (!fetchable(new URL(descriptor))) {
      problems.push(
        `Plugin "${name}": Vienna loads plugins only over https (or http from this computer).`,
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
export const PERMISSIONS = ["edit", "cache"] as const;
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

export function parseDescriptor(text: string, name: string): Descriptor {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${name}'s plugin.json isn't JSON.`);
  }
  if (!isRecord(data))
    throw new Error(`${name}'s plugin.json isn't an object.`);
  const strings = (key: string): string[] => {
    const value = data[key] ?? [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string"))
      throw new Error(
        `${name}'s plugin.json: \`${key}\` isn't a list of strings.`,
      );
    return value as string[];
  };
  const api = data.api;
  if (api !== API_VERSION) {
    throw new Error(
      `${name} needs version ${String(api)} of Vienna's plugin API; this Vienna has version ${API_VERSION}.`,
    );
  }
  if (typeof data.main !== "string" || !data.main)
    throw new Error(`${name}'s plugin.json has no \`main\`.`);
  const network = strings("network");
  const bad = network.find((host) => !HOST.test(host));
  if (bad) throw new Error(`${name}'s plugin.json: "${bad}" isn't a host.`);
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

const SHA256 = /^[0-9a-f]{64}$/;

function resourcesOf(value: unknown, name: string): ResourceSpec[] {
  if (value === undefined) return [];
  const bad = (why: string) =>
    new Error(`${name}'s plugin.json: \`resources\` ${why}.`);
  if (!Array.isArray(value)) throw bad("isn't a list");
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.url !== "string" || !entry.url)
      throw bad("has an entry without a `url`");
    const sha256 =
      typeof entry.sha256 === "string" ? entry.sha256.toLowerCase() : "";
    if (!SHA256.test(sha256))
      throw bad(`gives ${entry.url} no \`sha256\` (64 hex digits)`);
    if (entry.size === undefined) return { url: entry.url, sha256 };
    const size = entry.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
      throw bad(`gives ${entry.url} a \`size\` that isn't a number of bytes`);
    return { url: entry.url, sha256, size };
  });
}

const LANGUAGE_ID = /^[a-z][a-z0-9-]*$/;
const EXTENSION = /^\.[a-z0-9]+(\.[a-z0-9]+)*$/i;
/** Aufbau's own: no plugin takes them over. */
const RESERVED = [".mm0", ".auf", ".toml"];

function languagesOf(value: unknown, name: string): LanguageSpec[] {
  if (value === undefined) return [];
  const bad = (why: string) =>
    new Error(`${name}'s plugin.json: \`languages\` ${why}.`);
  if (!Array.isArray(value)) throw bad("isn't a list");
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string")
      throw bad("has an entry without an `id`");
    if (!LANGUAGE_ID.test(entry.id))
      throw bad(`has "${entry.id}", which isn't a language id`);
    const extensions = entry.extensions;
    if (
      !Array.isArray(extensions) ||
      !extensions.length ||
      extensions.some((e) => typeof e !== "string" || !EXTENSION.test(e))
    )
      throw bad(`gives ${entry.id} no extensions such as ".typ"`);
    const taken = (extensions as string[]).find((e) =>
      RESERVED.includes(e.toLowerCase()),
    );
    if (taken) throw bad(`claims ${taken}, which is Aufbau's`);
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
      `${name} asks for the permission "${unknown}", which this Vienna doesn't have.`,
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
  const bad = (why: string) =>
    new Error(`${name}'s plugin.json: \`${key}\` ${why}.`);
  if (!Array.isArray(value)) throw bad("isn't a list");
  const panels = value.map((panel): PanelSpec => {
    if (!isRecord(panel)) throw bad("has an entry that isn't an object");
    const { id, title, main } = panel;
    if (typeof id !== "string" || !/^[a-z0-9-]+$/i.test(id))
      throw bad("has an entry without an `id` of letters, digits and -");
    if (typeof main !== "string" || !main)
      throw bad(`has "${id}" without a \`main\``);
    return {
      id,
      title: typeof title === "string" && title ? title : id,
      main,
    };
  });
  const ids = new Set(panels.map((p) => p.id));
  if (ids.size < panels.length)
    throw bad(`names a ${key === "panels" ? "panel" : "view"} twice`);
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
