// What a plugin lets people configure, and what they've chosen. A plugin's
// plugin.json declares its settings as JSON Schema, in the shape VS Code's
// extensions use for theirs (`contributes.configuration`):
//
//   "configuration": {
//     "properties": {
//       "routing": {
//         "type": "string",
//         "enum": ["orthogonal", "splines"],
//         "enumItemLabels": ["Orthogonal", "Splines"],
//         "default": "orthogonal",
//         "title": "Edges",
//         "description": "How edges are drawn."
//       }
//     }
//   }
//
// The settings dialog draws a control for each setting of a kind it knows
// (a choice, a switch, a number, a line of text); a setting of any other
// kind is kept, not refused, so later Vienna can draw more kinds without
// plugins changing: it isn't drawn, and its value (the repository's, or
// the default) still reaches the plugin. A value is the person's choice,
// else the repository's (vienna.toml's `settings` for the plugin), else
// the default. The plugin reads them as LSP has servers do,
// `workspace/configuration`, and hears of changes by
// `workspace/didChangeConfiguration`.

import { i18n } from "../i18n";

export type ConfigSpec = {
  key: string;
  title: string;
  description: string | null;
  default: unknown;
} & (
  | {
      kind: "choice";
      choices: Array<{
        value: string | number;
        label: string;
        description: string | null;
      }>;
    }
  | { kind: "boolean" }
  | {
      kind: "number";
      integer: boolean;
      minimum: number | null;
      maximum: number | null;
    }
  | { kind: "string" }
  /** Of a kind this Vienna doesn't draw: passed on, not shown. */
  | { kind: "other" }
);

const KEY = /^[A-Za-z][A-Za-z0-9_.-]*$/;

/** A plugin.json key, as messages show it. */
const code = (key: string) => `\`${key}\``;

/**
 * A plugin.json's `configuration`, read. Only a malformed declaration
 * (not an object, a bad key) refuses the plugin; a setting of a kind this
 * Vienna doesn't draw is kept, as "other".
 */
export function parseConfiguration(
  value: unknown,
  name: string,
): ConfigSpec[] {
  if (value === undefined) return [];
  if (!isRecord(value))
    throw new Error(
      i18n.t("{name}'s plugin.json: {field} isn't an object.", {
        name,
        field: code("configuration"),
      }),
    );
  const properties = value.properties ?? {};
  if (!isRecord(properties))
    throw new Error(
      i18n.t(
        "{name}'s plugin.json: {field} has {property} that aren't an object.",
        { name, field: code("configuration"), property: code("properties") },
      ),
    );
  const specs: ConfigSpec[] = [];
  for (const [key, schema] of Object.entries(properties)) {
    if (!KEY.test(key))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} names a setting \"{key}\", but a setting's name is a letter, then letters, digits, _, . or -.",
          { name, field: code("configuration"), key },
        ),
      );
    if (!isRecord(schema))
      throw new Error(
        i18n.t(
          "{name}'s plugin.json: {field} has \"{key}\" that isn't an object.",
          { name, field: code("configuration"), key },
        ),
      );
    specs.push(specOf(key, schema));
  }
  return specs;
}

function specOf(key: string, schema: Record<string, unknown>): ConfigSpec {
  const base = {
    key,
    title:
      typeof schema.title === "string" && schema.title ? schema.title : key,
    description:
      typeof schema.description === "string" ? schema.description : null,
  };
  const strings = (v: unknown): string[] | null =>
    Array.isArray(v) && v.every((s) => typeof s === "string") ? v : null;
  const other = (): ConfigSpec => ({
    ...base,
    kind: "other",
    default: schema.default,
  });
  if (Array.isArray(schema.enum)) {
    const values = schema.enum;
    if (
      !values.length ||
      !values.every((v) => typeof v === "string" || typeof v === "number")
    )
      return other();
    const labels = strings(schema.enumItemLabels);
    const descriptions = strings(schema.enumDescriptions);
    const choices = (values as Array<string | number>).map((v, i) => ({
      value: v,
      label: labels?.[i] ?? String(v),
      description: descriptions?.[i] ?? null,
    }));
    return {
      ...base,
      kind: "choice",
      choices,
      default: values.includes(schema.default as string | number)
        ? schema.default
        : values[0],
    };
  }
  if (schema.type === "boolean")
    return {
      ...base,
      kind: "boolean",
      default: typeof schema.default === "boolean" ? schema.default : false,
    };
  if (schema.type === "number" || schema.type === "integer") {
    const minimum =
      typeof schema.minimum === "number" ? schema.minimum : null;
    const maximum =
      typeof schema.maximum === "number" ? schema.maximum : null;
    const spec: ConfigSpec = {
      ...base,
      kind: "number",
      integer: schema.type === "integer",
      minimum,
      maximum,
      default: 0,
    };
    spec.default = valid(spec, schema.default)
      ? schema.default
      : (minimum ?? 0);
    return spec;
  }
  if (schema.type === "string")
    return {
      ...base,
      kind: "string",
      default: typeof schema.default === "string" ? schema.default : "",
    };
  return other();
}

/** Whether `value` is one the setting allows. */
export function valid(spec: ConfigSpec, value: unknown): boolean {
  switch (spec.kind) {
    case "choice":
      return spec.choices.some((c) => c.value === value);
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        (!spec.integer || Number.isInteger(value)) &&
        (spec.minimum === null || value >= spec.minimum) &&
        (spec.maximum === null || value <= spec.maximum)
      );
    case "string":
      return typeof value === "string";
    case "other":
      // Not Vienna's to judge: the plugin checks it.
      return value !== undefined;
  }
}

/** Each setting's value: the person's, else the repository's, else the default. */
export function effective(
  specs: readonly ConfigSpec[],
  repository: unknown,
  personal: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const repo = isRecord(repository) ? repository : {};
  const out: Record<string, unknown> = {};
  for (const spec of specs) {
    const chosen = [personal[spec.key], repo[spec.key]].find((v) =>
      valid(spec, v),
    );
    out[spec.key] = chosen === undefined ? spec.default : chosen;
  }
  return out;
}

/** An answer to one `workspace/configuration` item: a section, or all. */
export function section(
  values: Readonly<Record<string, unknown>>,
  name: unknown,
): unknown {
  if (typeof name !== "string" || !name) return values;
  return name in values ? values[name] : null;
}

// What people chose, per plugin (by its plugin.json's URL), in this
// browser: a person's settings follow them from repository to repository.

const STORAGE_KEY = "vienna:plugin-settings";

function stored(): Record<string, Record<string, unknown>> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return isRecord(raw)
      ? (Object.fromEntries(
          Object.entries(raw).filter(([, v]) => isRecord(v)),
        ) as Record<string, Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
}

/** Choices made this session: kept here too, in case storage refuses. */
const session = new Map<string, Record<string, unknown>>();

/** This person's choices for the plugin at `descriptor`. */
export function choicesFor(descriptor: string): Record<string, unknown> {
  return session.get(descriptor) ?? stored()[descriptor] ?? {};
}

/** Record a choice; undefined forgets it, back to the repository's. */
export function setChoice(
  descriptor: string,
  key: string,
  value: unknown,
): void {
  const mine = { ...choicesFor(descriptor) };
  if (value === undefined) delete mine[key];
  else mine[key] = value;
  session.set(descriptor, mine);
  try {
    const all = stored();
    all[descriptor] = mine;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Not kept past this session; it still applies now.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
