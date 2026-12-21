// The search palette: theorems, files and commands from one box. It can also
// show a fixed list for the moment (references to a name, say), filtered by
// what's typed.

import { i18n } from "../i18n";
import { rank } from "./match";

export interface PaletteEntry {
  label: string;
  note: string;
  /** What a query is matched against, when not the label. */
  key?: string;
  /** Set the label as code (a line of a proof, a declared name). */
  code?: boolean;
  /** Parts of the label to set in bold (what a search found), by offset. */
  marks?: ReadonlyArray<readonly [number, number]>;
  /** The label is a symbol to insert, set large. */
  glyph?: boolean;
  /** Shown greyed out and can't be chosen (with the note saying why). */
  disabled?: boolean;
  run?: () => void;
}

export class Palette {
  private scrim: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLUListElement;
  private entries: PaletteEntry[] = [];
  private selected = -1;
  private returnFocus: HTMLElement | null = null;
  private fixed: PaletteEntry[] | null = null;
  private readonly placeholder: string;

  constructor(
    root: HTMLElement,
    private provide: (query: string) => PaletteEntry[],
  ) {
    this.scrim = root;
    this.input = root.querySelector("input") as HTMLInputElement;
    this.list = root.querySelector("ul") as HTMLUListElement;
    this.placeholder = this.input.placeholder;
    this.input.addEventListener("input", () => this.refresh());
    this.input.addEventListener("keydown", (event) => this.onKey(event));
    this.scrim.addEventListener("mousedown", (event) => {
      if (event.target === this.scrim) this.close();
    });
    this.list.addEventListener("mousemove", (event) => {
      const li = (event.target as Element).closest(
        "li[data-index]",
      ) as HTMLElement | null;
      if (!li) return;
      const index = Number(li.dataset.index);
      if (index !== this.selected && !this.entries[index]?.disabled) {
        this.selected = index;
        this.paintSelection();
      }
    });
    this.list.addEventListener("click", (event) => {
      const li = (event.target as Element).closest(
        "li[data-index]",
      ) as HTMLElement | null;
      if (li) this.choose(Number(li.dataset.index));
    });
  }

  get isOpen(): boolean {
    return !this.scrim.hidden;
  }

  /**
   * Open with `query` typed. With `after`, the entry selected is the one
   * after the entry whose note that is, and `selectFrom` selects the
   * query's text from there, to be typed over.
   */
  open(
    query = "",
    options: { after?: string; selectFrom?: number } = {},
  ): void {
    this.fixed = null;
    this.input.placeholder = this.placeholder;
    this.show(query, options.selectFrom);
    if (options.after !== undefined) {
      const at = this.entries.findIndex((e) => e.note === options.after);
      if (at >= 0) {
        this.selected = at;
        this.move(1);
      }
    }
  }

  /** Show `entries` until the palette closes, filtered by what's typed. */
  openList(placeholder: string, entries: PaletteEntry[]): void {
    this.fixed = entries;
    this.input.placeholder = placeholder;
    this.show("");
  }

  /**
   * Recompute the entries, e.g. after something they show has loaded,
   * keeping the one selected if it's still there.
   */
  update(): void {
    if (this.isOpen) this.refresh(true);
  }

  get query(): string {
    return this.input.value.trim();
  }

  private show(query: string, selectFrom?: number): void {
    if (!this.isOpen) {
      this.returnFocus = document.activeElement as HTMLElement | null;
    }
    this.scrim.hidden = false;
    this.input.value = query;
    this.refresh();
    this.input.focus();
    // A query given to start from ("@", "+ dir/") is added to; anything
    // else left in the box is replaced by typing.
    if (query)
      this.input.setSelectionRange(selectFrom ?? query.length, query.length);
    else this.input.select();
  }

  close(): void {
    if (!this.isOpen) return;
    this.scrim.hidden = true;
    this.returnFocus?.focus();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private refresh(keep = false): void {
    const query = this.input.value.trim();
    const was = keep ? this.entries[this.selected] : undefined;
    this.entries = this.fixed
      ? query
        ? rank(query, this.fixed, (entry) => entry.key ?? entry.label)
        : this.fixed
      : this.provide(this.input.value);
    const same = was
      ? this.entries.findIndex(
          (e) => e.label === was.label && e.note === was.note && !e.disabled,
        )
      : -1;
    this.selected =
      same >= 0 ? same : this.entries.findIndex((entry) => !entry.disabled);
    this.list.replaceChildren(
      ...this.entries.map((entry, index) => {
        const li = document.createElement("li");
        li.dataset.index = String(index);
        li.id = `palette-${index}`;
        li.setAttribute("role", "option");
        if (entry.disabled) {
          li.classList.add("later");
          li.setAttribute("aria-disabled", "true");
        }
        if (entry.code) li.classList.add("code");
        if (entry.glyph) li.classList.add("glyph");
        const label = document.createElement("span");
        label.className = "label";
        label.append(...marked(entry.label, entry.marks));
        const note = document.createElement("small");
        note.textContent = entry.note;
        li.append(label, note);
        return li;
      }),
    );
    if (!this.entries.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.setAttribute("role", "option");
      li.setAttribute("aria-disabled", "true");
      li.textContent = i18n.t("Nothing matches “{query}”.", {
        query: this.input.value.trim(),
      });
      this.list.append(li);
    }
    this.paintSelection();
  }

  private paintSelection(): void {
    for (const li of this.list.querySelectorAll("li[data-index]")) {
      const on = Number((li as HTMLElement).dataset.index) === this.selected;
      li.classList.toggle("on", on);
      li.setAttribute("aria-selected", String(on));
      if (on) li.scrollIntoView({ block: "nearest" });
    }
    // Screen readers follow the selection from the input, which keeps focus.
    if (this.selected >= 0)
      this.input.setAttribute(
        "aria-activedescendant",
        `palette-${this.selected}`,
      );
    else this.input.removeAttribute("aria-activedescendant");
  }

  private move(step: number): void {
    const usable = this.entries
      .map((e, i) => (e.disabled ? -1 : i))
      .filter((i) => i >= 0);
    if (!usable.length) return;
    const at = usable.indexOf(this.selected);
    const next = usable[(at + step + usable.length) % usable.length];
    this.selected = next ?? -1;
    this.paintSelection();
  }

  private choose(index: number): void {
    const entry = this.entries[index];
    if (!entry || entry.disabled) return;
    this.scrim.hidden = true;
    this.returnFocus = null;
    entry.run?.();
  }

  private onKey(event: KeyboardEvent): void {
    // Keys that confirm or cancel a composition (an IME) are the IME's.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Tab") {
      // Focus stays in the box; the page behind isn't reachable from here.
      event.preventDefault();
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      this.move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      this.move(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      this.choose(this.selected);
    }
  }
}

/** `text`, with the parts `marks` gives in bold. */
function marked(
  text: string,
  marks: ReadonlyArray<readonly [number, number]> = [],
): Node[] {
  const nodes: Node[] = [];
  let at = 0;
  for (const [from, to] of marks) {
    if (from >= text.length) break;
    if (from < at) continue;
    if (from > at) nodes.push(document.createTextNode(text.slice(at, from)));
    const b = document.createElement("b");
    b.textContent = text.slice(from, to);
    nodes.push(b);
    at = to;
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}
