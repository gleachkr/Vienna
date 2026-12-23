// What scenarios share, Vienna's own and a plugin repository's (run.ts
// --with): the context each runs in, and steps many take.

import { hashFor } from "../../src/route";
import type { Host } from "./hosts";
import type { Page } from "./page";

export interface Context {
  page: Page;
  base: string;
  /** Which browser is running the scenario. */
  browser: string;
  control: { apiRequests: number; refuseApi: boolean; truncate: boolean };
  /** The git repository behind git.example.org/fixture/commit.git. */
  commitRepo: string;
  /** The hosts fixture/network's plugin tries: one it declares, one not. */
  hosts: { declared: Host; undeclared: Host };
}

export interface Scenario {
  name: string;
  run: (context: Context) => Promise<void>;
}

/**
 * A failure seen before and not explained: on CI, it fails the run, not
 * tried again as others are.
 */
export class Unexplained extends Error {}

/**
 * Another repository's scenarios (a plugin's, say), run by Vienna's
 * runner against this checkout of Vienna:
 *
 *   bun <vienna>/tests/e2e/run.ts --with tests/e2e/suite.ts [--site] …
 *
 * The module's default export. Only its scenarios run; their screenshots
 * land in out/ beside it.
 */
export interface Suite {
  scenarios: Scenario[];
  /**
   * Its fixture repositories, made under `temp` (a scratch folder, removed
   * after the run), by name: each served as `fixture/<name>`.
   */
  repositories(temp: string): Promise<Record<string, string>>;
  /**
   * Once the server is up: `forge(path)` is a fixture's file at the forge
   * mirror (`forge("fixture/x/main/plugin/")`), for a vienna.toml to name
   * a plugin it carries.
   */
  ready?(forge: (path: string) => string): Promise<void>;
}

/** The fixture repository most scenarios open (tests/fixtures/multi). */
export const REPO = "fixture/multi";

export function expect(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new Error(message);
}

/** The workbench has loaded and the checker has gone quiet. */
export const SETTLED =
  "document.querySelector('#status')?.dataset.settled === 'true'";

export async function open(
  context: Context,
  file = "main.auf",
  repo = REPO,
): Promise<void> {
  const { page } = context;
  // Going from one repository to another would change only the fragment,
  // which the page answers by reloading itself; going by way of a blank
  // page makes every open a plain page load, which the driver waits for.
  await page.goto("about:blank");
  await page.goto(`${context.base}${hashFor(repo, file)}`);
  await page.waitFor(SETTLED, "the checker to finish");
}

/**
 * Choose Vienna's language, as Settings would, for the next open: on
 * Vienna's origin, once its page has loaded (leaving sooner aborts its
 * fonts, which Firefox reports as an error).
 */
export async function useLanguage(
  context: Context,
  language: string,
): Promise<void> {
  const { page } = context;
  await page.goto(context.base);
  // Every face loaded, so none is left downloading.
  await page.eval(
    "Promise.allSettled([...document.fonts].map((f) => f.load())).then(() => true)",
  );
  await page.eval(
    `localStorage.setItem('vienna:settings', JSON.stringify({ language: ${JSON.stringify(language)} }))`,
  );
}

export const status = (page: Page) =>
  page.eval<string>("document.querySelector('#status').textContent");
export const currentFile = (page: Page) =>
  page.eval<string | null>(
    "document.querySelector('#files [aria-current=true]')?.dataset.path ?? null",
  );
export const currentIs = (path: string) =>
  `document.querySelector('#files [aria-current=true]')?.dataset.path === ${JSON.stringify(path)}`;

export const lineWith = (text: string) =>
  `[...document.querySelectorAll('.cm-line')].some(l => l.textContent.includes(${JSON.stringify(text)}))`;
/** Answer the plugin dialog: run them, after checking what it says. */
export async function allowPlugins(
  page: Page,
  says: string[],
): Promise<void> {
  await page.waitFor(
    "document.querySelector('dialog.plugins')?.open === true",
    "Vienna to ask about the plugin",
  );
  // What it says, and what its tooltips say (the files it downloads).
  const said = await page.eval<string>(
    "(d => d.textContent + [...d.querySelectorAll('[title]')].map(e => e.title).join('\\n'))(document.querySelector('dialog.plugins'))",
  );
  for (const part of says)
    expect(said.includes(part), `the dialog should say "${part}": ${said}`);
  await page.click({ selector: "dialog.plugins button.primary" });
}

/** Run a palette command that shows a panel, and wait for the panel. */
export async function showPanel(page: Page, command: string): Promise<void> {
  await page.press("k", "ctrl");
  await page.waitFor(
    "!document.querySelector('#palette').hidden",
    "the palette",
  );
  await page.type(command);
  await page.press("Enter");
  await page.waitFor(
    "!document.querySelector('#plugin-panel').hidden",
    "the panel",
  );
}

/** Run a palette command that shows a view, and wait for the view. */
export async function showView(page: Page, command: string): Promise<void> {
  await page.press("k", "ctrl");
  await page.waitFor(
    "!document.querySelector('#palette').hidden",
    "the palette",
  );
  await page.type(command);
  await page.press("Enter");
  await page.waitFor(
    "!document.querySelector('#plugin-view').hidden",
    "the view",
  );
}

/**
 * Drag a pane's divider `dx` across, over the frames on either side, and
 * see the pane's width follow; then double-click it back as it was.
 */
export async function dragDivider(
  page: Page,
  pane: string,
  dx: number,
): Promise<void> {
  const width = `document.querySelector(${JSON.stringify(pane)}).getBoundingClientRect().width`;
  const before = await page.eval<number>(width);
  // A frame or two for the browser to hit-test the panes where they are.
  await page.eval(
    "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))",
  );
  await page.drag({ selector: `${pane} > .divider` }, dx);
  const after = await page.eval<number>(width);
  expect(
    Math.abs(after - (before - dx)) < 3,
    `${pane} dragged ${dx}px from ${before}px wide: ${after}px`,
  );
  await page.eval(
    `document.querySelector(${JSON.stringify(`${pane} > .divider`)}).dispatchEvent(new MouseEvent("dblclick"))`,
  );
  const reset = await page.eval<number>(width);
  expect(
    Math.abs(reset - before) < 3,
    `${pane} back to ${before}px: ${reset}px`,
  );
}

export const completionShows = (text: string) =>
  `[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes(${JSON.stringify(text)}))`;

/** Whether a web font of this family has loaded (not a fallback). */
export const fontLoaded = (family: string) =>
  `document.fonts.ready.then(() => [...document.fonts].some(f => f.family.replace(/"/g, '') === ${JSON.stringify(family)} && f.status === 'loaded'))`;
