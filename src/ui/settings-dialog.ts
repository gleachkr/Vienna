// The settings dialog, rendered from the SETTINGS declarations, the
// repository's plugins' settings (each plugin's own declaration, from its
// plugin.json: see src/plugins/configuration.ts), and the accounts Vienna
// can sign in to. Changes apply as soon as they're made; there is nothing
// to save.

import {
  account,
  allAccounts,
  beginSignIn,
  signInTargets,
  signOut,
} from "../forge/auth";
import { installUrl } from "../forge/source";
import { i18n } from "../i18n";
import type { ConfigSpec } from "../plugins/configuration";
import {
  getSettings,
  SETTINGS,
  type Settings,
  updateSettings,
} from "../settings";
import { megabytes } from "../text";
import { closeOnBackdrop } from "./dialog";

/** A plugin's settings, as the dialog shows them. */
export interface PluginSettings {
  title: string;
  specs: ConfigSpec[];
  /** Each setting's value as it stands. */
  values: Record<string, unknown>;
  set(key: string, value: unknown): void;
  /** What it keeps in this browser, if it keeps any: to see and clear. */
  cache?: {
    size(): Promise<{ count: number; bytes: number }>;
    clear(): Promise<void>;
  };
}

export class SettingsDialog {
  private body: HTMLElement;
  private plugins: () => PluginSettings[] = () => [];
  private shownPlugins: PluginSettings[] = [];

  constructor(private dialog: HTMLDialogElement) {
    this.body = dialog.querySelector(".settings-body") as HTMLElement;
    dialog
      .querySelector("[data-close]")
      ?.addEventListener("click", () => dialog.close());
    closeOnBackdrop(dialog, () => dialog.close());
    this.body.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      const { plugin, key } = input.dataset;
      if (plugin !== undefined && key !== undefined) {
        this.changePlugin(Number(plugin), key, input);
        return;
      }
      if (input.name) {
        updateSettings({ [input.name]: input.value } as Partial<Settings>);
      }
    });
  }

  /** Where the open repository's plugins' settings come from. */
  setPlugins(source: () => PluginSettings[]): void {
    this.plugins = source;
  }

  private changePlugin(index: number, key: string, input: HTMLInputElement) {
    const plugin = this.shownPlugins[index];
    const spec = plugin?.specs.find((s) => s.key === key);
    if (!plugin || !spec) return;
    let value: unknown = input.value;
    if (spec.kind === "boolean") value = input.value === "true";
    else if (spec.kind === "number") {
      value = Number(input.value);
      if (input.value.trim() === "" || !input.checkValidity()) return;
    } else if (spec.kind === "choice")
      value = spec.choices.find(
        (c) => String(c.value) === input.value,
      )?.value;
    plugin.set(key, value);
  }

  open(): void {
    this.render();
    this.dialog.showModal();
    (
      this.body.querySelector("input:checked") as HTMLInputElement | null
    )?.focus();
  }

  private render(): void {
    const settings = getSettings();
    const sections = new Map<string, HTMLElement>();
    for (const setting of SETTINGS) {
      let section = sections.get(setting.section);
      if (!section) {
        section = document.createElement("section");
        const heading = document.createElement("h3");
        heading.textContent = setting.section;
        section.append(heading);
        sections.set(setting.section, section);
      }
      const fieldset = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = setting.label;
      fieldset.append(legend);
      if (setting.description) {
        const p = document.createElement("p");
        p.className = "description";
        p.textContent = setting.description;
        fieldset.append(p);
      }
      const choices = document.createElement("div");
      choices.className = "choices";
      for (const choice of setting.choices) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "radio";
        input.name = setting.key;
        input.value = choice.value;
        input.checked = settings[setting.key] === choice.value;
        const text = document.createElement("span");
        text.textContent = choice.label;
        label.append(input, text);
        choices.append(label);
      }
      fieldset.append(choices);
      section.append(fieldset);
    }
    this.body.replaceChildren(...sections.values());
    this.shownPlugins = this.plugins();
    this.body.append(
      ...this.shownPlugins.map((plugin, i) => this.pluginSection(plugin, i)),
    );
    const accounts = this.accounts();
    if (accounts) this.body.append(accounts);
  }

  /** A plugin's settings, a control for each. */
  private pluginSection(plugin: PluginSettings, index: number): HTMLElement {
    const section = document.createElement("section");
    section.className = "plugin-settings";
    const heading = document.createElement("h3");
    heading.textContent = plugin.title;
    section.append(heading);
    for (const spec of plugin.specs) {
      const value = plugin.values[spec.key];
      const fieldset = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = spec.title;
      fieldset.append(legend);
      if (spec.description) {
        const p = document.createElement("p");
        p.className = "description";
        p.textContent = spec.description;
        fieldset.append(p);
      }
      const name = `plugin-${index}-${spec.key}`;
      const mark = (input: HTMLInputElement) => {
        input.dataset.plugin = String(index);
        input.dataset.key = spec.key;
        return input;
      };
      if (spec.kind === "choice" || spec.kind === "boolean") {
        const options =
          spec.kind === "choice"
            ? spec.choices.map((c) => ({
                value: String(c.value),
                label: c.label,
                title: c.description,
                on: c.value === value,
              }))
            : [true, false].map((b) => ({
                value: String(b),
                label: b
                  ? i18n.t(
                      "On",
                      {},
                      { comment: "A plugin's setting, switched on." },
                    )
                  : i18n.t(
                      "Off",
                      {},
                      { comment: "A plugin's setting, switched off." },
                    ),
                title: null,
                on: value === b,
              }));
        const choices = document.createElement("div");
        choices.className = "choices";
        for (const option of options) {
          const label = document.createElement("label");
          if (option.title) label.title = option.title;
          const input = mark(document.createElement("input"));
          input.type = "radio";
          input.name = name;
          input.value = option.value;
          input.checked = option.on;
          const text = document.createElement("span");
          text.textContent = option.label;
          label.append(input, text);
          choices.append(label);
        }
        fieldset.append(choices);
      } else if (spec.kind === "number" || spec.kind === "string") {
        const input = mark(document.createElement("input"));
        input.className = "field";
        input.name = name;
        input.setAttribute("aria-label", spec.title);
        if (spec.kind === "number") {
          input.type = "number";
          if (spec.minimum !== null) input.min = String(spec.minimum);
          if (spec.maximum !== null) input.max = String(spec.maximum);
          input.step = spec.integer ? "1" : "any";
        } else input.type = "text";
        input.value = String(value ?? "");
        fieldset.append(input);
      }
      section.append(fieldset);
    }
    if (plugin.cache) section.append(this.kept(plugin.cache));
    return section;
  }

  /** What a plugin keeps in this browser, and a button to clear it. */
  private kept(cache: NonNullable<PluginSettings["cache"]>): HTMLElement {
    const row = document.createElement("div");
    row.className = "kept";
    const name = document.createElement("span");
    name.className = "kept-name";
    name.textContent = i18n.t("Browser cache");
    name.title = i18n.t(
      "Files downloaded for the plugin, and files it fetched, kept so they needn't be fetched again. Cleared, they're fetched again when needed.",
    );
    const state = document.createElement("span");
    state.className = "kept-state";
    state.textContent = "…";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = i18n.t(
      "Clear",
      {},
      {
        comment: "Button: clears what a plugin keeps in the browser.",
      },
    );
    clear.hidden = true;
    const show = ({ count, bytes }: { count: number; bytes: number }) => {
      state.textContent = count
        ? i18n.t(
            "{count, plural, one {# file, {size}} other {# files, {size}}}",
            {
              count,
              size: megabytes(bytes),
            },
          )
        : i18n.t(
            "Nothing",
            {},
            {
              comment: "A plugin keeps nothing in the browser.",
            },
          );
      clear.disabled = false;
      clear.hidden = count === 0;
    };
    void cache.size().then(show, () => {
      state.textContent = i18n.t(
        "Unknown",
        {},
        {
          comment: "How much a plugin keeps in the browser isn't known.",
        },
      );
    });
    clear.addEventListener("click", () => {
      clear.disabled = true;
      void cache
        .clear()
        .then(() => cache.size())
        .then(show, () => {
          state.textContent = i18n.t(
            "Couldn't clear it",
            {},
            {
              comment: "What a plugin keeps in the browser.",
            },
          );
        });
    });
    row.append(name, state, clear);
    return row;
  }

  /** One row per forge Vienna can sign in to, if any is set up. */
  private accounts(): HTMLElement | null {
    const targets = signInTargets();
    // Git servers signed in to with a user name and password.
    const servers = allAccounts().filter((a) => a.basic);
    if (!targets.length && !servers.length) return null;
    const section = document.createElement("section");
    section.className = "accounts";
    const heading = document.createElement("h3");
    heading.textContent = i18n.t("Accounts");
    const note = document.createElement("p");
    note.className = "description";
    note.textContent = i18n.t(
      "Sign in to open private repositories, and to commit.",
    );
    section.append(heading, note);
    const row = (
      host: string,
      name: string,
      state: string,
      buttons: Array<[label: string, run: () => void]>,
    ) => {
      const el = document.createElement("div");
      el.className = "account";
      el.dataset.host = host;
      const label = document.createElement("span");
      label.className = "account-name";
      label.textContent = name;
      const status = document.createElement("span");
      status.className = "account-state";
      status.textContent = state;
      const actions = document.createElement("span");
      actions.className = "account-actions";
      for (const [text, run] of buttons) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.addEventListener("click", run);
        actions.append(b);
      }
      el.append(label, status, actions);
      section.append(el);
    };
    // Signing out redraws the list: focus goes to the row's new button.
    const out = (host: string) => () => {
      signOut(host);
      this.render();
      (
        this.body.querySelector(
          `.account[data-host="${CSS.escape(host)}"] button`,
        ) as HTMLElement | null
      )?.focus();
    };
    for (const target of targets) {
      const signedIn = account(target.host);
      if (!signedIn) {
        row(target.host, target.name, i18n.t("Not signed in"), [
          [i18n.t("Sign in"), () => void beginSignIn(target.host)],
        ]);
        continue;
      }
      const install = installUrl(target.host);
      row(
        target.host,
        target.name,
        signedIn.user
          ? i18n.t("Signed in as {user}", { user: signedIn.user })
          : i18n.t("Signed in"),
        [
          ...(install
            ? ([
                [
                  i18n.t(
                    "Repositories",
                    {},
                    {
                      comment:
                        "Button: choose which repositories Vienna may reach, on the forge.",
                    },
                  ),
                  () => location.assign(install),
                ],
              ] as Array<[string, () => void]>)
            : []),
          [i18n.t("Sign out"), out(target.host)],
        ],
      );
    }
    for (const server of servers)
      row(
        server.host,
        server.host,
        i18n.t("Signed in as {user}", { user: server.user }),
        [[i18n.t("Sign out"), out(server.host)]],
      );
    return section;
  }
}
