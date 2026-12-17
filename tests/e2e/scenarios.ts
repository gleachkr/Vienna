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
