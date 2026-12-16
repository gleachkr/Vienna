// The settings dialog, rendered from the SETTINGS declarations, and the
// accounts Vienna can sign in to. Changes apply as soon as they're made;
// there is nothing to save.

import {
  account,
  allAccounts,
  beginSignIn,
  signInTargets,
  signOut,
} from "../forge/auth";
import { installUrl } from "../forge/source";
import {
  getSettings,
  SETTINGS,
  type Settings,
  updateSettings,
} from "../settings";
import { closeOnBackdrop } from "./dialog";

export class SettingsDialog {
  private body: HTMLElement;

  constructor(private dialog: HTMLDialogElement) {
    this.body = dialog.querySelector(".settings-body") as HTMLElement;
    dialog
      .querySelector("[data-close]")
      ?.addEventListener("click", () => dialog.close());
    closeOnBackdrop(dialog, () => dialog.close());
    this.body.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name) {
        updateSettings({ [input.name]: input.value } as Partial<Settings>);
      }
    });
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
    const accounts = this.accounts();
    if (accounts) this.body.append(accounts);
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
    heading.textContent = "Accounts";
    const note = document.createElement("p");
    note.className = "description";
    note.textContent = "Sign in to open private repositories, and to commit.";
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
        row(target.host, target.name, "Not signed in", [
          ["Sign in", () => void beginSignIn(target.host)],
        ]);
        continue;
      }
      const install = installUrl(target.host);
      row(
        target.host,
        target.name,
        signedIn.user ? `Signed in as ${signedIn.user}` : "Signed in",
        [
          ...(install
            ? ([["Repositories", () => location.assign(install)]] as Array<
                [string, () => void]
              >)
            : []),
          ["Sign out", out(target.host)],
        ],
      );
    }
    for (const server of servers)
      row(server.host, server.host, `Signed in as ${server.user}`, [
        ["Sign out", out(server.host)],
      ]);
    return section;
  }
}
