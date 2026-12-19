// The end-to-end scenarios. Each runs in a fresh browser context against
// the fixture repository (tests/fixtures/multi):
//
//   main.mm0  imports base.mm0      main.auf  includes lemmas.auf
//   base.auf  proves base_q by auto?   lemmas.auf  lemma lq

import { commitToMirror } from "../../scripts/mirror";
import { hashFor } from "../../src/route";
import type { Page } from "./page";

export interface Context {
  page: Page;
  base: string;
  /** Which browser is running the scenario. */
  browser: string;
  control: { apiRequests: number; refuseApi: boolean; truncate: boolean };
  /** The git repository behind git.example.org/fixture/commit.git. */
  commitRepo: string;
}

export interface Scenario {
  name: string;
  run: (context: Context) => Promise<void>;
}

const REPO = "fixture/multi";

/** A small project that checks without searching, for folder scenarios. */
const FOLDER_FILES = {
  "t.mm0":
    "delimiter $ ( ) $;\nprovable sort wff;\nterm P: wff;\naxiom p: $ P $;\ntheorem t: $ P $;\n",
  "t.auf": "t\n---\nl1: $ P $ by p\n",
};
const NOTATION_REPO = "fixture/notation";

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** The workbench has loaded and the checker has gone quiet. */
const SETTLED = `(() => {
  const s = document.querySelector('#status')?.textContent ?? '';
  return /checked/.test(s) && !/Checking|Starting/.test(s);
})()`;

/** Make a file with "New file…" in the palette, and wait to see it. */
async function newFile(page: Page, path: string): Promise<void> {
  await page.press("k", "ctrl");
  await page.waitFor(
    "!document.querySelector('#palette').hidden",
    "the palette",
  );
  await page.type("new file");
  await page.press("Enter");
  await page.waitFor(
    "document.querySelector('#palette input')?.value.startsWith('+')",
    "the palette, asking for a path",
  );
  await page.type(path);
  await page.waitFor(
    `document.querySelector('#palette li.on')?.textContent.startsWith(${JSON.stringify(`Create ${path}`)})`,
    `the offer to make ${path}`,
  );
  await page.press("Enter");
  await page.waitFor(currentIs(path), `${path} on screen`);
}

async function open(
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

const status = (page: Page) =>
  page.eval<string>("document.querySelector('#status').textContent");
const currentFile = (page: Page) =>
  page.eval<string | null>(
    "document.querySelector('#files [aria-current=true]')?.dataset.path ?? null",
  );
const currentIs = (path: string) =>
  `document.querySelector('#files [aria-current=true]')?.dataset.path === ${JSON.stringify(path)}`;

const lineWith = (text: string) =>
  `[...document.querySelectorAll('.cm-line')].some(l => l.textContent.includes(${JSON.stringify(text)}))`;
/** Answer the plugin dialog: run them, after checking what it says. */
async function allowPlugins(page: Page, says: string[]): Promise<void> {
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
async function showPanel(page: Page, command: string): Promise<void> {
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
async function showView(page: Page, command: string): Promise<void> {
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

/** What the Blueprint view draws: each theorem's status, by name. */
async function waitForBlueprint(
  page: Page,
  check: (shown: Record<string, string>) => boolean,
  what: string,
): Promise<Record<string, string>> {
  const start = Date.now();
  for (;;) {
    const shown = (
      await page.inFrames<Record<string, string> | null>(() => {
        const nodes = document.querySelectorAll("svg.canvas .node");
        if (!nodes.length) return null;
        const out: Record<string, string> = {};
        for (const node of nodes) {
          const name = node.querySelector("text")?.textContent ?? "";
          const status = [...node.classList].find((c) => c.startsWith("s-"));
          out[name] = status?.slice(2) ?? "";
        }
        return out;
      })
    ).find((s) => s !== null);
    if (shown && check(shown)) return shown;
    if (Date.now() - start > 30_000)
      throw new Error(
        `Timed out waiting for ${what}: ${JSON.stringify(shown)}`,
      );
    await Bun.sleep(100);
  }
}

/** What the Fitch panel shows: its proof's name, lines, marks, caret step. */
interface FitchShown {
  name: string;
  lines: string[];
  marks: Record<number, string>;
  current: number | null;
}

async function waitForFitch(
  page: Page,
  check: (shown: FitchShown) => boolean,
  what: string,
): Promise<FitchShown> {
  const start = Date.now();
  for (;;) {
    const shown = (
      await page.inFrames<FitchShown | null>(() => {
        const lines = document.querySelectorAll(".cm-line");
        if (
          !document.querySelector(".cm-editor") ||
          !document.querySelector("h1")
        )
          return null;
        const marks: Record<number, string> = {};
        for (const step of document.querySelectorAll(".cm-fitch-step")) {
          const status = [...step.classList].find((c) =>
            ["error", "goal", "warning"].includes(c),
          );
          if (status)
            marks[Number((step as HTMLElement).dataset.step)] = status;
        }
        const current = document.querySelector(".cm-fitch-current");
        const steps = [...lines].filter((l) => l.textContent?.trim());
        return {
          name: document.querySelector("h1 span")?.textContent ?? "",
          lines: steps.map((l) => l.textContent ?? ""),
          marks,
          current: current ? steps.indexOf(current) + 1 : null,
        };
      })
    ).find((s) => s !== null);
    if (shown && check(shown)) return shown;
    if (Date.now() - start > 20_000)
      throw new Error(
        `Timed out waiting for ${what}: ${JSON.stringify(shown)}`,
      );
    await Bun.sleep(100);
  }
}

const completionShows = (text: string) =>
  `[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes(${JSON.stringify(text)}))`;

/** Whether a web font of this family has loaded (not a fallback). */
const fontLoaded = (family: string) =>
  `document.fonts.ready.then(() => [...document.fonts].some(f => f.family.replace(/"/g, '') === ${JSON.stringify(family)} && f.status === 'loaded'))`;

export const scenarios: Scenario[] = [
  {
    name: "welcome",
    async run({ page, base }) {
      await page.goto(base);
      await page.waitFor(
        "!document.querySelector('#welcome').hidden",
        "the welcome screen",
      );
      const { headings, examples } = await page.eval<{
        headings: string[];
        examples: number;
      }>(`({
        headings: [...document.querySelectorAll('#welcome h1')].map(h => h.getAttribute('aria-label') ?? h.textContent),
        examples: document.querySelectorAll('#example-list a').length,
      })`);
      expect(
        headings.length === 1 && headings[0] === "Vienna",
        `expected one heading, "Vienna": ${JSON.stringify(headings)}`,
      );
      expect(examples > 0, "expected example repositories");
      // Bun's CSS printer has broken @font-face rules before, leaving the
      // system fallback in place without a word.
      await page.waitFor(fontLoaded("Jost Variable"), "Jost to load");
    },
  },
  {
    // The arithmetic demo checks cleanly through the language server: no
    // errors or warnings, only the exercises' open goals. First with just
    // the exercises open (the server reads what they import), then with
    // every file.
    name: "demo",
    async run(context) {
      await open(context, "exercises.auf", "demo/arithmetic");
      const { page } = context;
      let text = await status(page);
      expect(
        /1 of 14 files checked/.test(text),
        `expected one file: ${text}`,
      );
      expect(!/error|warning/.test(text), `expected no problems: ${text}`);
      expect(/7 open goals/.test(text), `expected the 7 open goals: ${text}`);
      // F8, with no problems, steps through the open goals; Shift F8 back.
      const goalLine = async (what: string) => {
        await page.waitFor(
          "/by \\?\\s*$/.test(document.querySelector('.cm-activeLine')?.textContent ?? '')",
          what,
        );
        return page.eval<string>(
          "document.querySelector('.cm-activeLineGutter')?.textContent ?? ''",
        );
      };
      await page.press("F8");
      const first = await goalLine("the caret on an open goal");
      await page.press("F8");
      await page.waitFor(
        `document.querySelector('.cm-activeLineGutter')?.textContent !== ${JSON.stringify(first)}`,
        "the caret to move on",
      );
      const second = await goalLine("the caret on the next open goal");
      expect(
        Number(second) > Number(first),
        `expected ${second} after ${first}`,
      );
      await page.press("F8", "shift");
      await page.waitFor(
        `document.querySelector('.cm-activeLineGutter')?.textContent === ${JSON.stringify(first)}`,
        "Shift F8 back to the first open goal",
      );
      await page.press("F8", "shift");
      await page.waitFor(
        `document.querySelector('.cm-activeLineGutter')?.textContent !== ${JSON.stringify(first)}`,
        "Shift F8 round to the last open goal",
      );
      const last = await goalLine("the caret on the last open goal");
      expect(Number(last) > Number(second), `expected ${last} last`);
      await page.press("k", "ctrl");
      await page.type("check every file");
      await page.press("Enter");
      await page.waitFor(
        "/14 files checked/.test(document.querySelector('#status').textContent) && !/Checking/.test(document.querySelector('#status').textContent)",
        "every file checked",
      );
      text = await status(page);
      expect(!/error|warning/.test(text), `expected no problems: ${text}`);
      expect(/7 open goals/.test(text), `expected the 7 open goals: ${text}`);
    },
  },
  {
    // The kernel check compiles the theory on screen with its proofs and
    // verifies the MMB; the download saves that MMB. The exercises, whose
    // goals are open, don't compile.
    name: "kernel",
    async run(context) {
      await open(context, "numerals.auf", "demo/arithmetic");
      const { page } = context;
      const command = async (text: string) => {
        await page.press("k", "ctrl");
        await page.waitFor(
          "!document.querySelector('#palette').hidden",
          "the palette",
        );
        await page.type(text);
        await page.press("Enter");
      };
      const note =
        "document.querySelector('#status .status-note')?.textContent ?? ''";
      await command("check with the kernel");
      await page.waitFor(
        `/^The kernel verified numerals\\.mm0: \\d+ KB/.test(${note})`,
        "the kernel's verdict",
      );
      // Catch the download rather than let the browser save it.
      await page.eval(`(() => {
        window.downloads = [];
        HTMLAnchorElement.prototype.click = function () {
          const name = this.download;
          fetch(this.href).then((r) => r.arrayBuffer()).then((b) => {
            const head = new TextDecoder().decode(new Uint8Array(b, 0, 4));
            window.downloads.push({ name, size: b.byteLength, head });
          });
        };
        return true;
      })()`);
      await command("download numerals.mmb");
      await page.waitFor("window.downloads.length === 1", "the download");
      const [download] =
        await page.eval<Array<{ name: string; size: number; head: string }>>(
          "window.downloads",
        );
      expect(
        download?.name === "numerals.mmb" &&
          download.head === "MM0B" &&
          download.size > 1000,
        `expected numerals.mmb: ${JSON.stringify(download)}`,
      );
      await page.click({
        selector: "#files button[data-path='exercises.auf']",
      });
      await page.waitFor(currentIs("exercises.auf"), "the exercises");
      await command("check with the kernel");
      await page.waitFor(
        `/^exercises\\.mm0 didn't compile \\(7 open goals\\)/.test(${note})`,
        "the exercises refused for their open goals",
      );
    },
  },
  {
    // Committing, on each kind of host: the edit, the form asking to sign
    // in first, the commit, and the committed text as the new start.
    name: "commit",
    async run(context) {
      const { page, base } = context;
      const note =
        "document.querySelector('#status .status-note')?.textContent ?? ''";
      for (const [repo, signIn, branch] of [
        ["fixture/commit", "GitHub", "local"],
        ["gitlab.com/fixture/commit", "GitLab", "local"],
        ["codeberg.org/fixture/commit", "Codeberg", "local"],
        ["git.example.org/fixture/commit.git", null, "main"],
      ] as const) {
        await open(context, "main.auf", repo);
        await page.click({ text: "main_s" });
        await page.press("Home");
        await page.type("-- committed from Vienna");
        await page.press("Enter");
        await page.waitFor(
          "document.querySelector('#status [data-action=commit]')",
          `${repo}: the edited count, to commit from`,
        );
        // The status line is redrawn as the checker runs; click once it's
        // quiet.
        await page.waitFor(SETTLED, `${repo}: the edit checked`);
        await page.click({ selector: "#status [data-action=commit]" });
        if (signIn) {
          await page.waitFor(
            `document.querySelector('.commit .commit-refusal button')?.textContent === ${JSON.stringify(`Sign in to ${signIn}`)}`,
            `${repo}: an offer to sign in first`,
          );
          // Signing in leaves the page and comes back: wait for the new
          // page, not the old one about to go.
          await page.eval(
            "(() => { window.__beforeSignIn = true; return true; })()",
          );
          await page.click({ selector: ".commit .commit-refusal button" });
          await page.waitFor(
            `!window.__beforeSignIn && ${SETTLED}`,
            `${repo}, back from signing in`,
          );
          await page.click({ selector: "#status [data-action=commit]" });
        } else {
          await page.waitFor(
            "document.querySelector('.commit .credentials input')",
            `${repo}: the sign-in form`,
          );
          await page.click({
            selector: ".commit .credentials input[name=user]",
          });
          await page.type("tester");
          await page.click({
            selector: ".commit .credentials input[name=password]",
          });
          await page.type("secret");
          await page.press("Enter");
        }
        await page.waitFor(
          "document.querySelector('.commit textarea')?.value === 'Edit main.auf'",
          `${repo}: the message, prefilled`,
        );
        await page.click({ selector: ".commit button.primary" });
        await page.waitFor(
          `/^Committed 1 file to ${branch} \\([0-9a-f]{7}\\)$/.test(${note})`,
          `${repo}: the commit`,
        );
        const after = await page.eval<{
          dialog: boolean;
          edited: boolean;
          marker: boolean;
        }>(`({
          dialog: document.querySelector('dialog.commit').open,
          edited: /edited/.test(document.querySelector('#status').textContent),
          marker: Boolean(document.querySelector('.cm-change-added, .cm-change-changed')),
        })`);
        expect(
          !after.dialog && !after.edited && !after.marker,
          `${repo}: expected a closed form, no edits and no change markers: ${JSON.stringify(after)}`,
        );
        // It's there for anyone who reads the repository.
        const committed = repo.endsWith(".git")
          ? Bun.spawnSync(["git", "show", "main:main.auf"], {
              cwd: context.commitRepo,
            }).stdout.toString()
          : await (
              await fetch(
                new URL(
                  repo.startsWith("fixture/")
                    ? `/__vienna/forge/raw.githubusercontent.com/${repo}/x/main.auf`
                    : repo.startsWith("gitlab.com/")
                      ? `/__vienna/forge/gitlab.com/api/v4/projects/${encodeURIComponent("fixture/commit")}/repository/files/main.auf/raw`
                      : "/__vienna/forge/codeberg.org/api/v1/repos/fixture/commit/raw/main.auf",
                  base,
                ),
              )
            ).text();
        expect(
          committed.includes("-- committed from Vienna\nmain_s"),
          `${repo}: the commit should hold the edit: ${committed}`,
        );
        // Reopened, the file is as committed, and not edited.
        await open(context, "main.auf", repo);
        const reopened = await page.eval<{ text: string; status: string }>(`({
          text: document.querySelector('.cm-content').textContent,
          status: document.querySelector('#status').textContent,
        })`);
        expect(
          reopened.text.includes("-- committed from Vienna") &&
            !/edited/.test(reopened.status),
          `${repo}: reopened as committed: ${JSON.stringify(reopened)}`,
        );
      }
    },
  },
  {
    // A new file, in a new folder: kept as an edit across a reload,
    // removable, and committed like any other edit, on a forge and on a
    // git server.
    name: "new-file",
    async run(context) {
      const { page, base } = context;
      const files =
        "[...document.querySelectorAll('#files button.file')].map(b => b.dataset.path).join()";
      await open(context, "main.auf", "fixture/commit");
      await newFile(page, "more/extra.mm0");
      await page.type("-- extra");
      await page.waitFor(
        "/1 file edited/.test(document.querySelector('#status').textContent)",
        "the new file, counted as edited",
      );
      await Bun.sleep(700); // the save runs half a second after typing stops
      // Kept across a reload, from the browser's storage.
      await open(context, "more/extra.mm0", "fixture/commit");
      const kept = await page.eval<string>(
        "document.querySelector('.cm-content').textContent",
      );
      expect(kept === "-- extra", `expected the new file's text: ${kept}`);
      // Removing it takes it out of the project.
      await page.press("k", "ctrl");
      await page.type("remove this new file");
      await page.press("Enter");
      await page.waitFor(
        `!${files}.includes('more/extra.mm0')`,
        "the new file removed",
      );
      // Made again, and committed.
      await page.eval(
        `(() => { localStorage.setItem('vienna:accounts', JSON.stringify({
          'github.com': { host: 'github.com', user: 'tester', token: 'mock-token' },
          'git.example.org': { host: 'git.example.org', user: 'tester', token: 'secret', basic: true },
        })); return true; })()`,
      );
      for (const [repo, branch] of [
        ["fixture/commit", "local"],
        ["git.example.org/fixture/commit.git", "main"],
      ] as const) {
        await open(context, "main.auf", repo);
        await newFile(page, "more/extra.mm0");
        await page.type("-- extra");
        await page.waitFor(SETTLED, `${repo}: the new file checked`);
        await page.waitFor(
          "document.querySelector('#status [data-action=commit]')",
          `${repo}: the edited count`,
        );
        await page.click({ selector: "#status [data-action=commit]" });
        await page.waitFor(
          "document.querySelector('.commit textarea')?.value === 'Edit extra.mm0'",
          `${repo}: the commit form`,
        );
        await page.click({ selector: ".commit button.primary" });
        await page.waitFor(
          `/^Committed 1 file to ${branch}/.test(document.querySelector('#status .status-note')?.textContent ?? '')`,
          `${repo}: the commit`,
        );
        const committed = repo.endsWith(".git")
          ? Bun.spawnSync(["git", "show", "main:more/extra.mm0"], {
              cwd: context.commitRepo,
            }).stdout.toString()
          : await (
              await fetch(
                new URL(
                  `/__vienna/forge/raw.githubusercontent.com/${repo}/x/more/extra.mm0`,
                  base,
                ),
              )
            ).text();
        expect(committed === "-- extra", `${repo}: committed ${committed}`);
        if (repo.endsWith(".git")) {
          const fsck = Bun.spawnSync(["git", "fsck", "--strict"], {
            cwd: context.commitRepo,
          });
          expect(fsck.exitCode === 0, `git fsck: ${fsck.stderr.toString()}`);
        }
        // Reopened, it's the repository's file now, not an edit.
        await open(context, "more/extra.mm0", repo);
        const status = await page.eval<string>(
          "document.querySelector('#status').textContent",
        );
        expect(!/edited/.test(status), `${repo}: still edited: ${status}`);
      }
    },
  },
  {
    // A repository with no proof files yet says so, and starts from a new
    // file.
    name: "empty-repository",
    async run(context) {
      const { page, base } = context;
      await page.goto(`${base}?repo=fixture/empty`);
      await page.waitFor(
        "document.querySelector('#notice')?.textContent === 'Nothing here yet'",
        "the notice",
      );
      await page.waitFor(
        // Nothing to report: no file, nothing under way, no "No problems".
        "(t => !/Fetching|Downloading|Starting|Checking|problems|checked/.test(t))(document.querySelector('#status').textContent) && document.querySelector('#status .hash')",
        "a status line with nothing under way",
      );
      await newFile(page, "first.mm0");
      await page.type("provable sort wff;");
      await page.waitFor(SETTLED, "the new file checked");
      const state = await page.eval<{ notice: boolean; status: string }>(`({
        notice: !document.querySelector('#notice').hidden,
        status: document.querySelector('#status').textContent,
      })`);
      expect(
        !state.notice && /1 file edited/.test(state.status),
        `expected the new file in place of the notice: ${JSON.stringify(state)}`,
      );
    },
  },
  {
    // Someone else changed the edited file meanwhile: the commit is
    // refused, naming it, and the edit stays.
    name: "commit-refused",
    async run(context) {
      const { page } = context;
      await page.goto(`${context.base}?repo=fixture/commit`);
      await page.waitFor(SETTLED, "the repository");
      await page.eval(
        `(() => { localStorage.setItem('vienna:accounts', JSON.stringify({ 'github.com': { host: 'github.com', user: 'tester', token: 'mock-token' } })); return true; })()`,
      );
      await open(context, "main.auf", "fixture/commit");
      await page.click({ text: "main_s" });
      await page.press("Home");
      await page.type("-- mine");
      await page.press("Enter");
      await page.waitFor(
        "document.querySelector('#status [data-action=commit]')",
        "the edited count",
      );
      await page.waitFor(SETTLED, "the edit checked");
      commitToMirror("github.com/fixture/commit", {
        "main.auf": "-- theirs\n",
      });
      await page.click({ selector: "#status [data-action=commit]" });
      await page.waitFor(
        "document.querySelector('.commit textarea')",
        "the commit form",
      );
      await page.click({ selector: ".commit button.primary" });
      await page.waitFor(
        "/^main\\.auf has changed since you opened it/.test(document.querySelector('.commit-refusal')?.textContent ?? '')",
        "the refusal, naming main.auf",
      );
      await page.press("Escape");
      const status = await page.eval<string>(
        "document.querySelector('#status').textContent",
      );
      expect(/1 file edited/.test(status), `the edit should stay: ${status}`);
    },
  },
  {
    // Someone else changed the file between visits: the edit comes back,
    // said to be behind, and its commit is refused rather than reverting
    // their change.
    name: "stale-edit",
    async run(context) {
      const { page } = context;
      await page.goto(`${context.base}#fixture/commit`);
      await page.waitFor(SETTLED, "the repository");
      await page.eval(
        `(() => { localStorage.setItem('vienna:accounts', JSON.stringify({ 'github.com': { host: 'github.com', user: 'tester', token: 'mock-token' } })); return true; })()`,
      );
      await open(context, "main.auf", "fixture/commit");
      await page.click({ text: "main_s" });
      await page.press("Home");
      await page.type("-- mine");
      await page.press("Enter");
      await page.waitFor(SETTLED, "the edit checked");
      await Bun.sleep(700); // the edit kept
      commitToMirror("github.com/fixture/commit", {
        "main.auf": "-- theirs\n",
      });
      // Past the saved listing, as "Reload from GitHub" does.
      await page.eval(
        "(() => { sessionStorage.setItem('vienna:fresh', '1'); return true; })()",
      );
      await open(context, "main.auf", "fixture/commit");
      const note = await page.eval<string>(
        "document.querySelector('#status .status-note')?.textContent ?? ''",
      );
      expect(
        /^main\.auf changed on GitHub after you edited it/.test(note),
        `expected a note that main.auf moved on: ${note}`,
      );
      expect(
        await page.eval<boolean>(lineWith("-- mine")),
        "the edit should be back",
      );
      await page.click({ selector: "#status [data-action=commit]" });
      await page.waitFor(
        "document.querySelector('.commit textarea')",
        "the commit form",
      );
      await page.click({ selector: ".commit button.primary" });
      await page.waitFor(
        "/^main\\.auf has changed since you opened it/.test(document.querySelector('.commit-refusal')?.textContent ?? '')",
        "the refusal, naming main.auf",
      );
    },
  },
  {
    // The commit form keeps a message the person wrote through a discard,
    // and keeps the keyboard: shortcuts don't reach the page behind.
    name: "commit-form",
    async run(context) {
      const { page } = context;
      await page.goto(`${context.base}#fixture/commit`);
      await page.waitFor(SETTLED, "the repository");
      await page.eval(
        `(() => { localStorage.setItem('vienna:accounts', JSON.stringify({ 'github.com': { host: 'github.com', user: 'tester', token: 'mock-token' } })); return true; })()`,
      );
      await open(context, "main.auf", "fixture/commit");
      await page.click({ text: "main_s" });
      await page.press("Home");
      await page.type("-- mine");
      await page.press("Enter");
      await newFile(page, "extra.auf");
      await page.waitFor(SETTLED, "the edits checked");
      await page.click({ selector: "#status [data-action=commit]" });
      await page.waitFor(
        "document.querySelector('.commit textarea')?.value === 'Edit 2 files'",
        "the commit form, for both files",
      );
      // The prefilled message is selected: typing replaces it.
      await page.type("Mine, written");
      await page.press("k", "ctrl");
      await page.click({
        selector: '.commit-files button[data-path="extra.auf"]',
      });
      const after = await page.eval<{
        message: string;
        files: number;
        palette: boolean;
        focus: string | null;
      }>(`({
        message: document.querySelector('.commit textarea').value,
        files: document.querySelectorAll('.commit-files li').length,
        palette: !document.querySelector('#palette').hidden,
        focus: document.activeElement?.dataset?.path ?? null,
      })`);
      expect(
        after.message === "Mine, written" &&
          after.files === 1 &&
          !after.palette &&
          after.focus === "main.auf",
        `expected the message kept, one file, no palette, focus on the next Discard: ${JSON.stringify(after)}`,
      );
    },
  },
  {
    // A file the server only reads (never shown) changes off screen: the
    // open file that imports it is checked again.
    name: "imports-recheck",
    async run(context) {
      const { page } = context;
      await open(context, "base.mm0");
      // `term S: wff;` becomes `term T: wff;`.
      await page.click({ text: "S" });
      await page.press("End");
      for (let i = 0; i < "S: wff;".length; i++)
        await page.press("Backspace");
      await page.type("T: wff;");
      await page.waitFor(SETTLED, "the edit checked");
      await Bun.sleep(700); // the edit kept
      // main.mm0 alone is shown: base.mm0 is read, not opened.
      await open(context, "main.mm0");
      await page.waitFor(
        "/error/.test(document.querySelector('#status').textContent)",
        "main.mm0's error, S being gone",
      );
      await page.press("k", "ctrl");
      await page.type("discard all edits");
      await page.press("Enter");
      await page.waitFor(
        `${SETTLED} && !/error/.test(document.querySelector('#status').textContent)`,
        "main.mm0 checked again, without the error",
      );
    },
  },
  {
    // Links from before hash routing still open, and become hash links.
    name: "old-links",
    async run(context) {
      const { page, base } = context;
      await page.goto(`${base}?repo=fixture/multi&file=base.auf`);
      await page.waitFor(SETTLED, "the repository");
      const where = await page.eval<{ search: string; hash: string }>(
        "({ search: location.search, hash: location.hash })",
      );
      expect(
        (await currentFile(page)) === "base.auf" &&
          where.search === "" &&
          where.hash === "#fixture/multi/-/base.auf",
        `expected base.auf, at a hash link: ${JSON.stringify(where)}`,
      );
      // Another place in the fragment (an edited address, Back) opens it.
      await page.eval(
        "(() => { location.hash = '#fixture/notation/-/logic.mm0'; return true; })()",
      );
      await page.waitFor(
        `document.querySelector('#repo-name')?.textContent === 'fixture/notation' && ${SETTLED}`,
        "fixture/notation, opened from the fragment",
      );
      expect(
        (await currentFile(page)) === "logic.mm0",
        "expected logic.mm0 on screen",
      );
    },
  },
  {
    name: "opens",
    async run(context) {
      await open(context);
      const { page } = context;
      const files = await page.eval<string[]>(
        "[...document.querySelectorAll('#files button.file')].map(b => b.dataset.path)",
      );
      expect(files.length === 5, `expected 5 files, got ${files.join(", ")}`);
      expect(
        (await currentFile(page)) === "main.auf",
        "main.auf should be shown",
      );
      const text = await status(page);
      expect(!/error/.test(text), `unexpected errors: ${text}`);
      await page.waitFor(fontLoaded("JuliaMono"), "JuliaMono to load");
      const meter = await page.eval<boolean>(
        "document.querySelector('#status').classList.contains('loading')",
      );
      expect(!meter, "the progress meter should be gone once checked");
    },
  },
  {
    // The same project from GitLab (in a nested group), from Codeberg, and
    // from a git server without a forge, read with git's own protocol.
    name: "forges",
    async run(context) {
      const { page } = context;
      for (const [repo, ref] of [
        ["gitlab.com/fixture/group/multi", "local"],
        ["codeberg.org/fixture/multi", "local"],
        ["git.example.org/fixture/multi.git", "main"],
      ] as const) {
        await open(context, "main.auf", repo);
        const shown = await page.eval<{
          title: string;
          ref: string;
          files: number;
        }>(`({
          title: document.querySelector('#repo-name').textContent,
          ref: document.querySelector('#repo-ref').firstChild?.textContent ?? '',
          files: document.querySelectorAll('#files button.file').length,
        })`);
        expect(
          shown.title === repo && shown.ref === ref && shown.files === 5,
          `expected ${repo} at ${ref} with 5 files: ${JSON.stringify(shown)}`,
        );
        const text = await status(page);
        expect(!/error/.test(text), `${repo}: unexpected errors: ${text}`);
      }
      // A branch with slashes in its name: the server says where it ends.
      await open(
        context,
        "main.auf",
        "git.example.org/fixture/multi.git@feature/-/x",
      );
      const branch = await page.eval<{ ref: string; file: string | null }>(`({
        ref: document.querySelector('#repo-ref').firstChild?.textContent ?? '',
        file: document.querySelector('#files [aria-current=true]')?.dataset.path ?? null,
      })`);
      expect(
        branch.ref === "feature/-/x" && branch.file === "main.auf",
        `expected main.auf on feature/-/x: ${JSON.stringify(branch)}`,
      );
    },
  },
  {
    // Private repositories on each forge: the welcome screen offers to sign
    // in, the forge (played by the mirror) sends the browser back, and the
    // repository opens. GitHub's sign-in goes through the proxy.
    name: "sign-in",
    async run(context) {
      const { page, base } = context;
      for (const [repo, forge] of [
        ["fixture/secret", "GitHub"],
        ["gitlab.com/fixture/secret", "GitLab"],
        ["codeberg.org/fixture/secret", "Codeberg"],
      ] as const) {
        await page.goto(
          `${base}?${new URLSearchParams({ repo, file: "main.auf" })}`,
        );
        await page.waitFor(
          `document.querySelector('#open-error .remedy')?.textContent === ${JSON.stringify(`Sign in to ${forge}`)}`,
          `an offer to sign in to ${forge}`,
        );
        await page.click({ selector: "#open-error .remedy" });
        await page.waitFor(SETTLED, `${repo}, once signed in`);
        expect(
          (await page.eval<string>(
            "document.querySelector('#repo-name').textContent",
          )) === repo,
          `expected ${repo} open`,
        );
      }
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings",
      );
      const states = await page.eval<string[]>(
        "[...document.querySelectorAll('#settings .account-state')].map(s => s.textContent)",
      );
      expect(
        states.length === 3 &&
          states.every((s) => s === "Signed in as tester"),
        `expected three accounts signed in: ${JSON.stringify(states)}`,
      );
      await page.click({
        selector:
          "#settings .account[data-host='github.com'] button:last-child",
      });
      await page.waitFor(
        "document.querySelector(\"#settings .account[data-host='github.com'] .account-state\").textContent === 'Not signed in'",
        "signing out of GitHub",
      );
    },
  },
  {
    // A git server without a forge, wanting a user name and password: the
    // welcome screen asks for them, says so when they're wrong, and opens
    // the repository once they're right. They show in Settings.
    name: "git-sign-in",
    async run(context) {
      const { page, base } = context;
      const repo = "git.example.org/fixture/secret.git";
      const signIn = async (user: string, password: string) => {
        await page.waitFor(
          "document.querySelector('form.credentials')",
          "the sign-in form",
        );
        await page.click({ selector: "form.credentials input[name=user]" });
        await page.type(user);
        await page.click({
          selector: "form.credentials input[name=password]",
        });
        await page.type(password);
        await page.press("Enter");
      };
      await page.goto(
        `${base}?${new URLSearchParams({ repo, file: "main.auf" })}`,
      );
      await page.waitFor(
        "/asks you to sign in/.test(document.querySelector('#open-error').textContent)",
        "the server asking for a sign-in",
      );
      await signIn("tester", "wrong");
      await page.waitFor(
        "/didn't accept/.test(document.querySelector('#open-error')?.textContent ?? '')",
        "the wrong password refused",
      );
      await signIn("tester", "secret");
      await page.waitFor(SETTLED, "the repository, once signed in");
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings",
      );
      const state = await page.eval<string>(
        "document.querySelector(\"#settings .account[data-host='git.example.org'] .account-state\")?.textContent ?? ''",
      );
      expect(state === "Signed in as tester", `unexpected account: ${state}`);
    },
  },
  {
    // A folder on this computer, read and written through a directory
    // handle (an origin-private folder stands in for the picker's). Edits
    // go into the files, and the git branch shows as the ref.
    name: "folder",
    async run(context) {
      const { page, base } = context;
      await page.goto(base);
      await page.waitFor(
        "!document.querySelector('#welcome').hidden",
        "the welcome screen",
      );
      const id = await page.eval<string>(
        async (files: Record<string, string>) => {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle("proofs", {
            create: true,
          });
          const write = async (
            at: FileSystemDirectoryHandle,
            name: string,
            text: string,
          ) => {
            const file = await at.getFileHandle(name, { create: true });
            const stream = await file.createWritable();
            await stream.write(text);
            await stream.close();
          };
          for (const [name, text] of Object.entries(files))
            await write(dir, name, text);
          const git = await dir.getDirectoryHandle(".git", { create: true });
          await write(git, "HEAD", "ref: refs/heads/proving\n");
          const hook = (
            window as unknown as {
              viennaTest: {
                rememberHandle(h: FileSystemDirectoryHandle): Promise<string>;
              };
            }
          ).viennaTest;
          return hook.rememberHandle(dir);
        },
        FOLDER_FILES,
      );
      await open(context, "t.auf", `folder:${id}`);
      const header = await page.eval<string>(
        "document.querySelector('#repo-name').textContent + ' @ ' + document.querySelector('#repo-ref').textContent",
      );
      expect(
        header === "proofs @ proving · saved to the folder",
        `unexpected header: ${header}`,
      );
      await page.click({ text: "l1" });
      await page.press("End");
      await page.type(" -- checked");
      await page.waitFor(
        `navigator.storage.getDirectory()
          .then(root => root.getDirectoryHandle('proofs'))
          .then(dir => dir.getFileHandle('t.auf'))
          .then(handle => handle.getFile())
          .then(file => file.text())
          .then(text => text.includes('by p -- checked'))`,
        "the edit to be saved into the file",
      );
      // Changed outside Vienna (a git pull, say), the file isn't saved
      // over until the person chooses to.
      await page.eval(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("proofs");
        const file = await dir.getFileHandle("t.auf");
        const stream = await file.createWritable();
        await stream.write("pulled\n");
        await stream.close();
      });
      await page.type(" again");
      await page.waitFor(
        "/t.auf changed in the folder outside Vienna, so your edits to it aren't saved/.test(document.querySelector('#status').textContent)",
        "the refused save, said",
      );
      const kept = await page.eval<string>(`navigator.storage.getDirectory()
          .then(root => root.getDirectoryHandle('proofs'))
          .then(dir => dir.getFileHandle('t.auf'))
          .then(handle => handle.getFile())
          .then(file => file.text())`);
      expect(
        kept === "pulled\n",
        `the outside change was overwritten: ${kept}`,
      );
      await page.click({ selector: "#status [data-action=overwrite]" });
      await page.waitFor(
        `navigator.storage.getDirectory()
          .then(root => root.getDirectoryHandle('proofs'))
          .then(dir => dir.getFileHandle('t.auf'))
          .then(handle => handle.getFile())
          .then(file => file.text())
          .then(text => text.includes('by p -- checked again'))`,
        "the edit, saved over the outside change",
      );
      await page.waitFor(
        "!/outside Vienna/.test(document.querySelector('#status').textContent)",
        "the warning to go",
      );
      // A new file, in a new folder, is made in the folder at once.
      await newFile(page, "sub/n.mm0");
      await page.type("-- new");
      await page.waitFor(
        `navigator.storage.getDirectory()
          .then(root => root.getDirectoryHandle('proofs'))
          .then(dir => dir.getDirectoryHandle('sub'))
          .then(dir => dir.getFileHandle('n.mm0'))
          .then(handle => handle.getFile())
          .then(file => file.text())
          .then(text => text === '-- new')
          .catch(() => false)`,
        "the new file, written into the folder",
      );
      // A file changed outside Vienna while it was elsewhere is noticed on
      // coming back, and a reload takes it.
      await page.eval(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("proofs");
        const file = await dir.getFileHandle("t.mm0");
        const stream = await file.createWritable();
        await stream.write("-- pulled\n");
        await stream.close();
        dispatchEvent(new Event("focus"));
      });
      await page.waitFor(
        "/t.mm0 was changed in the folder outside Vienna/.test(document.querySelector('#status').textContent) && !document.querySelector('#status [data-action=overwrite]')",
        "the outside change, said",
      );
      await page.click({ selector: "#status [data-action=reload]" });
      await page.waitFor(
        "document.querySelector('.files')?.textContent.includes('n.mm0') && !/outside Vienna/.test(document.querySelector('#status').textContent)",
        "the folder, reloaded",
      );
    },
  },
  {
    // Where a browser can't keep a folder, its proof files are copied in
    // and edits stay in the browser, as for a repository.
    name: "folder-copy",
    async run(context) {
      const { page, base } = context;
      await page.goto(base);
      await page.waitFor(
        "!document.querySelector('#welcome').hidden",
        "the welcome screen",
      );
      const id = await page.eval<string>(
        (files: Record<string, string>) => {
          const list = Object.entries(files).map(([name, text]) => {
            const file = new File([text], name);
            Object.defineProperty(file, "webkitRelativePath", {
              value: `proofs/${name}`,
            });
            return file;
          });
          const hook = (
            window as unknown as {
              viennaTest: { copyFiles(files: File[]): Promise<string> };
            }
          ).viennaTest;
          return hook.copyFiles(list);
        },
        { ...FOLDER_FILES, "node_modules/x.mm0": "ignored" },
      );
      await open(context, "t.auf", `folder:${id}`);
      const files = await page.eval<string[]>(
        "[...document.querySelectorAll('#files button.file')].map(b => b.dataset.path)",
      );
      expect(
        files.join() === "t.auf,t.mm0",
        `unexpected files: ${files.join()}`,
      );
      await page.click({ text: "l1" });
      await page.press("End");
      await page.type(" -- kept");
      await page.waitFor(
        "document.querySelector('#files .edited')",
        "the edited dot",
      );
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      await page.waitFor(
        lineWith("by p -- kept"),
        "the edit, kept in the browser",
      );
      const recent = await page.eval<boolean>(
        "JSON.parse(localStorage.getItem('vienna:recent')).some(r => r.label === 'proofs (copy of a folder)')",
      );
      expect(recent, "the folder should be listed as recent, by name");
    },
  },
  {
    name: "edit",
    async run(context) {
      await open(context);
      const { page } = context;
      // The file list's buttons survive repaints, so a click landing as the
      // list updates (with new counts, or the edited dot) isn't lost.
      await page.eval(
        "(() => { window.__fileButton = document.querySelector(\"#files [data-path='main.auf']\"); })()",
      );
      await page.click({ text: "main_s" });
      await page.press("End");
      await page.type("x");
      await page.waitFor(
        "/error/.test(document.querySelector('#status').textContent)",
        "an error for the renamed proof block",
      );
      await page.waitFor(
        "document.querySelector('#files .edited')",
        "the edited dot",
      );
      expect(
        await page.eval(
          "window.__fileButton.isConnected && window.__fileButton.querySelector('.edited') !== null",
        ),
        "the file's button should be updated in place, not replaced",
      );
      expect(
        await page.eval(
          "Boolean(document.querySelector('.cm-change-changed'))",
        ),
        "a change marker on the edited line",
      );
      await page.press("z", "ctrl");
      await page.waitFor(
        "!/error/.test(document.querySelector('#status').textContent)",
        "the error to clear after undo",
      );
      await page.waitFor(
        "!document.querySelector('#files .edited')",
        "the edited dot to clear after undo",
      );
    },
  },
  {
    name: "hover",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.hover({ text: "lq" });
      await page.waitFor(
        "/lemma/i.test(document.querySelector('.cm-tooltip-hover')?.textContent ?? '')",
        "a hover describing the lemma",
      );
    },
  },
  {
    name: "definition",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.click({ text: "lq" });
      await page.press("F12");
      await page.waitFor(currentIs("lemmas.auf"), "the jump to lemmas.auf");
    },
  },
  {
    name: "palette",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("base_q");
      await page.waitFor(
        "document.querySelector('#palette li.on')?.textContent.startsWith('base_q')",
        "base_q at the top",
      );
      await page.press("Enter");
      await page.waitFor(currentIs("base.auf"), "the jump to base_q's proof");
    },
  },
  {
    name: "code-action",
    async run(context) {
      await open(context, "base.auf");
      const { page } = context;
      await page.click({ text: "auto?" });
      await page.waitFor(
        "document.querySelector('.cm-vienna-bulb')",
        "a suggestion marker",
      );
      await page.press(".", "ctrl");
      await page.waitFor(
        "document.querySelector('.vienna-menu button')",
        "the suggestion menu",
      );
      await page.press("Enter");
      await page.waitFor(
        "![...document.querySelectorAll('.cm-line')].some(l => l.textContent.includes('auto?'))",
        "auto? to be replaced",
      );
    },
  },
  {
    name: "reload-keeps-edits",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.click({ text: "include" });
      await page.type("-- kept\n");
      await page.waitFor(
        "document.querySelector('#files .edited')",
        "the edited dot",
      );
      await Bun.sleep(700); // the save runs half a second after typing stops
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      expect(
        await page.eval(
          "[...document.querySelectorAll('.cm-line')].some(l => l.textContent === '-- kept')",
        ),
        "the edit should survive the reload",
      );
    },
  },
  {
    // GitHub lists a huge repository only in part; the header says so.
    name: "partial-listing",
    async run(context) {
      context.control.truncate = true;
      await open(context);
      const note = await context.page.eval<string | null>(
        "document.querySelector('#repo-ref .listing-note')?.textContent ?? null",
      );
      expect(
        note?.includes("partial listing"),
        `expected the note, got ${note}`,
      );
    },
  },
  {
    name: "saved-copy",
    async run(context) {
      await open(context);
      const { page, control } = context;
      const first = control.apiRequests;
      expect(first > 0, "the first load should ask for the listing");
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      expect(
        control.apiRequests === first,
        "a quick reload should reuse the listing",
      );
      control.refuseApi = true;
      await page.eval("sessionStorage.setItem('vienna:fresh', '1')");
      await page.reload();
      await page.waitFor(
        "/saved copy/.test(document.querySelector('#repo-ref').textContent)",
        "the saved-copy note",
      );
      await page.waitFor(SETTLED, "the saved copy to load");
    },
  },
  {
    name: "files-toggle",
    async run(context) {
      await open(context);
      const { page } = context;
      const hidden =
        "document.querySelector('#workbench').classList.contains('files-hidden')";
      await page.press("b", "ctrl");
      await page.waitFor(hidden, "the file list to hide");
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      expect(await page.eval(hidden), "the hidden list should be remembered");
    },
  },
  {
    name: "settings",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings dialog",
      );
      await page.click({ selector: "#settings input[value=dark]" });
      await page.waitFor(
        "document.documentElement.dataset.theme === 'dark'",
        "the dark theme",
      );
      await page.press("Escape");
      await page.waitFor(
        "!document.querySelector('#settings').open",
        "Escape to close the settings",
      );
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      expect(
        await page.eval("document.documentElement.dataset.theme === 'dark'"),
        "the theme should be remembered",
      );
    },
  },
  {
    name: "phone",
    async run(context) {
      const { page } = context;
      await page.viewport(390, 760, true);
      await open(context);
      const hidden =
        "document.querySelector('#workbench').classList.contains('files-hidden')";
      expect(
        await page.eval(hidden),
        "phones should start with the list hidden",
      );
      await page.click({ selector: "#files-toggle" });
      await page.waitFor(`!${hidden}`, "the list to open");
      await page.click({ selector: "#files button[data-path='base.mm0']" });
      await page.waitFor(
        `${hidden} && ${currentIs("base.mm0")}`,
        "base.mm0, list closed",
      );
      const width = await page.eval<number>(
        "document.documentElement.scrollWidth",
      );
      expect(
        width <= 390,
        `the page should not scroll sideways (${width}px)`,
      );
    },
  },
  {
    name: "notation-operator",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      // In "l1: $ a → b → a $", just before the first arrow.
      await page.caret("a → b", 2);
      await page.type("-");
      await page.waitFor(completionShows("→"), "→ offered for -");
      await Bun.sleep(150); // CodeMirror ignores Enter for 75 ms after opening
      await page.press("Enter");
      await page.waitFor(lineWith("a →→ b"), "→ inserted in place of -");
    },
  },
  {
    name: "notation-backslash",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("a → b", 2);
      await page.type("\\im");
      await page.waitFor(completionShows("→"), "the project's → for \\imp");
      await Bun.sleep(150); // CodeMirror ignores Enter for 75 ms after opening
      await page.press("Enter");
      await page.waitFor(lineWith("a →→ b"), "→ inserted for \\imp");
      await page.type(" \\fora");
      await page.waitFor(completionShows("∀"), "∀ for \\forall");
      await Bun.sleep(150); // CodeMirror ignores Enter for 75 ms after opening
      await page.press("Enter");
      await page.waitFor(lineWith("→ ∀→ b"), "∀ inserted");
    },
  },
  {
    // `\` works anywhere, not only in formulas: after `by`, and in .mm0.
    name: "notation-backslash-anywhere",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("ax_k", 0);
      await page.type("\\lam");
      await page.waitFor(completionShows("λ"), "λ for \\lambda after by");
      await Bun.sleep(150); // CodeMirror ignores Enter for 75 ms after opening
      await page.press("Enter");
      await page.waitFor(
        lineWith("by λax_k"),
        "λ inserted outside a formula",
      );
      await page.click({ selector: "#files [data-path='logic.mm0']" });
      await page.waitFor(currentIs("logic.mm0"), "logic.mm0 shown");
      await page.caret("ax_k", 0);
      // A bare backslash already lists the symbols.
      await page.type("\\");
      await page.waitFor(completionShows("∀"), "symbols for a bare \\");
      await page.type("fora");
      await page.waitFor(completionShows("∀"), "∀ for \\forall in .mm0");
      await Bun.sleep(150);
      await page.press("Enter");
      await page.waitFor(lineWith("axiom ∀ax_k"), "∀ inserted in .mm0");
    },
  },
  {
    // CodeMirror draws about a hundred rows at a time; the list keeps its
    // width as scrolling brings others into view.
    name: "completion-width",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("ax_k", 0);
      await page.type("\\");
      await page.waitFor(completionShows("∀"), "the symbol list");
      await Bun.sleep(150); // CodeMirror ignores its keys for 75 ms after opening
      const width = () =>
        page.eval<number>(
          "document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect().width",
        );
      const first = await width();
      const widths = [first];
      for (let i = 0; i < 20; i++) {
        await page.press("PageDown");
        widths.push(await width());
      }
      const index = await page.eval<number>(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].findIndex(li => li.getAttribute('aria-selected') === 'true') + Number(document.querySelector('.cm-tooltip-autocomplete li')?.id.match(/-(\\d+)$/)?.[1] ?? 0)",
      );
      expect(
        index > 120,
        `expected to scroll past the first window, at ${index}`,
      );
      expect(
        widths.every((w) => Math.abs(w - first) < 0.5),
        `the list's width changed while scrolling: ${widths.join(", ")}`,
      );
    },
  },
  {
    name: "symbol-palette",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("ax_k", 0);
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("\\lambda");
      await page.waitFor(
        "document.querySelector('#palette li.on .label')?.textContent === 'λ'",
        "λ at the top",
      );
      await page.press("Enter");
      await page.waitFor(lineWith("by λax_k"), "λ inserted at the caret");
    },
  },
  {
    name: "occurrences",
    async run(context) {
      await open(context, "base.mm0");
      const { page } = context;
      await page.caret("Q: wff", 0);
      await page.waitFor(
        "document.querySelectorAll('.cm-vienna-occurrence').length >= 3",
        "Q's uses highlighted",
      );
      // The declaration looks like any other use: no underline to read as
      // a diagnostic.
      expect(
        await page.eval(
          "[...document.querySelectorAll('.cm-vienna-occurrence')].every(m => getComputedStyle(m).boxShadow === 'none' && getComputedStyle(m).textDecorationLine === 'none')",
        ),
        "no occurrence should be underlined",
      );
    },
  },
  {
    name: "references",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.caret("lq", 1);
      await page.press("F12", "shift");
      await page.waitFor(
        "document.querySelectorAll('#palette li[data-index]').length === 2",
        "two references in the palette",
      );
      const notes = await page.eval<string[]>(
        "[...document.querySelectorAll('#palette li small')].map(s => s.textContent)",
      );
      expect(
        notes.includes("lemmas.auf:1") && notes.includes("main.auf:5"),
        `got ${notes}`,
      );
      await page.type("lemmas");
      await page.press("Enter");
      await page.waitFor(
        currentIs("lemmas.auf"),
        "the jump to the declaration",
      );
    },
  },
  {
    name: "rename",
    async run(context) {
      await open(context);
      const { page } = context;
      await page.caret("lq", 1);
      await page.press("F2");
      await page.waitFor(
        "document.querySelector('.cm-lsp-rename-panel input')",
        "the rename box",
      );
      await page.eval(
        "document.querySelector('.cm-lsp-rename-panel input').value = 'lemma_q'",
      );
      await page.press("Enter");
      await page.waitFor(lineWith("by lemma_q []"), "the use renamed");
      await page.waitFor(
        "document.querySelector('#files [data-path=\"lemmas.auf\"] .edited')",
        "lemmas.auf edited too",
      );
      await page.click({ selector: "#files [data-path='lemmas.auf']" });
      await page.waitFor(
        lineWith("lemma lemma_q"),
        "the declaration renamed",
      );
      await page.waitFor(SETTLED, "the checker");
      const text = await status(page);
      expect(!/error/.test(text), `the rename should check: ${text}`);
    },
  },
  {
    name: "go-to-proof",
    async run(context) {
      await open(context, "main.mm0");
      const { page } = context;
      await page.caret("main_q", 1);
      await page.press("F12", "ctrl");
      await page.waitFor(currentIs("main.auf"), "the jump to main_q's proof");
    },
  },
  {
    name: "outline",
    async run(context) {
      await open(context, "base.mm0");
      const { page } = context;
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("@use");
      await page.waitFor(
        "document.querySelector('#palette li.on .label')?.textContent === 'use'",
        "the axiom use",
      );
      await page.press("Enter");
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('axiom use')",
        "the caret on axiom use",
      );
    },
  },
  {
    name: "unpack",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("mp", 1);
      await page.press(".", "ctrl");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].some(b => b.textContent.startsWith('Unpack'))",
        "the unpack suggestion",
      );
      // Typing filters the suggestions; Enter takes the first left.
      await page.type("unpa");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].every(b => b.textContent.startsWith('Unpack'))",
        "the list filtered to unpacking",
      );
      await page.press("Enter");
      await page.waitFor(
        lineWith("l1_2:"),
        "the inline applications unpacked",
      );
      await page.waitFor(SETTLED, "the checker");
      expect(
        !/error/.test(await status(page)),
        "the unpacked proof should check",
      );
    },
  },
  {
    name: "fill-holes",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      await page.caret("_wff", 1);
      // The other key for suggestions, for desktops that take Ctrl-.
      await page.press("Enter", "alt");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].some(b => b.textContent === 'Fill in the holes')",
        "the fill suggestion",
      );
      await page.press("Enter");
      await page.waitFor(`!${lineWith("_wff")}`, "the hole filled");
    },
  },
  {
    name: "goal-filter",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      // Turn k2's step into an open goal.
      await page.caret("ax_k", 4);
      for (let i = 0; i < 4; i++) await page.press("Backspace");
      await page.type("?");
      await page.waitFor(SETTLED, "the checker");
      await page.press("Enter", "alt");
      await page.waitFor(
        "document.activeElement?.classList.contains('vienna-menu') && document.querySelectorAll('.vienna-menu button').length > 1",
        "the suggestions",
      );
      const titles = await page.eval<string[]>(
        "[...document.querySelectorAll('.vienna-menu button')].map(b => b.textContent)",
      );
      const pick = titles.find((t) => /\bax_k\b/.test(t));
      expect(pick, `expected an ax_k suggestion among ${titles.join(", ")}`);
      // Highlighting a suggestion previews it in place: mp leaves two new
      // goals above the step it rewrites, as lines not yet in the file.
      const preview =
        "[...document.querySelectorAll('.cm-vienna-preview-changed')].map(l => l.textContent)";
      await page.type("mp");
      await page.waitFor(
        `${preview}.length === 3 && ${preview}[2].endsWith('by mp [l1_1, l1_2]')`,
        "a preview of mp's new goals",
      );
      // The menu moves below the preview on the next frame.
      await page.waitFor(
        "document.querySelector('.vienna-menu').getBoundingClientRect().top >= document.querySelector('.cm-vienna-preview').getBoundingClientRect().bottom",
        "the menu below the preview",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/goal-filter-preview.png`,
      );
      await page.press("Backspace");
      await page.press("Backspace");
      await page.type("ax_k");
      // The typed letters, in bold, in the suggestion now first.
      await page.waitFor(
        `[...document.querySelectorAll('.vienna-menu button.active b')].map(b => b.textContent).join('') === 'ax_k' && document.querySelector('.vienna-menu button.active').textContent === ${JSON.stringify(pick)}`,
        "the ax_k suggestion first, its match in bold",
      );
      // Nothing typed to filter reaches the editor.
      expect(
        !(await page.eval<boolean>(lineWith("?ax_k"))),
        "typing to filter should not edit the file",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/goal-filter-menu.png`,
      );
      await page.waitFor(
        `${preview}.length === 1 && ${preview}[0].endsWith('by ax_k')`,
        "the preview following the highlight",
      );
      await page.press("Enter");
      await page.waitFor(`!${lineWith("by ?")}`, "the goal filled");
      expect(
        !(await page.eval<boolean>(
          "!!document.querySelector('.cm-vienna-preview')",
        )),
        "the preview should go once applied",
      );
      await page.waitFor(SETTLED, "the checker");
      expect(!/error/.test(await status(page)), "the proof should check");
    },
  },
  {
    // A search the server can't finish quickly says so at the end of its
    // line, until the answer comes.
    name: "searching",
    async run(context) {
      await open(context, "logic.auf", NOTATION_REPO);
      const { page } = context;
      // k4's step becomes `l1: $ b $ by auto?`: nothing proves b, so the
      // search runs until its budget is spent.
      await page.caret("_wff", 4);
      for (let i = 0; i < 4; i++) await page.press("Backspace");
      await page.type("b");
      await page.eval(
        "(() => { const l = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.includes('$ b $')); const r = document.createRange(); r.selectNodeContents(l); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); })()",
      );
      for (let i = 0; i < 4; i++) await page.press("Backspace");
      await page.type("auto?");
      await page.waitFor(
        "document.querySelector('.cm-vienna-searching')",
        "the searching note",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/searching-note.png`,
      );
      await page.waitFor(
        "!document.querySelector('.cm-vienna-searching')",
        "the search to end",
      );
    },
  },
  {
    // A named unknown takes a cursor at each occurrence in its own proof,
    // and typing fills them all: by Ctrl-D, or from the suggestions.
    name: "unknown-cursors",
    async run(context) {
      await open(context, "eq.auf", "fixture/unknowns");
      const { page } = context;
      // Ctrl-D on the first proof's ?b.
      await page.caret("?b", 1);
      await page.press("d", "ctrl");
      await page.type("s 0");
      await page.waitFor(
        `${lineWith("l1: $ s 0 = s 0 $ by ?")} && ${lineWith("l2: $ s 0 = s 0 $ by ?")}`,
        "both of the first proof's ?b filled",
      );
      expect(
        await page.eval<boolean>(
          `${lineWith("l1: $ 0 = ?b $ by ?")} && ${lineWith("l2: $ ?b = 0 $ by ?")}`,
        ),
        "the second proof's ?b is another unknown, and stays",
      );
      // The suggestions offer the same for the second proof's ?b.
      await page.caret("?b", 1);
      await page.press("Enter", "alt");
      await page.waitFor(
        "document.querySelector('.vienna-menu button')",
        "the suggestions",
      );
      await page.type("fill");
      await page.waitFor(
        "document.querySelector('.vienna-menu button.active')?.textContent === 'Fill in ?b everywhere'",
        "the fill suggestion",
      );
      await page.press("Enter");
      await page.type("0");
      await page.waitFor(
        `${lineWith("l1: $ 0 = 0 $ by ?")} && ${lineWith("l2: $ 0 = 0 $ by ?")}`,
        "both of the second proof's ?b filled",
      );
      // An unknown with one occurrence is offered too, without "everywhere".
      await page.caret("?b", 1);
      await page.press("Enter", "alt");
      await page.waitFor(
        "document.querySelector('.vienna-menu button')",
        "the suggestions",
      );
      await page.type("fill");
      await page.waitFor(
        "document.querySelector('.vienna-menu button.active')?.textContent === 'Fill in ?b'",
        "the fill suggestion for a single ?b",
      );
      await page.press("Enter");
      await page.type("s 0");
      // The first proof has the same line now; this one makes two.
      await page.waitFor(
        "[...document.querySelectorAll('.cm-line')].filter(l => l.textContent === 'l1: $ s 0 = s 0 $ by ?').length === 2 && ![...document.querySelectorAll('.cm-line')].some(l => l.textContent.includes('?b'))",
        "the third proof's ?b filled",
      );
    },
  },
  {
    // Alt-Shift-Enter closes every open goal in the proof that one rule
    // closes, as `exact?` finds it there, without the editor ever showing
    // `exact?`; the goal out of reach stays, and so does the line with a
    // named unknown. One undo takes it all back.
    name: "close-in-reach",
    async run(context) {
      await open(context, "eq.auf", "fixture/reach");
      const { page } = context;
      await page.waitFor(
        "/5 open goals/.test(document.querySelector('#status')?.textContent ?? '')",
        "the proof checked",
      );
      await page.eval(() => {
        const w = window as unknown as { sawProbe: boolean };
        w.sawProbe = false;
        new MutationObserver(() => {
          const text = document.querySelector(".cm-content")?.textContent;
          if (text?.includes("exact?")) w.sawProbe = true;
        }).observe(document.querySelector(".cm-content") as Node, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      });
      await page.caret("l2");
      await page.press("Enter", "alt", "shift");
      const note =
        "(document.querySelector('#status .status-note')?.textContent ?? '')";
      await page.waitFor(
        `${note} === 'Closed 3 of 5 open goals.'`,
        "the report",
      );
      const lines = await page.eval<string[]>(
        "[...document.querySelectorAll('.cm-line')].map(l => l.textContent)",
      );
      expect(
        JSON.stringify(lines.slice(2, 7)) ===
          JSON.stringify([
            "l1: $ s 0 = 0 $ by ?",
            "l2: $ 0 = 0 $ by refl",
            "l3: $ ?b = ?b $ by ?",
            "l4: $ 0 = s (s 0) $ by trans [#1, #2]",
            "l5: $ 0 = s (s 0) $ by trans [#1, #2]",
          ]),
        `the goals in reach closed, the others left: ${JSON.stringify(lines)}`,
      );
      expect(
        !(await page.eval<boolean>("window.sawProbe")),
        "the editor never showed exact?",
      );
      await page.waitFor(
        "/2 open goals/.test(document.querySelector('#status')?.textContent ?? '')",
        "the server checking the closed proof",
      );
      await page.press("z", "ctrl");
      await page.waitFor(
        `${lineWith("l2: $ 0 = 0 $ by ?")} && ${lineWith("l4: $ 0 = s (s 0) $ by trans [?, #2]")} && ${lineWith("l5: $ 0 = s (s 0) $ by ?")}`,
        "one undo reopening all three",
      );
    },
  },
  {
    // A plugin declares a file type of its own (`.note`). Vienna lists the
    // repository's files of it before asking about the plugin, opens them
    // as plain text, with the plugin's diagnostics and no outline, and
    // keeps edits to them across a reload, as to any file.
    name: "plugin-file-types",
    async run(context) {
      const { page } = context;
      const note = '#files [data-path="notes/plan.note"]';
      await open(context, "eq.auf", "fixture/types");
      await page.waitFor(
        "document.querySelector('dialog.plugins')?.open === true",
        "Vienna to ask about the plugin",
      );
      await page.waitFor(
        `!!document.querySelector('${note}')`,
        "the .note file listed before the plugin is allowed",
      );
      await page.click({ selector: "dialog.plugins button.primary" });
      await page.click({ selector: note });
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent.includes('TODO: the rest.'))",
        "the plugin's diagnostic on the TODO line",
      );
      expect(
        await page.eval<boolean>("document.querySelector('#outline').hidden"),
        "no outline for a file Aufbau doesn't read",
      );
      await page.caret("First");
      await page.type("At ");
      await page.waitFor(
        "document.querySelector('#files .edited')",
        "the edited dot",
      );
      await Bun.sleep(700); // the save runs half a second after typing stops
      await page.reload();
      await page.waitFor(
        "[...document.querySelectorAll('.cm-line')].some(l => l.textContent === 'At First, prove eq.')",
        "the .note file, opened again, its edit kept",
      );
    },
  },
  {
    // A plugin pins a file by its hash (a WebAssembly module here); Vienna
    // says so when it asks, fetches and checks the file, and hands it to
    // the plugin's worker, which may compile it.
    name: "plugin-resources",
    async run(context) {
      const { page } = context;
      await open(context, "eq.auf", "fixture/wasm");
      await page.waitFor(
        "document.querySelector('dialog.plugins')?.open === true",
        "Vienna to ask about the plugin",
      );
      const said = await page.eval<string>(
        "document.querySelector('dialog.plugins').textContent",
      );
      expect(
        said.includes("Has Vienna download add.wasm from") &&
          said.includes("checked against a fixed hash"),
        `the dialog should name the pinned download: ${said}`,
      );
      await page.click({ selector: "dialog.plugins button.primary" });
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('2 + 3 = 5, by WebAssembly')",
        "the plugin's WebAssembly to add up",
      );
    },
  },
  {
    // The Typst plugin with Tinymist, Typst's language server, on (an
    // experimental setting): Typst's own completions, beside the plugin's
    // for citations; the compiler's diagnostics stand (Tinymist's left
    // out: the build pinned has no fonts).
    name: "typst-tinymist",
    async run(context) {
      const { page } = context;
      await open(context, "eq.auf", "fixture/tinymist");
      await allowPlugins(page, ["tinymist_bg.wasm"]);
      const main = '#files [data-path="paper/main.typ"]';
      await page.waitFor(`!!document.querySelector('${main}')`, "main.typ");
      await page.click({ selector: main });
      await page.waitFor(currentIs("paper/main.typ"), "main.typ open");
      // Its resources (48 MB, Tinymist's among them) fetched, the plugin
      // runs: the file is highlighted.
      await page.waitFor(
        "!!document.querySelector('.cm-sem-heading')",
        "the plugin running",
        90_000,
      );
      // Tinymist's features, in the editor: offered once it runs.
      await page.waitFor(
        "!document.querySelector('#outline').hidden && document.querySelector('#outline-list').textContent.includes('On equality')",
        "the outline, Tinymist's",
        90_000,
      );
      await page.caret("So zero");
      await page.press("Enter");
      await page.press("ArrowUp");
      await page.type("#let twice(x)=x+x");
      await page.press("Escape");
      await page.press("Enter");
      await page.type("#twice(");
      await page.waitFor(
        "document.querySelector('.cm-lsp-signature-tooltip')?.textContent.includes('x')",
        "signature help",
      );
      await page.type("2)");
      await page.press("Escape");
      // `page`, in `#set page(…)`: Typst's documentation of it.
      await page.hover({ text: "page" });
      await page.waitFor(
        "document.querySelector('.cm-tooltip-hover')?.textContent.includes('page')",
        "a hover",
      );
      // Into `twice`, in `#twice(2)`.
      for (let i = 0; i < 5; i++) await page.press("ArrowLeft");
      await page.press("F12");
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('#let twice')",
        "go to definition",
      );
      await page.press("f", "shift", "alt");
      await page.waitFor(lineWith("#let twice(x) = x + x"), "formatting");
      // From the definition, where the jump left the caret.
      await page.press("F2");
      await page.waitFor(
        "document.querySelector('.cm-lsp-rename-panel input')",
        "the rename box",
      );
      await page.eval(
        "document.querySelector('.cm-lsp-rename-panel input').value = 'double'",
      );
      await page.press("Enter");
      await page.waitFor(
        `${lineWith("#let double(x) = x + x")} && ${lineWith("#double(2)")}`,
        "the rename",
      );
      // On a line of its own.
      await page.caret("Reflexivity");
      await page.press("Enter");
      await page.press("ArrowUp");
      await page.type("#calc.");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes('abs') && li.textContent.includes('Typst'))",
        "Typst's own completions, calc.abs among them",
        90_000,
      );
      await page.press("Escape");
      await page.type(' #thm("ch');
      await page.waitFor(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes('chain'))",
        "the plugin's own completion of a theorem's name",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/typst-tinymist.png`,
      );
      expect(
        !(await status(page)).includes("warning"),
        `the compiler's diagnostics, not Tinymist's: ${await status(page)}`,
      );
    },
  },
  {
    // The Typst plugin: .typ files listed and edited as plain text; each
    // document (a file nothing includes) compiled as it changes, its
    // errors shown on the files, and drawn in the Preview, beside the
    // editor; while it doesn't compile, the last drawing stays, dimmed.
    name: "typst",
    async run(context) {
      const { page } = context;
      await open(context, "eq.auf", "fixture/typst");
      await allowPlugins(page, [
        "typst_ts_web_compiler_bg.wasm",
        "packages.typst.org",
      ]);
      const intro = '#files [data-path="paper/intro.typ"]';
      await page.waitFor(`!!document.querySelector('${intro}')`, "intro.typ");
      await page.click({ selector: intro });
      await page.waitFor(currentIs("paper/intro.typ"), "intro.typ open");
      // Its resources (12 MB) fetched and checked, the plugin starts, and
      // the palette offers its view.
      for (const start = Date.now(); ; ) {
        await page.press("k", "ctrl");
        await page.waitFor(
          "!document.querySelector('#palette').hidden",
          "the palette",
        );
        await page.type("Show Preview");
        if (
          !(await page.eval<boolean>(
            "document.querySelector('#palette').textContent.includes('Nothing matches')",
          ))
        )
          break;
        if (Date.now() - start > 60_000)
          throw new Error("Timed out waiting for the Preview to be offered");
        await page.press("Escape");
        await Bun.sleep(500);
      }
      await page.press("Enter");
      await page.waitFor(
        "!document.querySelector('#plugin-view').hidden",
        "the view",
      );
      await page.click({ selector: "#plugin-view [data-action=split-view]" });
      await page.waitFor(
        "getComputedStyle(document.querySelector('.main')).display !== 'none'",
        "the editor and the preview side by side",
      );
      const preview = async () =>
        (
          await page.inFrames<{
            pages: number;
            stale: boolean;
            title: string;
            text: string;
            images: number;
          } | null>(() => {
            const pages = document.querySelector<HTMLElement>(".pages");
            const svg = pages?.querySelector("svg.typst-doc");
            return pages && svg
              ? {
                  pages: svg.querySelectorAll("g.typst-page").length,
                  stale: pages.classList.contains("stale"),
                  title: pages.title,
                  text: svg.textContent ?? "",
                  images: svg.querySelectorAll("image").length,
                }
              : null;
          })
        ).find((p) => p !== null) ?? null;
      const waitForPreview = async (
        check: (
          p: NonNullable<Awaited<ReturnType<typeof preview>>>,
        ) => boolean,
        what: string,
      ) => {
        let last = null;
        for (const start = Date.now(); Date.now() - start < 60_000; ) {
          last = await preview();
          if (last && check(last)) return;
          await Bun.sleep(150);
        }
        throw new Error(
          `Timed out waiting for ${what}: ${JSON.stringify(last)}`,
        );
      };
      // The document reaching intro.typ: main.typ, which includes it; with
      // its image, and the text it reads (by a name it computes), both
      // files Vienna gives the plugin as they are.
      await waitForPreview(
        (p) =>
          p.pages === 1 &&
          !p.stale &&
          p.title === "paper/main.typ" &&
          p.text.includes("equality") &&
          p.text.includes("everything") &&
          p.images === 1 &&
          p.text.includes("measured by hand"),
        "main.typ drawn, intro.typ's sentence, the figure and the data in it",
      );
      // A sentence set in the repository's own font (fonts/, not one the
      // plugin pins), and again in the default: of different widths, the
      // font having loaded (else it falls back, to the same width).
      const widths = (
        await page.inFrames<number[] | null>(() => {
          const runs = [...document.querySelectorAll(".typst-text")].filter(
            (t) => t.textContent?.includes("a font of its own"),
          );
          return runs.length === 2
            ? runs.map((t) => t.getBoundingClientRect().width)
            : null;
        })
      ).find((w) => w !== null);
      expect(
        !!widths && Math.abs((widths[0] ?? 0) - (widths[1] ?? 0)) > 2,
        `the repository's font, loaded: widths ${JSON.stringify(widths)}`,
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/typst.png`,
      );
      await page.caret("everything");
      await page.type("#nope ");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent === 'nope')",
        "Typst's error on #nope",
      );
      await waitForPreview((p) => p.stale, "the drawing dimmed");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('1 error')",
        "the error counted",
      );
      for (let i = 0; i < 6; i++) await page.press("Backspace");
      await page.waitFor(
        "!document.querySelector('.cm-lintRange')",
        "the error gone",
      );
      await waitForPreview(
        (p) => !p.stale && p.text.includes("everything"),
        "the drawing back",
      );

      // Highlighted by the plugin's semantic tokens (Typst's own parser):
      // the heading, #include; and a heading typed, once it answers.
      const main = '#files [data-path="paper/main.typ"]';
      await page.click({ selector: main });
      await page.waitFor(currentIs("paper/main.typ"), "main.typ open");
      const marked = (kind: string, text: string) =>
        `[...document.querySelectorAll('.cm-sem-${kind}')].map(e => e.textContent).join('').includes(${JSON.stringify(text)})`;
      await page.waitFor(marked("heading", "On equality"), "the heading");
      await page.waitFor(marked("keyword", "include"), "#include");
      await page.caret("Reflexivity");
      await page.type("= Symmetry");
      await page.press("Enter");
      await page.waitFor(marked("heading", "Symmetry"), "a heading typed");
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/typst-highlighting.png`,
      );

      // A theorem's name, completed in a citation: offered by the plugin
      // (its name in the note), and written in on Enter.
      await page.caret("Reflexivity");
      await page.type('#thm("ch');
      await page.waitFor(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes('chain') && li.textContent.includes('Typst'))",
        "chain offered, by Typst",
      );
      // The list takes Enter only once it has been up a moment
      // (CodeMirror's interactionDelay, against a key meant for the text).
      await Bun.sleep(150);
      await page.press("Enter");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-line')].some(l => l.textContent.startsWith('#thm(\"chain'))",
        "chain written in",
      );
      await page.type('") ');

      // "Export PDF", from the palette: the document compiled to PDF and
      // handed to Vienna to download (caught here, not saved).
      await page.eval(`(() => {
        window.__saved = null;
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (!this.download) return click.call(this);
          const name = this.download;
          fetch(this.href).then((r) => r.arrayBuffer()).then((b) => {
            const head = new TextDecoder().decode(new Uint8Array(b).slice(0, 5));
            window.__saved = { name, head, size: b.byteLength };
          });
        };
      })()`);
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Export PDF");
      await page.press("Enter");
      await page.waitFor(
        "window.__saved?.name === 'main.pdf' && window.__saved.head === '%PDF-' && window.__saved.size > 1000",
        "main.pdf, downloaded",
      );

      // A file over 25 MB: refused (by the listing's size, not fetched),
      // and the error says so, where the document names it.
      await page.caret("Reflexivity");
      await page.type('#image("huge.png")');
      await page.press("Enter");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent.includes('huge.png'))",
        "an error on huge.png",
      );
      await page.hover({ text: "huge.png" });
      await page.waitFor(
        "(document.querySelector('.cm-tooltip-lint')?.textContent ?? '').includes('paper/huge.png is 26.0 MB: Vienna gives plugins files of up to 25 MB.')",
        "the error saying it's too large",
      );

      // A theorem of the project, cited (@vienna/project): stated, its
      // premises over its conclusion, marked proved once Aufbau has
      // checked it, and a link that shows it in the editor.
      const drawn = async () =>
        (
          await page.inFrames<string | null>(
            () => document.querySelector(".pages svg")?.innerHTML ?? null,
          )
        ).find((h) => h !== null) ?? "";
      for (const start = Date.now(); ; ) {
        const html = await drawn();
        if (html.includes("vienna:eq.mm0%23chain") && html.includes("2f7a4a"))
          break;
        if (Date.now() - start > 60_000)
          throw new Error("Timed out waiting for chain, cited and proved");
        await Bun.sleep(150);
      }
      expect(
        (await preview())?.text.includes("Theorem") ?? false,
        "the cited theorem stated",
      );
      // Twelve premises, in each layout (rule, list, inline): stated,
      // proved, and nothing of them off the page.
      for (const start = Date.now(); ; ) {
        const html = await drawn();
        if (
          html.includes("vienna:eq.mm0%23many") &&
          (await preview())?.text.includes("Given:")
        )
          break;
        if (Date.now() - start > 60_000)
          throw new Error("Timed out waiting for many, in its layouts");
        await Bun.sleep(150);
      }
      const off = (
        await page.inFrames<string[] | null>(() => {
          const papers = [...document.querySelectorAll(".page-paper")].map(
            (p) => p.getBoundingClientRect(),
          );
          if (!papers.length) return null;
          const inside = (r: DOMRect) =>
            papers.some(
              (p) =>
                r.left >= p.left - 1 &&
                r.right <= p.right + 1 &&
                r.top >= p.top - 1 &&
                r.bottom <= p.bottom + 1,
            );
          const texts = [...document.querySelectorAll(".typst-text")];
          if (!texts.length) return null;
          return texts
            .filter((t) => !inside(t.getBoundingClientRect()))
            .map((t) => t.textContent ?? "");
        })
      ).find((o) => o !== null);
      expect(
        off !== undefined && off.length === 0,
        `nothing off the page: ${JSON.stringify(off)}`,
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/typst-citing.png`,
      );
      // The hover over huge.png's error is still up, over the preview:
      // away from it first.
      await page.hover({ selector: "#files" });
      await page.waitFor(
        "!document.querySelector('.cm-tooltip-lint')",
        "the error's tooltip gone",
      );
      for (let tries = 0; ; tries++) {
        await page.clickInFrame(".plugin-panel-frame", "a");
        await Bun.sleep(300);
        if (await page.eval<boolean>(currentIs("eq.mm0"))) break;
        if (tries === 10) throw new Error("The link didn't show chain");
      }
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('theorem chain')",
        "chain's statement in the editor",
      );

      // A name that's no theorem's: said so, at the name.
      await page.click({ selector: main });
      await page.waitFor(currentIs("paper/main.typ"), "main.typ again");
      await page.caret("Reflexivity");
      await page.type('#thm("nope") ');
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent === 'nope')",
        "an error on nope",
      );
      await page.hover({ text: "nope" });
      await page.waitFor(
        "(document.querySelector('.cm-tooltip-lint')?.textContent ?? '').includes(\"There's no theorem nope in the project.\")",
        "the error saying there's no such theorem",
      );
    },
  },
  {
    // A repository's vienna.toml names the LaTeX plugin, its engine and TeX
    // bundle pinned on a CDN (served from the fixture here). A paper in a
    // folder of its own, inputting a section, with a figure, a TikZ
    // picture and a bibliography, is compiled and drawn in the Preview,
    // beside the editor, from the section's file; TeX's errors are shown
    // on the file they're in, and while it doesn't compile the last
    // drawing stays, dimmed. "Export PDF" downloads it.
    name: "latex",
    async run(context) {
      const { page } = context;
      await open(context, "eq.auf", "fixture/latex");
      await allowPlugins(page, [
        "tectonic_wasm.wasm",
        "22 files from",
        "(29.4 MB)",
        "texlive2026.texlyre.org",
        "May keep files in this browser between visits, shared by every repository using it.",
      ]);
      const intro = '#files [data-path="paper/sections/intro.tex"]';
      await page.waitFor(`!!document.querySelector('${intro}')`, "intro.tex");
      await page.click({ selector: intro });
      await page.waitFor(
        currentIs("paper/sections/intro.tex"),
        "intro.tex open",
      );
      for (const start = Date.now(); ; ) {
        await page.press("k", "ctrl");
        await page.waitFor(
          "!document.querySelector('#palette').hidden",
          "the palette",
        );
        await page.type("Show Preview");
        if (
          !(await page.eval<boolean>(
            "document.querySelector('#palette').textContent.includes('Nothing matches')",
          ))
        )
          break;
        if (Date.now() - start > 90_000)
          throw new Error("Timed out waiting for the Preview to be offered");
        await page.press("Escape");
        await Bun.sleep(500);
      }
      await page.press("Enter");
      await page.waitFor(
        "!document.querySelector('#plugin-view').hidden",
        "the view",
      );
      await page.click({ selector: "#plugin-view [data-action=split-view]" });
      await page.waitFor(
        "getComputedStyle(document.querySelector('.main')).display !== 'none'",
        "the editor and the preview side by side",
      );
      // Pages drawn, and how much ink is on them (the canvas is all there
      // is to read): a page with text, a figure and a bibliography.
      const preview = async () =>
        (
          await page.inFrames<{
            pages: number;
            stale: boolean;
            title: string;
            ink: number;
            note?: string;
          } | null>(() => {
            const pages = document.querySelector<HTMLElement>(".pages");
            const canvases = [...(pages?.querySelectorAll("canvas") ?? [])];
            const first = canvases[0];
            if (!pages) return null;
            if (!first)
              return {
                pages: 0,
                stale: false,
                title: pages.title,
                ink: 0,
                note: pages.textContent ?? "",
              };
            const data =
              first
                .getContext("2d")
                ?.getImageData(0, 0, first.width, first.height).data ?? [];
            let ink = 0;
            for (let i = 0; i < data.length; i += 4)
              if ((data[i] ?? 255) < 128) ink++;
            return {
              pages: canvases.length,
              stale: pages.classList.contains("stale"),
              title: pages.title,
              ink,
            };
          })
        ).find((p) => p !== null) ?? null;
      const waitForPreview = async (
        check: (
          p: NonNullable<Awaited<ReturnType<typeof preview>>>,
        ) => boolean,
        what: string,
      ) => {
        let last = null;
        for (const start = Date.now(); Date.now() - start < 90_000; ) {
          last = await preview();
          if (last && check(last)) return;
          await Bun.sleep(200);
        }
        throw new Error(
          `Timed out waiting for ${what}: ${JSON.stringify(last)}`,
        );
      };
      await waitForPreview(
        (p) =>
          p.pages === 1 &&
          !p.stale &&
          p.title === "paper/main.tex" &&
          p.ink > 800,
        "main.tex drawn, from intro.tex's caret",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/latex.png`,
      );
      // An error in the section: on its line, in intro.tex; the drawing dims.
      await page.caret("everything");
      await page.type("\\nope ");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent.includes('nope'))",
        "TeX's error on the line",
      );
      await page.hover({ text: "nope" });
      await page.waitFor(
        "(document.querySelector('.cm-tooltip-lint')?.textContent ?? '').includes('Undefined control sequence')",
        "TeX's message",
      );
      await waitForPreview((p) => p.stale, "the drawing dimmed");
      for (let i = 0; i < 6; i++) await page.press("Backspace");
      await page.waitFor(
        "!document.querySelector('.cm-lintRange')",
        "the error gone",
      );
      await waitForPreview((p) => !p.stale, "the drawing back");

      // SyncTeX: the caret's line marked on its page, below the one
      // before it; a place double-clicked shows its source, in its file.
      const markAt = async () =>
        (
          await page.inFrames<{ page: string; x: number; y: number } | null>(
            () => {
              const m = document.querySelector<HTMLElement>(".pages .mark");
              const holder = m?.closest<HTMLElement>(".page");
              if (!m || !holder) return null;
              const a = m.getBoundingClientRect();
              const h = holder.getBoundingClientRect();
              return {
                page: holder.dataset.page ?? "",
                x: a.left - h.left + a.width / 2,
                y: a.top - h.top + a.height / 2,
              };
            },
          )
        ).find((m) => m !== null) ?? null;
      const markMoves = async (from: number | null, what: string) => {
        for (const start = Date.now(); Date.now() - start < 20_000; ) {
          const m = await markAt();
          if (m && m.page === "1" && (from === null || m.y > from + 5))
            return m;
          await Bun.sleep(100);
        }
        throw new Error(
          `Timed out waiting for ${what}: ${JSON.stringify(await markAt())}`,
        );
      };
      await page.caret("Introduction");
      const heading = await markMoves(null, "the heading marked");
      await page.caret("everything");
      const sentence = await markMoves(
        heading.y,
        "the sentence marked, below",
      );
      await page.click({ selector: '#files [data-path="paper/main.tex"]' });
      await page.waitFor(currentIs("paper/main.tex"), "main.tex open");
      await page.inFrames((at: { x: number; y: number }) => {
        const holder = document.querySelector<HTMLElement>(
          '.page[data-page="1"]',
        );
        if (!holder) return false;
        const h = holder.getBoundingClientRect();
        holder.dispatchEvent(
          new MouseEvent("dblclick", {
            bubbles: true,
            clientX: h.left + at.x,
            clientY: h.top + at.y,
          }),
        );
        return true;
      }, sentence);
      await page.waitFor(
        currentIs("paper/sections/intro.tex"),
        "the sentence's file",
      );
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.includes('Equality is transitive')",
        "the sentence's line",
      );

      // The plugin's language features: the section highlighted, the
      // outline, a label in another file completed in \ref, and gone to.
      const marked = (kind: string, text: string) =>
        `[...document.querySelectorAll('.cm-sem-${kind}')].map(e => e.textContent).join('').includes(${JSON.stringify(text)})`;
      await page.waitFor(marked("heading", "Introduction"), "the heading");
      await page.waitFor(marked("macro", "\\section"), "\\section");
      await page.waitFor(
        "!document.querySelector('#outline').hidden && document.querySelector('#outline-list').textContent.includes('Introduction')",
        "the outline",
      );
      await page.caret("everything");
      await page.type(" (\\ref{th");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes('thm:chain'))",
        "thm:chain offered",
      );
      await Bun.sleep(150);
      await page.press("Enter");
      await page.waitFor(
        lineWith("(\\ref{thm:chain"),
        "thm:chain written in",
      );
      await page.type("})");
      await page.caret("thm:chain", 2);
      await page.press("F12");
      await page.waitFor(currentIs("paper/main.tex"), "the label's file");
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.includes('\\\\label{thm:chain}')",
        "the label's line",
      );

      // "Export PDF", from the palette: caught here, not saved.
      await page.eval(`(() => {
        window.__saved = null;
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (!this.download) return click.call(this);
          const name = this.download;
          fetch(this.href).then((r) => r.arrayBuffer()).then((b) => {
            const head = new TextDecoder().decode(new Uint8Array(b).slice(0, 5));
            window.__saved = { name, head, size: b.byteLength };
          });
        };
      })()`);
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Export PDF");
      await page.press("Enter");
      await page.waitFor(
        "window.__saved?.name === 'main.pdf' && window.__saved.head === '%PDF-' && window.__saved.size > 1000",
        "main.pdf, downloaded",
      );

      // A file outside the document's folder, which it reads by `..`:
      // changed, the document is compiled again.
      await page.click({
        selector: '#files [data-path="shared/macros.tex"]',
      });
      await page.waitFor(currentIs("shared/macros.tex"), "macros.tex open");
      await page.caret("byhand");
      await page.type("x");
      await waitForPreview((p) => p.stale, "main.tex, \\byhand undefined");
      await page.press("Backspace");
      await waitForPreview((p) => !p.stale, "main.tex, \\byhand back");

      // A file naming its document in a comment, input by nothing: the
      // document's labels complete in it; a name that's no file, warned of.
      await page.click({ selector: '#files [data-path="paper/notes.tex"]' });
      await page.waitFor(currentIs("paper/notes.tex"), "notes.tex open");
      await page.caret("Notes on");
      await page.type("\\ref{th");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(li => li.textContent.includes('thm:chain'))",
        "the paper's label offered in notes.tex",
      );
      await page.press("Escape");
      for (let i = 0; i < 7; i++) await page.press("Backspace");
      await page.caret("main.tex");
      await page.type("x");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange')].some(e => e.textContent.includes('xmain.tex'))",
        "the root comment's name, warned of",
      );
      await page.hover({ text: "xmain.tex" });
      await page.waitFor(
        "(document.querySelector('.cm-tooltip-lint')?.textContent ?? '').includes(\"There's no xmain.tex in the project.\")",
        "the warning, saying there's no such file",
      );
      await page.press("Backspace");
      await page.waitFor(
        "!document.querySelector('.cm-lintRange')",
        "the warning gone",
      );

      // What it keeps in this browser, in the settings: measured, and
      // cleared. (Kept here by hand: this paper fetches nothing.)
      const descriptor = new URL(
        "/__vienna/forge/raw.githubusercontent.com/fixture/latex/main/plugin/plugin.json",
        context.base,
      ).href;
      await page.eval(`new Promise((resolve, reject) => {
        const open = indexedDB.open("vienna");
        open.onsuccess = () => {
          const tx = open.result.transaction("cache", "readwrite");
          tx.objectStore("cache").put(new Uint8Array(2500000), [${JSON.stringify(descriptor)}, "texlive2026/seeded.sty"]);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
      })`);
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings",
      );
      const kept = (text: string) =>
        `[...document.querySelectorAll('#settings .kept-state')].some(s => s.textContent === ${JSON.stringify(text)})`;
      // The 22 files pinned (29.4 MB), and the one kept by hand.
      await page.waitFor(kept("23 files, 31.9 MB"), "what LaTeX keeps");
      await page.click({ selector: "#settings .kept button" });
      await page.waitFor(kept("Nothing"), "what it kept, cleared");
      await page.press("Escape");
    },
  },
  {
    // A repository's vienna.toml names Vienna's citations plugin by URL.
    // Vienna asks before running it, says what it sees and reaches, and
    // remembers the answer; the plugin's diagnostic fades the line nothing
    // cites without counting as a problem, its suggestion removes the
    // line, and "Plugins…" stops and starts it. Its panel, sandboxed too
    // and in Vienna's colours and type, follows the caret, and goes to a
    // line clicked in it.
    name: "plugins",
    async run(context) {
      const { page } = context;
      const faded =
        "[...document.querySelectorAll('.cm-lintRange.cm-unnecessary')].some(e => e.textContent.includes('0 = 0'))";
      const asking =
        "document.querySelector('dialog.plugins')?.open === true";
      await open(context, "eq.auf", "fixture/plugins");
      await page.waitFor(asking, "Vienna to ask about the plugin");
      const said = await page.eval<string>(
        "document.querySelector('dialog.plugins').textContent",
      );
      for (const part of [
        "Citations 0.3.0",
        "/plugins/citations/",
        "May change your files directly",
        "Sees *.auf in this repository.",
        "No network access.",
      ])
        expect(
          said.includes(part),
          `the dialog should say "${part}": ${said}`,
        );
      expect(
        !(await page.eval<boolean>(faded)),
        "nothing faded before it's allowed",
      );
      await page.click({ selector: "dialog.plugins button.primary" });
      await page.waitFor(faded, "the uncited line faded");
      // It runs walled off: a frame with scripts but no origin of its own.
      const frames = await page.eval<string[]>(
        "[...document.querySelectorAll('iframe.plugin-frame')].map(f => f.getAttribute('sandbox'))",
      );
      expect(
        frames.length === 1 && frames[0] === "allow-scripts",
        `one sandboxed frame: ${JSON.stringify(frames)}`,
      );
      let text = await status(page);
      expect(/No problems/.test(text), `not counted as a problem: ${text}`);

      // Remembered: no question the second time.
      await open(context, "eq.auf", "fixture/plugins");
      await page.waitFor(faded, "faded again, after reopening");
      expect(!(await page.eval<boolean>(asking)), "not asked again");

      // Stopped, and started, from the palette.
      const plugins = async (button: "run" | "stop") => {
        await page.press("k", "ctrl");
        await page.waitFor(
          "!document.querySelector('#palette').hidden",
          "the palette",
        );
        await page.type("Plugins");
        await page.press("Enter");
        await page.waitFor(asking, "the plugins, to review");
        await page.click({
          selector:
            button === "run"
              ? "dialog.plugins button.primary"
              : "dialog.plugins .commit-actions button:not(.primary)",
        });
      };
      await plugins("stop");
      await page.waitFor(`!${faded}`, "the fade gone with the plugin");
      await plugins("run");
      await page.waitFor(faded, "faded once the plugin runs again");

      // Its command edits directly (it asked to), as one step for Undo.
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Remove uncited lines");
      await page.press("Enter");
      await page.waitFor(
        `!${lineWith("0 = 0 $ by refl")}`,
        "the uncited line removed by the command",
      );
      await page.caret("trans");
      await page.press("z", "ctrl");
      await page.waitFor(
        lineWith("0 = 0 $ by refl"),
        "Undo bringing the line back",
      );
      await page.waitFor(faded, "faded again");

      // Its panel, from the palette, under Vienna's header.
      await page.caret("#1");
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Show Citations");
      await page.press("Enter");
      await page.waitFor(
        "!document.querySelector('#plugin-panel').hidden",
        "the panel",
      );
      const header = await page.eval<string>(
        "document.querySelector('#plugin-panel header').textContent",
      );
      expect(
        header.includes("Citations"),
        `the panel's title in its header: ${header}`,
      );
      expect(
        (await page.eval<string>(
          "document.querySelector('iframe.plugin-panel-frame')?.getAttribute('sandbox')",
        )) === "allow-scripts",
        "the panel's frame is sandboxed",
      );
      const waitForPanel = async (heading: string, what: string) => {
        const start = Date.now();
        while ((await page.frameText("h1")) !== heading) {
          if (Date.now() - start > 20_000)
            throw new Error(
              `Timed out waiting for ${what} (the panel shows ${await page.frameText("main")})`,
            );
          await Bun.sleep(100);
        }
      };
      await waitForPanel("l3", "the panel to show the line at the caret");
      const list = await page.frameText("dl");
      expect(
        list === "Citesl2Cited byl4",
        `l3 cites l2 and is cited by l4: ${list}`,
      );
      // In Vienna's colours and type.
      const look = await page.inFrames<{
        background: string;
        mono: boolean;
      } | null>(() => {
        const h1 = document.querySelector("h1");
        if (!h1) return null;
        return {
          background: getComputedStyle(document.body).backgroundColor,
          mono: [...document.fonts].some(
            (f) => f.family.includes("JuliaMono") && f.status === "loaded",
          ),
        };
      });
      const paper = await page.eval<string>(
        "getComputedStyle(document.body).backgroundColor",
      );
      const panelLook = look.find((l) => l !== null);
      expect(
        panelLook?.background === paper && panelLook.mono,
        `the panel on Vienna's paper (${paper}), in its mono font: ${JSON.stringify(panelLook)}`,
      );
      // A line clicked in it is gone to, and the panel follows.
      await page.clickInFrame(".plugin-panel-frame", "dd button");
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('l2:')",
        "the caret on l2",
      );
      await waitForPanel("l2", "the panel to follow the caret");
      await page.click({
        selector: "#plugin-panel [data-action=close-panel]",
      });
      await page.waitFor(
        "document.querySelector('#plugin-panel').hidden && !document.querySelector('iframe.plugin-panel-frame')",
        "the panel closed",
      );

      // Its suggestion, marked as its own.
      await page.caret("refl");
      await page.press("Enter", "alt");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].some(b => b.textContent === 'Remove uncited line l1Citations')",
        "the plugin's suggestion, with its name",
      );
      const item = await page.eval<number>(
        "[...document.querySelectorAll('.vienna-menu button')].findIndex(b => b.textContent.startsWith('Remove uncited line l1'))",
      );
      await page.click({ selector: `#vienna-menu-item-${item}` });
      await page.waitFor(
        `!${lineWith("0 = 0 $ by refl")}`,
        "the line removed",
      );
      await page.waitFor(`!${faded}`, "nothing left to fade");
      text = await status(page);
      expect(/No problems/.test(text), `the proof still checks: ${text}`);
    },
  },
  {
    // The Fitch plugin, over forallx: Calgary: the proof at the caret as
    // Carnap's Fitch text, its subproofs worked out from the sequents,
    // following the caret, going to a step clicked, and marking a step
    // Aufbau says fails (from vienna/diagnostics).
    name: "fitch",
    async run(context) {
      const { page } = context;
      await open(context, "proofs.auf", "fixture/fitch");
      await allowPlugins(page, ["May change your files directly"]);
      const text = await status(page);
      expect(/No problems/.test(text), `the proofs check: ${text}`);

      await page.caret("or_intro_l");
      await showPanel(page, "Show Fitch");
      const proof = await waitForFitch(
        page,
        (f) => f.lines.length === 6 && f.current === 5,
        "orcomm as Fitch text, at its fifth step",
      );
      expect(proof.name === "orcomm", "the proof's name over it");
      expect(
        JSON.stringify(proof.lines) ===
          JSON.stringify([
            "ph ∨ ps :AS",
            "    ph :AS",
            "    ps ∨ ph :∨I 2",
            "    ps :AS",
            "    ps ∨ ph :∨I 4",
            "ps ∨ ph :∨E 1, 2-3, 4-5",
          ]),
        `orcomm's subproofs and justifications: ${JSON.stringify(proof.lines, null, 1)}`,
      );

      // A step's number, clicked, goes to it; the panel follows the caret.
      await page.clickInFrame(
        ".plugin-panel-frame",
        '.cm-fitch-step[data-step="2"]',
      );
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('l2: $ ph ∨ ps ; ph')",
        "the caret on orcomm's l2",
      );
      await waitForFitch(
        page,
        (f) => f.current === 2,
        "the second step shaded",
      );
      // Another proof: the panel shows it instead.
      await page.caret("ex_intro");
      await waitForFitch(
        page,
        (f) => f.lines.length === 7 && f.current === 6,
        "exelim, at its sixth step",
      );

      // A step that fails is marked, until it's put right.
      await page.caret("imp_elim");
      await waitForFitch(
        page,
        (f) => f.name === "mp" && !Object.keys(f.marks).length,
        "mp, nothing marked",
      );
      await page.type("x");
      await waitForFitch(
        page,
        (f) => f.marks[3] === "error" && Object.keys(f.marks).length === 1,
        "mp's third step marked as failing",
      );
      await page.press("Backspace");
      await waitForFitch(
        page,
        (f) => !Object.keys(f.marks).length,
        "the mark gone once the line is put back",
      );
    },
  },
  {
    // The Blueprint plugin's view, over the arithmetic demo: every
    // theorem, joined to what its proof cites, coloured by its status once
    // every file is checked.
    name: "blueprint",
    async run(context) {
      const { page } = context;
      await open(context, "addition.auf", "fixture/blueprint");
      await allowPlugins(page, []);
      await showView(page, "Show Blueprint");
      const exercises = [
        "modus_tollens",
        "not_or_converse",
        "ex_not_all",
        "one_plus_one",
        "one_mul",
        "two_mul",
        "le_suc_suc",
      ];
      await waitForBlueprint(
        page,
        (s) =>
          Object.keys(s).length === 59 &&
          Object.entries(s).every(([name, status]) =>
            exercises.includes(name)
              ? status === "open"
              : status === "proved",
          ),
        "59 theorems, the exercises open and the rest proved",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint.png`,
      );
      const edges = () =>
        page
          .inFrames<string[] | null>(() => {
            const paths = document.querySelectorAll("svg.canvas .edge");
            return paths.length
              ? [...paths].map((p) => p.getAttribute("d") ?? "")
              : null;
          })
          .then((all) => all.find((e) => e !== null) ?? []);
      // Orthogonal, to start: right angles, their corners rounded.
      expect(
        (await edges()).some((d) => d.includes(" Q")),
        "orthogonal edges, with rounded corners",
      );

      // The files, each joined to those it cites; a file's theorems alone.
      const frame = ".plugin-panel-frame";
      await page.clickInFrame(frame, ".switch button:nth-child(2)");
      await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 7 && "addition" in s,
        "the seven files",
      );
      await page.clickInFrame(frame, '.node[data-id="file:addition"]');
      await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 7 && "add_comm" in s,
        "addition's seven theorems",
      );
      await page.clickInFrame(frame, ".switch button:nth-child(1)");
      await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 59,
        "every theorem again",
      );

      // Bundled, from the bar: where every one of some theorems is cited
      // by every one of others, each side one node, joined by one edge.
      await page.clickInFrame(frame, "button.toggle.bundle");
      const bundles = async () =>
        (
          await page.inFrames<[number, number] | null>(() =>
            document.querySelector("svg.canvas")
              ? [
                  document.querySelectorAll(".stack").length,
                  document.querySelectorAll(".edge.bundle").length,
                ]
              : null,
          )
        ).find((b) => b !== null);
      for (const start = Date.now(); ; ) {
        const [stacks, edges] = (await bundles()) ?? [0, 0];
        if (stacks === 4 && edges === 2) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `Timed out waiting for 2 bundles: ${stacks}, ${edges}`,
          );
        await Bun.sleep(100);
      }
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-bundled.png`,
      );
      await page.clickInFrame(frame, "button.toggle.bundle");
      for (const start = Date.now(); ; ) {
        const [stacks] = (await bundles()) ?? [1, 0];
        if (stacks === 0) break;
        if (Date.now() - start > 20_000)
          throw new Error("Timed out waiting for the bundles to go");
        await Bun.sleep(100);
      }

      // Definitions, from the bar: square, each joined by a dashed edge
      // to what mentions it.
      await page.clickInFrame(frame, "button.toggle.definitions");
      const definitions = async () =>
        (
          await page.inFrames<[number, number] | null>(() =>
            document.querySelector("svg.canvas")
              ? [
                  document.querySelectorAll(".node.definition").length,
                  document.querySelectorAll(".edge.mention").length,
                ]
              : null,
          )
        ).find((d) => d !== null);
      for (const start = Date.now(); ; ) {
        const [defs, mentions] = (await definitions()) ?? [0, 0];
        if (defs === 5 && mentions > 0) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `Timed out waiting for the definitions: ${defs}, ${mentions}`,
          );
        await Bun.sleep(100);
      }
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-definitions.png`,
      );
      await page.clickInFrame(frame, "button.toggle.definitions");
      for (const start = Date.now(); ; ) {
        const [defs, mentions] = (await definitions()) ?? [1, 1];
        if (defs === 0 && mentions === 0) break;
        if (Date.now() - start > 20_000)
          throw new Error("Timed out waiting for the definitions to go");
        await Bun.sleep(100);
      }

      // Side by side: the editor and the view both on screen; a theorem
      // clicked in the view shows its statement in the editor, the view
      // staying, and the caret there marks it in the view.
      await page.click({ selector: "#plugin-view [data-action=split-view]" });
      await page.waitFor(
        "getComputedStyle(document.querySelector('.main')).display !== 'none' && !document.querySelector('#plugin-view').hidden",
        "the editor and the view side by side",
      );
      // Just resized, Chromium may still hit-test the frame as it was:
      // click until it's chosen, as a person, a moment later, would.
      for (let tries = 0; ; tries++) {
        await page.clickInFrame(
          frame,
          '.node[data-id="addition.mm0#add_comm"]',
        );
        await Bun.sleep(300);
        const chosen = await page.inFrames<string | null>(
          () =>
            document.querySelector<SVGGElement>(".node.chosen")?.dataset.id ??
            null,
        );
        if (chosen.includes("addition.mm0#add_comm")) break;
        if (tries === 10)
          throw new Error(`add_comm wasn't chosen: ${chosen}`);
      }
      await page.waitFor(
        "!document.querySelector('#plugin-view').hidden && document.querySelector('.cm-activeLine')?.textContent.startsWith('theorem add_comm')",
        "add_comm's statement in the editor, the view staying",
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-split.png`,
      );
      // And the other way: the caret, moved in the editor, chooses there.
      await page.caret("add_assoc");
      for (const start = Date.now(); ; ) {
        const chosen = await page.inFrames<string | null>(
          () =>
            document.querySelector<SVGGElement>(".node.chosen")?.dataset.id ??
            null,
        );
        if (chosen.includes("addition.mm0#add_assoc")) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `Timed out waiting for the caret's choice: ${chosen}`,
          );
        await Bun.sleep(100);
      }
      await page.click({ selector: "#plugin-view [data-action=split-view]" });
      await page.waitFor(
        "getComputedStyle(document.querySelector('.main')).display === 'none' && Math.abs(document.querySelector('#plugin-view iframe').getBoundingClientRect().width - document.querySelector('#workbench').getBoundingClientRect().width) < 2",
        "the view full width again",
      );
      // A frame or two for the browser to hit-test the frame where it is.
      await page.eval(
        "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))",
      );

      // A theorem says where it stands, held over.
      const node = '.node[data-id="addition.mm0#add_comm"]';
      await page.clickInFrame(frame, node);
      const tip = (
        await page.inFrames<string | null>(
          () =>
            document.querySelector(
              '.node[data-id="addition.mm0#add_comm"] title',
            )?.textContent ?? null,
        )
      ).find((t) => t !== null);
      expect(
        !!tip?.includes("add_comm") &&
          tip.includes("Proved.") &&
          tip.includes("Double-click"),
        `add_comm's tooltip: ${tip}`,
      );
      // Its neighborhood, alone, on a double-click: what it rests on, what
      // rests on it, two citations either way; where it stops, a stub.
      // Then all the way.
      await page.inFrames(() => {
        const g = document.querySelector(
          '.node[data-id="addition.mm0#add_comm"]',
        );
        const canvas = document.querySelector("svg.canvas");
        if (!g || !canvas) return;
        g.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }),
        );
        canvas.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }),
        );
        canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      const near = await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 9,
        "add_comm's neighborhood, two citations either way",
      );
      expect(
        "mul_comm" in near && "eq_symm" in near && !("add_assoc" in near),
        `add_comm's neighborhood: ${Object.keys(near)}`,
      );
      const stubs = await page.inFrames<number>(
        () => document.querySelectorAll(".stub").length,
      );
      expect(stubs.includes(1), `one stub, on mul_comm: ${stubs}`);
      await page.inFrames(() => {
        const select =
          document.querySelector<HTMLSelectElement>("select.depth");
        if (!select) return;
        select.value = "null";
        select.dispatchEvent(new Event("change"));
      });
      const related = await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 10,
        "add_comm's neighborhood, all the way",
      );
      expect(
        "mul_distr_r" in related,
        `add_comm's neighborhood: ${Object.keys(related)}`,
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-neighborhood.png`,
      );
      await page.clickInFrame(frame, ".switch button:nth-child(1)");
      await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 59,
        "every theorem again",
      );

      // Its proof, on Enter, is in the editor.
      await page.clickInFrame(frame, node);
      await page.press("Enter");
      await page.waitFor(
        "document.querySelector('#plugin-view').hidden && document.querySelector('.cm-activeLine')?.textContent === 'add_comm'",
        "the editor back, at add_comm's proof",
      );

      // Broken, it fails, and what cites it no longer rests on the proved.
      // From its header, past the dashes and a comment, to the end of l1.
      for (let i = 0; i < 3; i++) await page.press("ArrowDown");
      await page.press("End");
      await page.type("x");
      await showView(page, "Show Blueprint");
      await waitForBlueprint(
        page,
        (s) =>
          s.add_comm === "failing" &&
          s.le_antisym === "rests" &&
          s.add_assoc === "proved",
        "add_comm failing, le_antisym resting on it",
      );
      expect(
        (
          await page.inFrames<boolean>(
            (n: string) =>
              !!document.querySelector(n)?.classList.contains("chosen"),
            node,
          )
        ).includes(true),
        "add_comm chosen, the caret being in its proof",
      );
      // Escape, in the view, is back to the editor.
      await page.clickInFrame(frame, node);
      await page.press("Escape");
      await page.press("Escape");
      await page.waitFor(
        "document.querySelector('#plugin-view').hidden",
        "the editor back on Escape",
      );
      await page.press("Backspace");
      await showView(page, "Show Blueprint");
      await waitForBlueprint(
        page,
        (s) => s.add_comm === "proved" && s.le_antisym === "proved",
        "add_comm proved again",
      );

      // The plugin's settings, in Vienna's (their key works from inside
      // the view): splines instead.
      await page.clickInFrame(frame, ".node");
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings dialog",
      );
      const section = await page.eval<string>(
        "document.querySelector('#settings .plugin-settings')?.textContent ?? ''",
      );
      expect(
        section.includes("Blueprint") && section.includes("Edges"),
        `the Blueprint's settings: ${section}`,
      );
      // Chromium routes a click by its own record of what's where, which
      // can lag a moment behind a dialog just opened over a plugin's frame
      // (the click goes to the frame): click until the choice takes.
      const choose = async (value: string) => {
        const selector = `#settings .plugin-settings input[value=${value}]`;
        for (let tries = 0; tries < 20; tries++) {
          await page.click({ selector });
          if (
            await page.eval<boolean>(
              `document.querySelector(${JSON.stringify(selector)}).checked`,
            )
          )
            return;
          await Bun.sleep(100);
        }
        throw new Error(`Couldn't choose ${value}`);
      };
      await choose("splines");
      // And any theorem cited by just one other folded into it.
      await choose("any");
      await page.press("Escape");
      const start = Date.now();
      for (;;) {
        const now = await edges();
        if (now.length && now.every((d) => !d.includes(" Q"))) break;
        if (Date.now() - start > 20_000)
          throw new Error("Timed out waiting for the edges as splines");
        await Bun.sleep(100);
      }
      // drinker rests on lem and not_all, cited by nothing else: folded in.
      await waitForBlueprint(
        page,
        (s) => "drinker" in s && !("lem" in s) && !("not_all" in s),
        "lem and not_all folded into drinker",
      );
      const badge = await page.frameText(
        '.node[data-id="logic.mm0#drinker"] .badge text',
      );
      expect(badge === "+2", `drinker's badge: ${badge}`);
      await page.clickInFrame(
        frame,
        '.node[data-id="logic.mm0#drinker"] .badge',
      );
      await waitForBlueprint(
        page,
        (s) => "lem" in s && "not_all" in s,
        "drinker's fold opened",
      );
      const regions = await page.inFrames<number>(
        () => document.querySelectorAll(".region").length,
      );
      expect(regions.includes(1), `one fold open: ${regions}`);
    },
  },
  {
    // A proof typed into the Fitch panel, as Carnap's users write one,
    // written into the file as the engine reads it, and checked.
    name: "fitch-editing",
    async run(context) {
      const { page } = context;
      await open(context, "blank.auf", "fixture/fitch");
      await allowPlugins(page, []);
      await page.caret("conj");
      await showPanel(page, "Show Fitch");
      await waitForFitch(
        page,
        (f) => f.name === "conj" && f.lines.length <= 1,
        "conj's empty proof in the panel",
      );
      await page.clickInFrame(".plugin-panel-frame", ".cm-content");
      await page.type("P :AS");
      await page.press("Enter");
      await page.type("Q :AS");
      await page.press("Enter");
      await page.type("P & Q :&I 1 2");
      await page.waitFor(
        lineWith("by and_intro [l1, l2]"),
        "the proof written into the file",
      );
      await page.waitFor(
        "/No problems/.test(document.querySelector('#status')?.textContent ?? '')",
        "the proof checking",
      );
      const typed = await waitForFitch(
        page,
        (f) => f.lines.length === 3,
        "three steps in the panel",
      );
      expect(
        JSON.stringify(typed.lines) ===
          JSON.stringify(["P :AS", "Q :AS", "P & Q :&I 1 2"]),
        `the panel keeps what was typed: ${JSON.stringify(typed.lines)}`,
      );
      expect(
        await page.eval<boolean>(
          lineWith("l1: $ P (snil) ; Q (snil) ⊢ P (snil) $ by AS []"),
        ),
        "the steps written as the engine reads them",
      );

      // The theorem's statement over the proof, as the theory displays it.
      const heading = await page.frameText("h1");
      expect(
        heading === "conjP; Q ⊢ P ∧ Q",
        `conj's statement in the header: ${heading}`,
      );

      // Shift-Alt-F tidies the formula of the line at the panel's caret.
      await page.clickInFrame(".plugin-panel-frame", ".cm-line:nth-child(3)");
      await page.press("f", "shift", "alt");
      await waitForFitch(
        page,
        (f) => f.lines[2] === "P ∧ Q :&I 1 2",
        "P & Q tidied to P ∧ Q",
      );

      // A citation a Fitch proof can't make is underlined as it's typed.
      await page.press("End");
      await page.press("Enter");
      await page.type("P -> Q :->I 1");
      await page.waitFor(
        lineWith("by imp_intro [l1]"),
        "the fourth step written into the file",
      );
      // Drawn as the panel redraws: wait for it.
      const started = Date.now();
      for (;;) {
        const flagged = await page.inFrames<string | null>(
          () =>
            document
              .querySelector(".cm-line.cm-fitch-problem")
              ?.getAttribute("title") ?? null,
        );
        if (flagged.some((t) => t?.startsWith("->I wants a subproof here")))
          break;
        if (Date.now() - started > 20_000)
          throw new Error(
            `Timed out waiting for the fourth step's citation underlined: ${JSON.stringify(flagged)}`,
          );
        await Bun.sleep(100);
      }

      // Undo in Vienna's editor takes a Fitch edit back, and the panel
      // shows the proof as it is again.
      const before = await waitForFitch(page, () => true, "the panel");
      await page.caret("conj");
      await page.press("z", "ctrl");
      await waitForFitch(
        page,
        (f) => JSON.stringify(f.lines) !== JSON.stringify(before.lines),
        "the panel showing the proof as it is after Undo",
      );
    },
  },
  {
    name: "sidebar-outline",
    async run(context) {
      await open(context, "logic.mm0", NOTATION_REPO);
      const { page } = context;
      const names =
        "[...document.querySelectorAll('#outline-list .name')].map(n => n.textContent)";
      await page.waitFor(
        `${names}.length === 8`,
        "eight declarations in the outline",
      );
      await page.caret("k3", 1);
      await page.waitFor(
        "document.querySelector('#outline-list [aria-current=true] .name')?.textContent === 'k3'",
        "k3 marked as the caret's declaration",
      );
      await page.click({ selector: "#outline-list button[data-index='3']" });
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent.startsWith('axiom ax_k')",
        "the jump to ax_k",
      );
      await page.click({ selector: "#outline-toggle" });
      await page.waitFor(
        "document.querySelector('#outline-list').hidden",
        "the outline to collapse",
      );
      await page.reload();
      await page.waitFor(SETTLED, "the reload");
      expect(
        await page.eval("document.querySelector('#outline-list').hidden"),
        "the collapsed outline should be remembered",
      );
    },
  },
  {
    name: "rename-undo",
    async run(context) {
      await open(context);
      const { page } = context;
      const lemmasEdited =
        "document.querySelector('#files [data-path=\"lemmas.auf\"] .edited')";
      await page.caret("lq", 1);
      await page.press("F2");
      await page.waitFor(
        "document.querySelector('.cm-lsp-rename-panel input')",
        "the rename box",
      );
      await page.eval(
        "document.querySelector('.cm-lsp-rename-panel input').value = 'lemma_q'",
      );
      await page.press("Enter");
      await page.waitFor(lineWith("by lemma_q []"), "the rename");
      await page.waitFor(lemmasEdited, "lemmas.auf edited by the rename");
      // One undo in main.auf takes back the rename in both files.
      await page.caret("lemma_q", 1);
      await page.press("z", "ctrl");
      await page.waitFor(lineWith("by lq []"), "the rename undone here");
      await page.waitFor(
        `!${lemmasEdited}`,
        "the rename undone in lemmas.auf",
      );
      // And one redo puts it back in both.
      await page.press("z", "ctrl", "shift");
      await page.waitFor(lineWith("by lemma_q []"), "the rename redone here");
      await page.waitFor(lemmasEdited, "the rename redone in lemmas.auf");
      await page.click({ selector: "#files [data-path='lemmas.auf']" });
      await page.waitFor(
        lineWith("lemma lemma_q"),
        "lemmas.auf renamed again",
      );
      // Undoing from the other file works the same way.
      await page.caret("lemma_q", 1);
      await page.press("z", "ctrl");
      await page.waitFor(lineWith("lemma lq"), "the rename undone here");
      await page.waitFor(
        "!document.querySelector('#files [data-path=\"main.auf\"] .edited')",
        "the rename undone in main.auf, off screen",
      );
    },
  },
  {
    name: "discard-undo",
    async run(context) {
      await open(context);
      const { page } = context;
      const edited = (path: string) =>
        `document.querySelector('#files [data-path="${path}"] .edited')`;
      const both = `${edited("main.auf")} && ${edited("lemmas.auf")}`;
      const neither = `!${edited("main.auf")} && !${edited("lemmas.auf")}`;
      const discardAll = async () => {
        await page.press("k", "ctrl");
        await page.type("Discard all");
        await page.waitFor(
          "document.querySelector('#palette li.on .label')?.textContent === 'Discard all edits'",
          "the discard command",
        );
        await page.press("Enter");
        await page.waitFor(neither, "both files discarded");
      };
      await page.caret("include", 0);
      await page.type("-- one\n");
      await page.waitFor(edited("main.auf"), "main.auf edited");
      await page.click({ selector: "#files [data-path='lemmas.auf']" });
      await page.waitFor(currentIs("lemmas.auf"), "lemmas.auf on screen");
      await page.caret("lemma", 0);
      await page.type("-- two\n");
      await page.waitFor(both, "both files edited");

      // From a file the discard didn't touch, Ctrl-Z still brings it back,
      // since nothing has happened since.
      await page.click({ selector: "#files [data-path='base.mm0']" });
      await discardAll();
      await page.waitFor(
        "/Discarded edits to 2 files/.test(document.querySelector('#status').textContent)",
        "the discard notice",
      );
      await page.caret("theorem", 0);
      await page.press("z", "ctrl");
      await page.waitFor(both, "both files restored by Ctrl-Z");
      await page.press("z", "ctrl", "shift");
      await page.waitFor(neither, "both discarded again by redo");
      await page.press("z", "ctrl");
      await page.waitFor(both, "both restored again");

      // From one of the discarded files, the same.
      await page.click({ selector: "#files [data-path='lemmas.auf']" });
      await discardAll();
      await page.caret("lemma", 0);
      await page.press("z", "ctrl");
      await page.waitFor(both, "both files restored from lemmas.auf");
      await page.waitFor(lineWith("-- two"), "this file's edit back");
    },
  },
];
