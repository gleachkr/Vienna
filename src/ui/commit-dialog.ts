// "Commit changes…": the edited files, a message, and one button. Every
// edit goes in, to the branch that's open; the only way to leave a file
// out is to discard its edits. Before the form appears, Vienna asks the
// forge whether this account can commit here, and says so if not.

import type { Refusal } from "../forge/commit";
import { i18n } from "../i18n";
import { closeOnBackdrop } from "./dialog";

export interface CommitFile {
  path: string;
  /** As the file list shows it. */
  label: string;
}

export interface CommitDialogHost {
  /** Throws (a refusal) if committing here can't work. */
  prepare(): Promise<void>;
  commit(message: string): Promise<void>;
  discard(path: string): void;
  signIn(): void;
  /** A form for a git server's user name and password; `saved` after. */
  credentialsForm(saved: () => void): HTMLElement;
  installUrl(): string | null;
  /** Turn an error into words and a remedy. */
  explain(error: unknown): Refusal;
}

type State = "checking" | "ready" | "refused" | "committing";

export class CommitDialog {
  private dialog: HTMLDialogElement;
  private body: HTMLElement;
  private files: CommitFile[] = [];
  private message = "";
  private state: State = "checking";
  private refusal: Refusal | null = null;
  /** Bumped on each open, so a late answer from an old one is ignored. */
  private generation = 0;

  constructor(private host: CommitDialogHost) {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "settings commit";
    this.dialog.setAttribute("aria-labelledby", "commit-title");
    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.id = "commit-title";
    title.textContent = i18n.t(
      "Commit changes",
      {},
      {
        comment: "The commit dialog's title.",
      },
    );
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = i18n.t(
      "Close",
      {},
      { comment: "Button: closes a dialog or panel." },
    );
    close.addEventListener("click", () => this.close());
    header.append(title, close);
    this.body = document.createElement("div");
    this.body.className = "settings-body";
    this.dialog.append(header, this.body);
    closeOnBackdrop(this.dialog, () => this.close());
    // Escape closes, but not in the middle of a commit.
    this.dialog.addEventListener("cancel", (event) => {
      if (this.state === "committing") event.preventDefault();
    });
    // Browsers let a second Escape through: the outcome still needs
    // somewhere to be shown.
    this.dialog.addEventListener("close", () => {
      if (this.state === "committing") this.dialog.showModal();
    });
    document.body.append(this.dialog);
  }

  /** Open for these files, on this branch, and ask whether it can work. */
  open(files: CommitFile[], where: string): void {
    this.files = files;
    this.where = where;
    this.message = defaultMessage(files);
    if (!this.dialog.open) this.dialog.showModal();
    void this.check();
  }

  private where = "";

  close(): void {
    if (this.state === "committing") return;
    this.generation++;
    this.dialog.close();
  }

  private async check(): Promise<void> {
    const generation = ++this.generation;
    this.state = "checking";
    this.refusal = null;
    this.render();
    try {
      await this.host.prepare();
      if (generation !== this.generation) return;
      this.state = "ready";
    } catch (error) {
      if (generation !== this.generation) return;
      this.state = "refused";
      this.refusal = this.host.explain(error);
    }
    this.render();
    if (this.state === "ready") {
      const area = this.body.querySelector("textarea");
      area?.focus();
      area?.select();
    } else {
      // The way out of the refusal, if there is one.
      focusIn(this.body, ".commit-refusal .primary, .commit-refusal input");
    }
  }

  private async submit(): Promise<void> {
    const message = this.message.trim();
    if (!message || this.state !== "ready") return;
    const generation = this.generation;
    this.state = "committing";
    this.render();
    try {
      await this.host.commit(message);
      this.state = "ready";
      if (generation === this.generation) this.close();
    } catch (error) {
      this.state = "refused";
      this.refusal = this.host.explain(error);
      this.render();
    }
  }

  private render(): void {
    const parts: HTMLElement[] = [];
    const where = document.createElement("p");
    where.className = "description";
    where.textContent = this.where;
    parts.push(where);

    const list = document.createElement("ul");
    list.className = "commit-files";
    for (const file of this.files) {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = file.label;
      const discard = document.createElement("button");
      discard.type = "button";
      discard.textContent = i18n.t(
        "Discard",
        {},
        {
          comment: "Button: discards your edits to a file.",
        },
      );
      discard.setAttribute(
        "aria-label",
        i18n.t("Discard your edits to {file}", { file: file.label }),
      );
      discard.dataset.path = file.path;
      discard.disabled = this.state === "committing";
      discard.addEventListener("click", () => this.discard(file));
      item.append(name, discard);
      list.append(item);
    }
    parts.push(list);

    if (this.state === "checking") {
      parts.push(note(i18n.t("Asking whether you can commit here…")));
    } else if (this.state === "refused" && this.refusal) {
      parts.push(this.renderRefusal(this.refusal));
    }

    if (this.state === "ready" || this.state === "committing") {
      const form = document.createElement("form");
      form.className = "commit-form";
      const label = document.createElement("label");
      label.textContent = i18n.t(
        "Message",
        {},
        {
          comment: "A commit message, typed below.",
        },
      );
      const area = document.createElement("textarea");
      area.rows = 3;
      area.value = this.message;
      area.disabled = this.state === "committing";
      area.addEventListener("input", () => {
        this.message = area.value;
        button.disabled = !area.value.trim();
      });
      // Ctrl-Enter (or ⌘-Enter) commits from the message.
      area.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void this.submit();
        }
      });
      label.append(area);
      const button = document.createElement("button");
      button.type = "submit";
      button.className = "primary";
      button.disabled = this.state === "committing" || !this.message.trim();
      button.textContent =
        this.state === "committing"
          ? i18n.t("Committing…")
          : i18n.t(
              "Commit (button)",
              {},
              {
                message: "Commit",
                comment:
                  "Disambiguating id; only Commit is shown. Button: commits the edits.",
              },
            );
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void this.submit();
      });
      form.append(label, button);
      parts.push(form);
    }
    this.body.replaceChildren(...parts);
  }

  /** Leave a file out by discarding its edits. */
  private discard(file: CommitFile): void {
    const index = this.files.indexOf(file);
    const typed = this.message !== defaultMessage(this.files);
    this.host.discard(file.path);
    this.files = this.files.filter((f) => f !== file);
    if (!this.files.length) {
      this.close();
      return;
    }
    // A message the person wrote stays; the one made for them follows.
    if (!typed) this.message = defaultMessage(this.files);
    // The refusal, or the answer on its way, may be about that file: ask
    // again.
    if (this.state === "refused" || this.state === "checking")
      void this.check();
    else this.render();
    // Focus goes to the next file's Discard, as a list's would.
    const next = this.files[Math.min(index, this.files.length - 1)];
    focusIn(
      this.body,
      `.commit-files button[data-path="${CSS.escape(next?.path ?? "")}"]`,
    );
  }

  private renderRefusal(refusal: Refusal): HTMLElement {
    const box = document.createElement("div");
    box.className = "commit-refusal";
    box.setAttribute("role", "alert");
    const signIn = refusal.forge
      ? i18n.t("Sign in to {forge}", { forge: refusal.forge })
      : i18n.t("Sign in to the forge");
    // A message that only says what its button says ("Sign in to GitHub
    // to commit.") is left to the button.
    if (!(refusal.remedy === "sign-in" && refusal.onlyRemedy)) {
      const text = document.createElement("p");
      text.textContent = refusal.message;
      box.append(text);
    }
    const actions = document.createElement("div");
    actions.className = "commit-actions";
    if (refusal.remedy === "sign-in") {
      actions.append(button(signIn, () => this.host.signIn(), "primary"));
    } else if (refusal.remedy === "install") {
      const url = this.host.installUrl();
      if (url) actions.append(link(url, i18n.t("Give Vienna access")));
    } else if (refusal.remedy === "credentials") {
      const form = this.host.credentialsForm(() => void this.check());
      box.append(form);
      queueMicrotask(() => form.querySelector("input")?.focus());
    }
    if (refusal.link)
      actions.append(link(refusal.link.href, refusal.link.label));
    // Only where something may since have changed: a refusal that stands
    // (no push access, someone else's change) would just come back.
    if (refusal.remedy === "retry" || refusal.remedy === "install")
      actions.append(
        button(
          i18n.t("Try again"),
          () => void this.check(),
          refusal.remedy === "retry" ? "primary" : "",
        ),
      );
    if (actions.childElementCount) box.append(actions);
    return box;
  }
}

/** "Edit numerals.auf", or "Edit 3 files". */
function defaultMessage(files: readonly { path: string }[]): string {
  if (files.length === 1) {
    const path = files[0]?.path ?? "";
    return i18n.t(
      "Edit {file}",
      { file: path.split("/").pop() },
      { comment: "A commit's message, made for the person to change." },
    );
  }
  return i18n.t(
    "{count, plural, one {Edit # file} other {Edit # files}}",
    { count: files.length },
    { comment: "A commit's message, made for the person to change." },
  );
}

function note(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "description";
  p.textContent = text;
  return p;
}

function button(
  text: string,
  run: () => void,
  className = "",
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (className) b.className = className;
  b.addEventListener("click", run);
  return b;
}

/** Focus the first match, if any (after a redraw took the focus away). */
function focusIn(root: HTMLElement, selector: string): void {
  (root.querySelector(selector) as HTMLElement | null)?.focus();
}

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = text;
  return a;
}
