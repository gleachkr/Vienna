// Asking whether to run a repository's plugins. Every plugin is asked
// about, Vienna's own included: the dialog says where each comes from,
// what it sees, and what it may reach, so the person knows what they're
// letting in (notes/PLUGINS.md, "Lifecycle"). Opened again from the
// palette ("Plugins…"), it changes the answer.

import type { LoadedPlugin } from "../plugins/host";
import type { ResourceSpec } from "../plugins/manifest";
import { storageWorks } from "../store";
import { megabytes, plural } from "../text";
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
    title.textContent = "Plugins";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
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
      ? "This repository's vienna.toml names these plugins."
      : `This repository's vienna.toml names ${plugins.length === 1 ? "a plugin" : "plugins"}. Run ${plugins.length === 1 ? "it" : "them"}?`;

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
      from.textContent = new URL(ref.descriptor).href.replace(
        /plugin\.json$/,
        "",
      );
      const sees = document.createElement("span");
      sees.className = "plugin-detail";
      sees.textContent = !descriptor.files.length
        ? "Sees no files."
        : descriptor.files.some((glob) => glob === "*" || glob === "**")
          ? "Sees every file in this repository."
          : `Sees ${descriptor.files.join(", ")} in this repository.`;
      const reaches = document.createElement("span");
      reaches.className = "plugin-detail";
      reaches.textContent = !descriptor.network.length
        ? "No network access."
        : `May reach ${descriptor.network.includes("*") ? "any site" : descriptor.network.join(", ")}, and so could tell when, and from where, this repository is opened.`;
      item.append(name, from, sees, reaches);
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
        keeps.textContent =
          "May keep files in this browser between visits, shared by every repository using it.";
        keeps.title =
          "Files it fetched (packages, say), so it needn't fetch them again. Only it can read them, but in any repository that uses it: what it keeps while one is open, it can read while another is.";
        item.append(keeps);
      }
      if (descriptor.permissions.includes("edit")) {
        const edits = document.createElement("span");
        edits.className = "plugin-detail";
        edits.textContent =
          "May change your files directly, not only suggest changes; Undo takes its changes back.";
        item.append(edits);
      }
      if (running) {
        const state = document.createElement("span");
        state.className = "plugin-detail";
        state.textContent = running(plugin) ? "Running." : "Not running.";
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
    run.textContent = plugins.length === 1 ? "Run it" : "Run them";
    run.addEventListener("click", () => this.settle(true));
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = running
      ? plugins.length === 1
        ? "Stop it"
        : "Stop them"
      : "Not now";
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
    const what =
      names.length > 3 ? plural(names.length, "file") : names.join(", ");
    const size = ` (${bytes === null ? "size not given" : megabytes(bytes)})`;
    return host ? `${what} from ${host}${size}` : `${what}${size}`;
  });
  const sizes = resources.map((r) => r.size);
  const total = sizes.every((s) => s !== undefined)
    ? sizes.reduce((sum: number, s) => sum + (s ?? 0), 0)
    : null;
  const all =
    total !== null && byHost.size > 1 ? `, ${megabytes(total)} in all` : "";
  const when =
    kept === true ? ", once," : kept === false ? " on every visit," : ",";
  return `Has Vienna download ${parts.join("; ")}${all}${when} each checked against a fixed hash.`;
}

/** The note under the plugins: what walls them off, and what doesn't. */
export function noteText(plugins: readonly LoadedPlugin[]): string {
  const edits = plugins.some((p) =>
    p.descriptor.permissions.includes("edit"),
  );
  return `A plugin runs walled off from Vienna: it can't see your sign-ins or other repositories' files, and its edits are only suggestions${edits ? " unless it may change your files" : ""}. You'll be asked again if it changes.`;
}
