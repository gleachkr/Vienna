// Asking whether to run a repository's plugins. Every plugin is asked
// about, Vienna's own included: the dialog says where each comes from,
// what it sees, and what it may reach, so the person knows what they're
// letting in (notes/PLUGINS.md, "Lifecycle"). Opened again from the
// palette ("Plugins…"), it changes the answer.

import { i18n } from "../i18n";
import type { LoadedPlugin } from "../plugins/host";
import type { ResourceSpec } from "../plugins/manifest";
import { storageWorks } from "../store";
import { megabytes } from "../text";
import { closeOnBackdrop } from "./dialog";

export class PluginDialog {
  private dialog: HTMLDialogElement;
  private body: HTMLElement;
  private answer: ((allowed: boolean) => void) | null = null;

  constructor() {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "settings commit plugins";
    this.dialog.setAttribute("aria-labelledby", "plugins-title");
    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.id = "plugins-title";
    title.textContent = i18n.t("Plugins");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = i18n.t(
      "Close",
      {},
      { comment: "Button: closes a dialog or panel." },
    );
    close.addEventListener("click", () => this.settle(false));
    header.append(title, close);
    this.body = document.createElement("div");
    this.body.className = "settings-body";
    this.dialog.append(header, this.body);
    closeOnBackdrop(this.dialog, () => this.settle(false));
    this.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.settle(false);
    });
    document.body.append(this.dialog);
  }

  /**
   * Ask whether to run `plugins`. `running` says which run now, when the
   * person opens this again to change their answer. Resolves to the answer;
   * closing the dialog is "not now".
   */
  ask(
    plugins: readonly LoadedPlugin[],
    running?: (plugin: LoadedPlugin) => boolean,
  ): Promise<boolean> {
    this.settle(false);
    this.render(plugins, running);
    if (!this.dialog.open) this.dialog.showModal();
    this.body.querySelector<HTMLButtonElement>("button.primary")?.focus();
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }

  private settle(allowed: boolean): void {
    const answer = this.answer;
    this.answer = null;
    if (this.dialog.open) this.dialog.close();
    answer?.(allowed);
  }

  private render(
    plugins: readonly LoadedPlugin[],
    running?: (plugin: LoadedPlugin) => boolean,
  ): void {
    const intro = document.createElement("p");
    intro.className = "description";
    intro.textContent = running
      ? i18n.t("This repository's vienna.toml names these plugins.")
      : i18n.t(
          "{count, plural, one {This repository's vienna.toml names a plugin. Run it?} other {This repository's vienna.toml names plugins. Run them?}}",
          { count: plugins.length },
        );

    const list = document.createElement("ul");
    list.className = "plugin-list";
    for (const plugin of plugins) {
      const { descriptor, ref } = plugin;
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.className = "plugin-name";
      name.textContent = descriptor.version
        ? `${descriptor.title} ${descriptor.version}`
        : descriptor.title;
      const from = document.createElement("span");
      from.className = "plugin-from";
      from.textContent =
        ref.path !== undefined
          ? i18n.t(
              "{path}, in this repository",
              { path: `${ref.path}/` },
              { comment: "Where a plugin comes from: a folder." },
            )
          : new URL(ref.descriptor).href.replace(/plugin\.json$/, "");
      const sees = document.createElement("span");
      sees.className = "plugin-detail";
      sees.textContent = !descriptor.files.length
        ? i18n.t("Sees no files.", {}, { comment: "A plugin sees no files." })
        : descriptor.files.some((glob) => glob === "*" || glob === "**")
          ? i18n.t(
              "Sees every file in this repository.",
              {},
              {
                comment: "A plugin sees every file.",
              },
            )
          : i18n.t("Sees {files} in this repository.", {
              files: descriptor.files.join(", "),
            });
      // What it draws runs in a page, which has WebRTC: no content policy
      // holds that to its hosts. (Its worker has none.)
      const draws = descriptor.panels.length + descriptor.views.length > 0;
      const reaches = document.createElement("span");
      reaches.className = "plugin-detail";
      reaches.textContent = !descriptor.network.length
        ? draws
          ? i18n.t(
              "Asks for no network access.",
              {},
              { comment: "A plugin asks for no network access." },
            )
          : i18n.t(
              "No network access.",
              {},
              {
                comment: "A plugin has no network access.",
              },
            )
        : descriptor.network.includes("*")
          ? i18n.t(
              "May reach any site, and so could tell when, and from where, this repository is opened.",
              {},
              { comment: "A plugin may reach any site." },
            )
          : i18n.t(
              "May reach {sites}, and so could tell when, and from where, this repository is opened.",
              { sites: descriptor.network.join(", ") },
            );
      item.append(name, from, sees, reaches);
      if (draws && !descriptor.network.includes("*")) {
        const beyond = document.createElement("span");
        beyond.className = "plugin-detail";
        beyond.textContent = i18n.t(
          "What it shows could still reach other sites, by WebRTC, which Vienna can't block.",
          {},
          {
            comment: "“It” is a plugin; what it shows: its panels and views.",
          },
        );
        item.append(beyond);
      }
      if (descriptor.resources.length) {
        const downloads = document.createElement("span");
        downloads.className = "plugin-detail";
        downloads.textContent = downloadsText(
          descriptor.resources,
          ref.descriptor,
          storageWorks(),
        );
        downloads.title = descriptor.resources
          .map((r) => r.url.split("/").pop())
          .join("\n");
        item.append(downloads);
      }
      if (descriptor.permissions.includes("cache")) {
        const keeps = document.createElement("span");
        keeps.className = "plugin-detail";
        // One in the repository is used by no other.
        if (ref.path !== undefined)
          keeps.textContent = i18n.t(
            "May keep files in this browser between visits.",
            {},
            { comment: "A plugin may keep files." },
          );
        else {
          keeps.textContent = i18n.t(
            "May keep files in this browser between visits, shared by every repository using it.",
            {},
            { comment: "A plugin may keep files." },
          );
          keeps.title = i18n.t(
            "Files it fetched (packages, say), so it needn't fetch them again. Only it can read them, but in any repository that uses it: what it keeps while one is open, it can read while another is.",
            {},
            { comment: "“It” is a plugin." },
          );
        }
        item.append(keeps);
      }
      if (descriptor.permissions.includes("edit")) {
        const edits = document.createElement("span");
        edits.className = "plugin-detail";
        edits.textContent = i18n.t(
          "May change your files directly, not only suggest changes; Undo takes its changes back.",
          {},
          { comment: "A plugin may change files." },
        );
        item.append(edits);
      }
      if (descriptor.permissions.includes("git")) {
        const git = document.createElement("span");
        git.className = "plugin-detail";
        git.textContent = i18n.t(
          "Sees this repository's branches, tags and history, opens them, and sets your edits aside when you ask.",
          {},
          {
            comment:
              "What a plugin may do. Setting edits aside: stashing them, in git's terms.",
          },
        );
        item.append(git);
      }
      if (running) {
        const state = document.createElement("span");
        state.className = "plugin-detail";
        state.textContent = running(plugin)
          ? i18n.t("Running.", {}, { comment: "A plugin is running." })
          : i18n.t(
              "Not running.",
              {},
              { comment: "A plugin isn't running." },
            );
        item.append(state);
      }
      list.append(item);
    }

    const note = document.createElement("p");
    note.className = "description";
    note.textContent = noteText(plugins);

    const actions = document.createElement("div");
    actions.className = "commit-actions";
    const run = document.createElement("button");
    run.type = "button";
    run.className = "primary";
    run.textContent = i18n.t(
      "{count, plural, one {Run it} other {Run them}}",
      { count: plugins.length },
      { comment: "Button: runs the plugin(s)." },
    );
    run.addEventListener("click", () => this.settle(true));
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = running
      ? i18n.t(
          "{count, plural, one {Stop it} other {Stop them}}",
          { count: plugins.length },
          { comment: "Button: stops the plugin(s)." },
        )
      : i18n.t(
          "Not now",
          {},
          {
            comment: "Button: doesn't run the plugins, for now.",
          },
        );
    no.addEventListener("click", () => this.settle(false));
    actions.append(run, no);
    this.body.replaceChildren(intro, list, note, actions);
  }
}

/**
 * What Vienna downloads for a plugin, each pinned: fixed, as its code is.
 * By host, a compiler and its fonts being from one place; many files
 * counted (their names go in the tooltip); and how much, where plugin.json
 * says, since it may be a lot. "Once" only where this browser keeps them
 * (`kept`: null if that isn't known yet).
 */
export function downloadsText(
  resources: readonly ResourceSpec[],
  descriptor: string,
  kept: boolean | null,
): string {
  const byHost = new Map<string, { names: string[]; bytes: number | null }>();
  for (const r of resources) {
    let host = "";
    let name = r.url;
    try {
      const url = new URL(r.url, descriptor);
      host = url.host;
      name = url.pathname.split("/").pop() ?? r.url;
    } catch {}
    const entry = byHost.get(host) ?? { names: [], bytes: 0 };
    entry.names.push(name);
    entry.bytes =
      entry.bytes === null || r.size === undefined
        ? null
        : entry.bytes + r.size;
    byHost.set(host, entry);
  }
  const parts = [...byHost].map(([host, { names, bytes }]) => {
    const files =
      names.length > 3
        ? i18n.t("{count, plural, one {# file} other {# files}}", {
            count: names.length,
          })
        : names.join(", ");
    const size =
      bytes === null
        ? i18n.t(
            "size not given",
            {},
            {
              comment: "A download's size, in brackets after its name.",
            },
          )
        : megabytes(bytes);
    return host
      ? i18n.t("{files} from {host} ({size})", { files, host, size })
      : i18n.t("{files} ({size})", { files, size });
  });
  const sizes = resources.map((r) => r.size);
  const total = sizes.every((s) => s !== undefined)
    ? sizes.reduce((sum: number, s) => sum + (s ?? 0), 0)
    : null;
  const each = parts.join("; ");
  const downloads =
    total !== null && byHost.size > 1
      ? i18n.t("{downloads}, {total} in all", {
          downloads: each,
          total: megabytes(total),
        })
      : each;
  return kept === true
    ? i18n.t(
        "Has Vienna download {downloads}, once, each checked against a fixed hash.",
        { downloads },
      )
    : kept === false
      ? i18n.t(
          "Has Vienna download {downloads} on every visit, each checked against a fixed hash.",
          { downloads },
        )
      : i18n.t(
          "Has Vienna download {downloads}, each checked against a fixed hash.",
          { downloads },
        );
}

/** The note under the plugins: what walls them off, and what doesn't. */
export function noteText(plugins: readonly LoadedPlugin[]): string {
  const edits = plugins.some((p) =>
    p.descriptor.permissions.includes("edit"),
  );
  return edits
    ? i18n.t(
        "A plugin runs walled off from Vienna: it can't see your sign-ins or other repositories' files, and its edits are only suggestions unless it may change your files. You'll be asked again if it changes.",
      )
    : i18n.t(
        "A plugin runs walled off from Vienna: it can't see your sign-ins or other repositories' files, and its edits are only suggestions. You'll be asked again if it changes.",
      );
}
