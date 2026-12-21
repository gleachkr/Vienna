// The file list: proof files grouped under their directories, each with its
// problem count and a dot when it has unsaved edits.

import { i18n } from "../i18n";
import { addCounts, type Counts, NO_COUNTS } from "../lsp/diagnostics";

export interface FileGroup {
  /** Directory relative to the opened folder; "" for the folder itself. */
  dir: string;
  files: Array<{ path: string; name: string }>;
}

export function groupByDir(paths: readonly string[], base = ""): FileGroup[] {
  const prefix = base ? `${base}/` : "";
  const groups = new Map<string, FileGroup>();
  for (const path of paths) {
    const relative = path.startsWith(prefix)
      ? path.slice(prefix.length)
      : path;
    const slash = relative.lastIndexOf("/");
    const dir = slash < 0 ? "" : relative.slice(0, slash);
    const name = slash < 0 ? relative : relative.slice(slash + 1);
    let group = groups.get(dir);
    if (!group) {
      group = { dir, files: [] };
      groups.set(dir, group);
    }
    group.files.push({ path, name });
  }
  const list = [...groups.values()];
  list.sort((a, b) =>
    a.dir === "" ? -1 : b.dir === "" ? 1 : a.dir.localeCompare(b.dir),
  );
  for (const group of list)
    group.files.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

export interface FileListState {
  groups: FileGroup[];
  current: string | null;
  counts: (path: string) => Counts;
  edited: (path: string) => boolean;
  collapsed: Set<string>;
}

/**
 * Draw the list, reusing the items already there. The list is repainted
 * whenever diagnostics or edits change, which can fall between a mouse
 * press and its release; replacing the button under the pointer then would
 * lose the click. So each item is kept (keyed by its path or directory)
 * and only what differs is changed.
 */
export function renderFileList(
  root: HTMLElement,
  state: FileListState,
): void {
  const existing = new Map<string, HTMLLIElement>();
  for (const li of root.children)
    if (li instanceof HTMLLIElement && li.dataset.key)
      existing.set(li.dataset.key, li);
  const items: HTMLLIElement[] = [];
  const item = (key: string): HTMLLIElement => {
    let li = existing.get(key);
    if (!li) {
      li = document.createElement("li");
      li.dataset.key = key;
      li.append(document.createElement("button"));
    }
    items.push(li);
    return li;
  };

  for (const group of state.groups) {
    const collapsed = state.collapsed.has(group.dir);
    if (group.dir) {
      const button = item(`dir:${group.dir}`)
        .firstElementChild as HTMLElement;
      setAttr(button, "class", "dir");
      button.dataset.dir = group.dir;
      setAttr(button, "aria-expanded", String(!collapsed));
      const summary = group.files.reduce(
        (acc, f) => addCounts(acc, state.counts(f.path)),
        NO_COUNTS,
      );
      const label = part(button, "span", "name", 0);
      setText(label, `${group.dir}/`);
      setBadge(button, collapsed ? summary : null);
    }
    if (collapsed) continue;
    for (const file of group.files) {
      const button = item(`file:${file.path}`)
        .firstElementChild as HTMLElement;
      setAttr(button, "class", group.dir ? "file nested" : "file");
      button.dataset.path = file.path;
      setAttr(button, "title", file.path);
      setAttr(
        button,
        "aria-current",
        file.path === state.current ? "true" : null,
      );
      setText(part(button, "span", "name", 0), file.name);
      const dot = button.querySelector(":scope > .edited");
      if (state.edited(file.path) && !dot) {
        const edited = document.createElement("span");
        edited.className = "edited";
        edited.title = i18n.t("Unsaved edits in this browser");
        edited.setAttribute("role", "img");
        edited.setAttribute(
          "aria-label",
          i18n.t("edited", {}, { comment: "A file has unsaved edits." }),
        );
        button.querySelector(":scope > .name")?.after(edited);
      } else if (!state.edited(file.path) && dot) dot.remove();
      setBadge(button, state.counts(file.path));
    }
  }

  // Move nodes only when the order has changed.
  const current = [...root.children];
  const same =
    current.length === items.length &&
    current.every((child, i) => child === items[i]);
  if (!same) root.replaceChildren(...items);
}

/** The child of `parent` with this class, created at `index` if missing. */
function part(
  parent: HTMLElement,
  tag: string,
  className: string,
  index: number,
): HTMLElement {
  const found = parent.querySelector<HTMLElement>(`:scope > .${className}`);
  if (found) return found;
  const el = document.createElement(tag);
  el.className = className;
  parent.insertBefore(el, parent.children[index] ?? null);
  return el;
}

function setAttr(el: Element, name: string, value: string | null): void {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** The problem count at the end of a button, or none. */
function setBadge(button: HTMLElement, counts: Counts | null): void {
  let badge = button.querySelector<HTMLElement>(":scope > .count");
  if (!counts) {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement("span");
    button.append(badge);
  }
  // The worst kind present: errors, then warnings, then open goals (in
  // the quiet colour, as work left rather than something wrong).
  const [kind, n] = counts.errors
    ? (["err", counts.errors] as const)
    : counts.warnings
      ? (["warn", counts.warnings] as const)
      : counts.goals
        ? (["goal", counts.goals] as const)
        : ([null, 0] as const);
  setAttr(badge, "class", kind ? `count ${kind}` : "count");
  setText(badge, n ? String(n) : "");
  const title =
    kind === "err"
      ? i18n.t("{count, plural, one {# error} other {# errors}}", {
          count: n,
        })
      : kind === "warn"
        ? i18n.t("{count, plural, one {# warning} other {# warnings}}", {
            count: n,
          })
        : kind === "goal"
          ? i18n.t(
              "{count, plural, one {# open goal} other {# open goals}}",
              {
                count: n,
              },
            )
          : null;
  setAttr(badge, "title", title);
}
