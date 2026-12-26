// The end-to-end scenarios. Each runs in a fresh browser context against
// the fixture repository (tests/fixtures/multi):
//
//   main.mm0  imports base.mm0      main.auf  includes lemmas.auf
//   base.auf  proves base_q by auto?   lemmas.auf  lemma lq

import { commitToMirror } from "../../scripts/mirror";
import {
  allowPlugins,
  type Context,
  completionShows,
  currentFile,
  currentIs,
  dragDivider,
  expect,
  fontLoaded,
  lineWith,
  open,
  type Scenario,
  SETTLED,
  showPanel,
  showView,
  status,
  useLanguage,
} from "./helpers";
import type { Page } from "./page";

export type { Context, Scenario };

/** A small project that checks without searching, for folder scenarios. */
const FOLDER_FILES = {
  "t.mm0":
    "delimiter $ ( ) $;\nprovable sort wff;\nterm P: wff;\naxiom p: $ P $;\ntheorem t: $ P $;\n",
  "t.auf": "t\n---\nl1: $ P $ by p\n",
};
const NOTATION_REPO = "fixture/notation";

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
    // An error's message, pointed at, stays while the file is checked
    // again and it still holds; and goes with the error.
    name: "error-message",
    async run(context) {
      await open(context);
      const { page } = context;
      const wrong = (name: string) =>
        `[...document.querySelectorAll('.cm-lintRange-error')].some(e => e.textContent.includes('${name}'))`;
      await page.caret("lq");
      await page.type("x");
      await page.waitFor(wrong("xlq"), "an error on xlq");
      await page.hover({ text: "xlq" });
      const shown = "!!document.querySelector('.cm-tooltip-lint')";
      await page.waitFor(shown, "its message");
      await page.eval(
        "void (window.__message = document.querySelector('.cm-tooltip-lint'))",
      );
      // Another, below.
      await page.caret("main_s");
      await page.press("End");
      await page.press("Enter");
      await page.type("junk");
      await page.waitFor(
        "new Set([...document.querySelectorAll('.cm-lintRange-error')].map(e => e.closest('.cm-line'))).size > 1",
        "another error",
      );
      expect(
        await page.eval<boolean>("window.__message.isConnected"),
        "the message still there",
      );
      await page.caret("xlq", 1);
      await page.press("Backspace");
      await page.waitFor(`!(${shown})`, "the message gone");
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
    name: "find-in-files",
    async run(context) {
      await open(context);
      const { page } = context;
      const found = (n: number) =>
        `document.querySelectorAll('#palette li[data-index]').length === ${n}`;
      const chosen =
        "document.querySelector('#palette li.on small')?.textContent";
      // Every file's lines with the text.
      await page.press("F", "ctrl", "shift");
      await page.waitFor(
        "document.querySelector('#palette input').value === '/'",
        "the palette, searching",
      );
      await page.type("exact?");
      await page.waitFor(found(2), "the two lines with exact?");
      await page.waitFor(
        "document.querySelector('#palette li.on b')?.textContent === 'exact?' ",
        "the match in bold",
      );
      const first = (await page.eval(chosen)) as string;
      await page.press("Enter");
      await page.waitFor(
        currentIs(first.split(":")[0] as string),
        "the first line's file",
      );
      await page.waitFor(
        "getSelection().toString() === 'exact?'",
        "the match selected",
      );
      // Again: the same search, going on to the next line.
      await page.press("F", "ctrl", "shift");
      await page.waitFor(found(2), "the search again");
      const second = (await page.eval(chosen)) as string;
      if (second === first) throw new Error(`still on ${first}`);
      await page.press("Enter");
      await page.waitFor(
        currentIs(second.split(":")[0] as string),
        "the second line's file",
      );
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
      // Noticed as it's drawn: it may go again between two looks.
      await page.eval(
        "(() => { new MutationObserver(() => { if (document.querySelector('.cm-vienna-searching')) window.__searching = true; }).observe(document.body, { childList: true, subtree: true }); })()",
      );
      await page.type("auto?");
      await page.waitFor("window.__searching", "the searching note");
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
    // and typing fills them all: by Tab, or from the suggestions.
    name: "unknown-cursors",
    async run(context) {
      await open(context, "eq.auf", "fixture/unknowns");
      const { page } = context;
      // Tab on the first proof's ?b.
      await page.caret("?b", 1);
      await page.press("Tab");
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
    // Tab and Shift-Tab go between the places to fill in a proof, a named
    // unknown's every occurrence included; with none left, Tab indents. A
    // suggestion leaves the first `?` it opens selected.
    name: "tab-places",
    async run(context) {
      await open(context, "eq.auf", "fixture/unknowns");
      const { page } = context;
      await page.caret("l1", 1);
      await page.press("Tab");
      await page.type("s 0");
      await page.waitFor(
        `${lineWith("l1: $ s 0 = s 0 $ by ?")} && ${lineWith("l2: $ s 0 = s 0 $ by ?")}`,
        "both ?b filled after Tab",
      );
      // On to l1's `?`, then l2's, and back.
      await page.press("Tab");
      await page.press("Tab");
      await page.press("Tab", "shift");
      await page.press("Enter", "alt");
      await page.waitFor(
        "document.querySelector('.vienna-menu button')",
        "the suggestions for a selected ?",
      );
      await page.press("Escape");
      await page.type("refl");
      await page.press("Escape");
      await page.waitFor(
        `${lineWith("l1: $ s 0 = s 0 $ by refl")} && ${lineWith("l2: $ s 0 = s 0 $ by ?")}`,
        "l1's ? replaced, and l2's left",
      );
      // A rule from the suggestions, for l2's `?`: the first goal it opens
      // is selected, with the new ?b before it on the line.
      await page.press("Tab");
      await page.press("Enter", "alt");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].some(b => /trans/.test(b.textContent))",
        "trans among the suggestions",
      );
      await page.type("trans");
      await page.press("Enter");
      await page.waitFor(
        lineWith("l2_1: $ s 0 = ?b $ by ?"),
        "trans applied",
      );
      await page.type("refl");
      await page.press("Escape");
      await page.press("Tab", "shift");
      await page.type("s 0");
      await page.waitFor(
        `${lineWith("l2_1: $ s 0 = s 0 $ by refl")} && ${lineWith("l2_2: $ s 0 = s 0 $ by ?")}`,
        "the new goal's ? replaced, and ?b filled in both lines",
      );
      // The last proof has a single place; once it's filled, Tab indents.
      await page.caret("fixed");
      await page.press("Tab");
      await page.type("0");
      await page.press("Tab");
      await page.waitFor(
        lineWith("  l1: $ 0 = 0 $ by refl"),
        "Tab indenting a proof with nothing to fill",
      );
    },
  },
  {
    // The suggestions menu stays below its line as each is highlighted:
    // after previews that replace the line (and its bulb), and with one
    // that has no preview (Vienna's Fill in), which once put it at the
    // top of the screen.
    name: "menu-after-preview",
    async run(context) {
      await open(context, "eq.auf", "fixture/unknowns");
      const { page } = context;
      await page.caret("?c", 1);
      await page.press("Enter", "alt");
      await page.waitFor(
        "[...document.querySelectorAll('.vienna-menu button')].some(b => b.textContent === 'Fill in available unknowns')",
        "Aufbau's fill, with a preview",
      );
      const titles = await page.eval<string[]>(
        "[...document.querySelectorAll('.vienna-menu button')].map(b => b.textContent)",
      );
      const fill = titles.indexOf("Fill in ?c");
      expect(
        fill > titles.indexOf("Fill in available unknowns"),
        `Vienna's Fill in after Aufbau's: ${titles.join(", ")}`,
      );
      const below =
        "document.querySelector('.vienna-menu').getBoundingClientRect().top >= document.querySelector('.cm-activeLine, .cm-vienna-preview').getBoundingClientRect().bottom";
      const menuTop =
        "document.querySelector('.vienna-menu').getBoundingClientRect().top";
      const opened = await page.eval<number>(menuTop);
      for (let i = 0; i <= fill; i++) {
        if (i) await page.press("ArrowDown");
        await page.waitFor(below, `the menu below its line, at ${titles[i]}`);
      }
      // Typed until nothing matches: no preview, and where it opened (below
      // the line, not the bulb, a little shorter).
      await page.type("zzz");
      await page.waitFor(
        `document.querySelector('.vienna-menu-none') && ${menuTop} === ${opened}`,
        "the menu where it opened, with nothing matching",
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
    // A plugin in the repository itself (vienna.toml's `path`), with a file
    // it pins: read from a forge, by git, and from a folder on this
    // computer, opened or copied; asked about in each.
    name: "plugin-path",
    async run(context) {
      const { page, base } = context;
      const adds = async (repo: string) => {
        await open(context, "eq.auf", repo);
        await allowPlugins(page, [
          ".vienna/plugins/adder/, in this repository",
        ]);
        await page.waitFor(
          "document.querySelector('#status').textContent.includes('2 + 3 = 5, by WebAssembly')",
          `the plugin, from ${repo}, to add up`,
        );
        const listed = await page.eval<string>(
          "[...document.querySelectorAll('#files button.file')].map(b => b.dataset.path).join()",
        );
        expect(
          listed === "eq.auf,eq.mm0",
          `the plugin's files shouldn't be listed: ${listed}`,
        );
      };
      await adds("fixture/own");
      await adds("gitlab.com/fixture/own");
      await adds("git.example.org/fixture/own.git");

      const files: Record<string, string> = {
        "vienna.toml": btoa(
          '[plugins.adder]\npath = ".vienna/plugins/adder"\n',
        ),
      };
      const from = `${import.meta.dir}/../fixtures/wasm`;
      for (const [path, name] of [
        ["eq.mm0", "eq.mm0"],
        ["eq.auf", "eq.auf"],
        ...["plugin.json", "worker.js", "add.wasm"].map((n) => [
          `.vienna/plugins/adder/${n}`,
          `plugin/${n}`,
        ]),
      ] as Array<[string, string]>)
        files[path] = Buffer.from(
          await Bun.file(`${from}/${name}`).arrayBuffer(),
        ).toString("base64");
      for (const copy of [false, true]) {
        await page.goto(base);
        await page.waitFor(
          "!document.querySelector('#welcome').hidden",
          "the welcome screen",
        );
        const id = await page.eval<string>(
          async ({
            files,
            copy,
          }: {
            files: Record<string, string>;
            copy: boolean;
          }) => {
            const hook = (
              window as unknown as {
                viennaTest: {
                  copyFiles(files: File[]): Promise<string>;
                  rememberHandle(
                    h: FileSystemDirectoryHandle,
                  ): Promise<string>;
                };
              }
            ).viennaTest;
            const bytes = (text: string) =>
              Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
            if (copy)
              return hook.copyFiles(
                Object.entries(files).map(([path, text]) => {
                  const file = new File([bytes(text)], path);
                  Object.defineProperty(file, "webkitRelativePath", {
                    value: `own/${path}`,
                  });
                  return file;
                }),
              );
            const root = await navigator.storage.getDirectory();
            const top = await root.getDirectoryHandle("own", {
              create: true,
            });
            for (const [path, text] of Object.entries(files)) {
              const parts = path.split("/");
              let dir = top;
              for (const part of parts.slice(0, -1))
                dir = await dir.getDirectoryHandle(part, { create: true });
              const file = await dir.getFileHandle(parts.at(-1) as string, {
                create: true,
              });
              const stream = await file.createWritable();
              await stream.write(bytes(text));
              await stream.close();
            }
            return hook.rememberHandle(top);
          },
          { files, copy },
        );
        await adds(`folder:${id}`);
      }
    },
  },
  {
    // A plugin reaches the hosts its plugin.json declares, and no others,
    // whatever way it tries (tests/fixtures/network), from its worker or
    // its view: by what the hosts were asked, not by what it says.
    name: "plugin-network",
    async run(context) {
      const { page, hosts } = context;
      const { declared, undeclared } = hosts;
      declared.asked.clear();
      undeclared.asked.clear();
      await open(context, "eq.auf", "fixture/network");
      await allowPlugins(page, [declared.name, "by WebRTC"]);
      await showView(page, "Show Network");
      const said = async () => (await page.frameText("#said")) === "Tried.";
      for (const start = Date.now(); !(await said()); ) {
        if (Date.now() - start > 30_000)
          throw new Error("The plugin never finished trying");
        await Bun.sleep(100);
      }
      // The ways its `network` opens, all of them.
      const reaching = [
        "fetch",
        "fetch-opaque",
        "xhr",
        "events",
        "inner-fetch",
      ]
        .map((way) => `/worker/${way}`)
        .concat("/worker/redirect", "/view/fetch", "/view/beacon");
      const missed = reaching.filter((path) => !declared.asked.has(path));
      expect(!missed.length, `the declared host reached: not by ${missed}`);
      // Its view sent to the other host's page: from its place in
      // Vienna's, then from a window of its own (the declared host hears of
      // it just before).
      const left = async (path: string) => {
        for (const start = Date.now(); !declared.asked.has(path); ) {
          if (Date.now() - start > 15_000)
            throw new Error(`The view never tried ${path}`);
          await Bun.sleep(100);
        }
        await Bun.sleep(1000);
      };
      await page.clickInFrame(".plugin-panel-frame", "#leave");
      await left("/view/leave");
      await page.click({
        selector: '#plugin-view [data-action="detach-view"]',
      });
      await left("/view/leave-detached");
      expect(
        !undeclared.asked.size,
        `the undeclared host was reached: ${[...undeclared.asked].join(", ")}`,
      );
      // Firefox says what it blocked, as an error of the page's: expected.
      const others = page.errors.filter(
        (error) => !(error.includes("frame-src") && error.includes("/leave")),
      );
      page.errors.splice(0, page.errors.length, ...others);
    },
  },
  {
    // What Vienna gives plugins that its own don't use, by a plugin made
    // to use each (tests/fixtures/kit): a file type's language features,
    // one registered once it runs; a view, given the listing, a binary
    // file, a file too large refused, a cache (kept, measured in the
    // settings, and cleared), a setting from vienna.toml, a worker of its
    // own and the caret, with a link back to the editor; and a download.
    name: "plugin-kit",
    async run(context) {
      const { page } = context;
      await open(context, "eq.auf", "fixture/kit");
      await allowPlugins(page, ["May keep files in this browser"]);
      const a = '#files [data-path="notes/a.kit"]';
      await page.waitFor(`!!document.querySelector('${a}')`, "a.kit listed");
      await page.click({ selector: a });
      await page.waitFor(currentIs("notes/a.kit"), "a.kit open");

      // Its diagnostics, semantic tokens and outline.
      await page.waitFor(
        "[...document.querySelectorAll('.cm-lintRange-error')].some(e => e.textContent === 'nope')",
        "the plugin's error on `use nope`",
      );
      await page.waitFor(
        "[...document.querySelectorAll('.cm-sem-keyword')].some(e => e.textContent === 'def')",
        "`def` highlighted by the plugin's semantic tokens",
      );
      await page.waitFor(
        "(document.querySelector('#outline')?.textContent ?? '').includes('greet')",
        "greet in the outline",
      );
      // Hover, which it registers once it runs (dynamic registration).
      await page.hover({ text: "greet" });
      await page.waitFor(
        "(document.querySelector('.cm-tooltip-hover')?.textContent ?? '').includes('defined in notes/a.kit, line 1')",
        "the plugin's hover",
      );
      // Completion, on a line of its own.
      await page.caret("nope", 4);
      await page.press("Enter");
      await page.type("use g");
      await page.waitFor(completionShows("greet"), "greet offered");
      await Bun.sleep(300); // CodeMirror's interactionDelay
      await page.press("Enter");
      await page.waitFor(
        "[...document.querySelectorAll('.cm-line')].filter(l => l.textContent === 'use greet').length === 2",
        "greet written in",
      );
      // Rename, in both its lines.
      await page.caret("greet");
      await page.press("F2");
      await page.waitFor(
        "document.querySelector('.cm-lsp-rename-panel input')",
        "the rename box",
      );
      await page.eval(
        "document.querySelector('.cm-lsp-rename-panel input').value = 'hello'",
      );
      await page.press("Enter");
      await page.waitFor(
        `${lineWith("def hello")} && !${lineWith("greet")}`,
        "the rename",
      );
      // Definition, in another file.
      await page.caret("part", 1);
      await page.press("F12");
      await page.waitFor(currentIs("notes/b.kit"), "b.kit, where part is");
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent === 'def part'",
        "the caret on part's def",
      );

      // The view: what the plugin was given.
      await showView(page, "Show Kit");
      const probes = async () =>
        Object.assign(
          {},
          ...(await page.inFrames(() =>
            Object.fromEntries(
              [...document.querySelectorAll("[data-probe]")].map((li) => [
                (li as HTMLElement).dataset.probe,
                li.textContent,
              ]),
            ),
          )),
        ) as Record<string, string>;
      const wanted: Record<string, (said: string) => boolean> = {
        list: (s) => s === "a.kit, b.kit, huge.bin, pixel.png",
        read: (s) => s === "pixel.png: 69 bytes, a PNG",
        huge: (s) =>
          s.includes("huge.bin is 26.0 MB") && s.includes("up to 25 MB"),
        cache: (s) => s === "cache: 3000 bytes kept and given back",
        setting: (s) => s === "greeting: Hello from vienna.toml",
        locale: (s) => s === "locale: en",
        "frame-locale": (s) => s === "frame: en, lang en",
        worker: (s) => s === "a worker of its own: 21 × 2 = 42",
        caret: (s) => s === "caret: notes/b.kit, line 2",
        layout: (s) => s === "in its place",
      };
      for (const start = Date.now(); ; ) {
        const said = await probes();
        const wrong = Object.entries(wanted).filter(
          ([probe, ok]) => !ok(said[probe] ?? ""),
        );
        if (!wrong.length) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `The Kit view said: ${JSON.stringify(said)} (wrong: ${wrong.map(([p]) => p).join(", ")})`,
          );
        await Bun.sleep(100);
      }
      // Side by side: the view told, and the editor back beside it.
      await page.click({
        selector: '#plugin-view [data-action="split-view"]',
      });
      for (const start = Date.now(); ; ) {
        if ((await probes()).layout === "beside the editor") break;
        if (Date.now() - start > 10_000)
          throw new Error("The Kit view wasn't told it's beside the editor.");
        await Bun.sleep(100);
      }
      // Its link: back in the editor, at what it names.
      await page.waitFor(
        `document.querySelector('${a}')?.getClientRects().length > 0`,
        "the files, beside the view",
      );
      // Chromium hit-tests the view's frame (another origin's) where it
      // was a moment ago, over the whole page, for a frame or two: a click
      // that soon goes into it. Again until it takes.
      for (let tries = 1; ; tries++) {
        await page.click({ selector: a });
        try {
          await page.waitFor(currentIs("notes/a.kit"), "a.kit again", 500);
          break;
        } catch (error) {
          if (tries >= 10) throw error;
        }
      }
      await page.clickInFrame("#plugin-view iframe", "#go");
      await page.waitFor(
        currentIs("notes/b.kit"),
        "b.kit, by the view's link",
      );
      await page.waitFor(
        "document.querySelector('.cm-activeLine')?.textContent === 'def part'",
        "the caret on part's def, by the view's link",
      );

      // Detached, into a window of its own: the plugin told so, and the
      // caret still; then back, by the window's button. And closed, the
      // window, it opens again in Vienna's.
      const said = async (probe: string, text: string, what: string) => {
        for (const start = Date.now(); ; ) {
          if ((await probes())[probe] === text) return;
          if (Date.now() - start > 10_000)
            throw new Error(
              `Timed out waiting for ${what}: ${JSON.stringify(await probes())}`,
            );
          await Bun.sleep(100);
        }
      };
      await page.eval(`(() => {
        const open = window.open;
        window.open = (...args) => (window.__detached = open.apply(window, args));
      })()`);
      const detach = async () => {
        await page.click({
          selector: '#plugin-view [data-action="detach-view"]',
        });
        await page.waitFor(
          "window.__detached?.document.querySelector('iframe.plugin-panel-frame') && document.querySelector('#plugin-view').hidden && !document.querySelector('#plugin-view iframe')",
          "the view in a window of its own",
        );
        await said(
          "layout",
          "in its own window",
          "the view told it's detached",
        );
      };
      await detach();
      await page.activate();
      await page.caret("Another", 1);
      await said(
        "caret",
        "caret: notes/b.kit, line 1",
        "the caret, detached",
      );
      await page.eval(
        "window.__detached.document.querySelector('[data-action=attach]').click()",
      );
      await page.waitFor(
        "window.__detached.closed && !document.querySelector('#plugin-view').hidden && document.querySelector('#plugin-view iframe')",
        "the view back in Vienna's window",
      );
      await said("layout", "beside the editor", "the view told it's back");
      await detach();
      await page.eval("window.__detached.close()");
      await page.waitFor(
        "window.__detached.closed",
        "the detached window closed",
      );
      await Bun.sleep(800);
      // Found by its note, the plugin's name, as well as by its label.
      await showView(page, "kit plugin");
      await said("layout", "beside the editor", "the view open again");

      // A download: its command, from the palette, caught here.
      await page.eval(`(() => {
        window.__saved = null;
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (!this.download) return click.call(this);
          const name = this.download;
          fetch(this.href).then((r) => r.text()).then((text) => {
            window.__saved = { name, text };
          });
        };
      })()`);
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Export Kit notes");
      await page.press("Enter");
      // It's slow, and says how it goes; gone once it's done.
      const exporting = (what: string) =>
        `document.querySelector('#status').textContent.includes('${what}')`;
      await page.waitFor(
        exporting("Kit: Exporting notes… 50%"),
        "how the export goes",
      );
      await page.waitFor(
        "window.__saved?.name === 'kit-notes.txt' && window.__saved.text.includes('def hello') && window.__saved.text.includes('def part')",
        "kit-notes.txt, downloaded",
      );
      await page.waitFor(
        `!${exporting("Exporting")}`,
        "the export's progress gone",
      );

      // What it keeps in this browser, in the settings: and cleared.
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings",
      );
      const kept =
        "[...document.querySelectorAll('#settings .kept-state')].map(s => s.textContent)";
      await page.waitFor(
        `${kept}.some(t => t.startsWith('1 file, '))`,
        "what Kit keeps",
      );
      await page.click({ selector: "#settings .kept button" });
      await page.waitFor(
        `${kept}.includes('Nothing')`,
        "what it kept, cleared",
      );
      await page.press("Escape");

      // Broken, or stopped: said, with a button to restart it, which runs
      // it afresh (its hover answers as before).
      const status = "document.querySelector('#status').textContent";
      const restart = "#status [data-action=restart-plugin]";
      for (const [command, said] of [
        ["Break Kit", "Kit: broken on purpose"],
        ["Crash Kit", "Kit stopped: "],
      ] as const) {
        await page.press("k", "ctrl");
        await page.waitFor(
          "!document.querySelector('#palette').hidden",
          "the palette",
        );
        await page.type(command);
        await page.press("Enter");
        await page.waitFor(
          `${status}.includes(${JSON.stringify(said)}) && !!document.querySelector('${restart}')`,
          `"${said}", with Restart`,
        );
        // From the keyboard too: it keeps its focus as the status line is
        // redrawn (a stopped plugin's problems go).
        await page.eval(`document.querySelector('${restart}').focus()`);
        await page.press("Enter");
        await page.waitFor(
          `!${status}.includes(${JSON.stringify(said)})`,
          "the news gone",
        );
        await page.click({ selector: a });
        await page.waitFor(currentIs("notes/a.kit"), "a.kit open");
        // (Named hello now: renamed above.)
        await page.hover({ text: "hello" });
        await page.waitFor(
          "(document.querySelector('.cm-tooltip-hover')?.textContent ?? '').includes('defined in notes/a.kit, line 1')",
          `the plugin's hover, after "${command}" and Restart`,
        );
      }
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
        "Asks for no network access.",
        "could still reach other sites, by WebRTC",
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
      await dragDivider(page, "#plugin-panel", -120);
      // Detached, into a window of its own, it follows the caret still;
      // and back, by the window's button.
      await page.eval(`(() => {
        const open = window.open;
        window.open = (...args) => (window.__detached = open.apply(window, args));
      })()`);
      await page.click({
        selector: "#plugin-panel [data-action=detach-panel]",
      });
      await page.waitFor(
        "window.__detached?.document.querySelector('iframe.plugin-panel-frame') && document.querySelector('#plugin-panel').hidden && !document.querySelector('.panel-open')",
        "the panel in a window of its own",
      );
      await waitForPanel("l2", "the detached panel to show the caret's line");
      await page.activate();
      await page.caret("#1");
      await waitForPanel("l3", "the detached panel to follow the caret");
      await page.eval(
        "window.__detached.document.querySelector('[data-action=attach]').click()",
      );
      await page.waitFor(
        "window.__detached.closed && !document.querySelector('#plugin-panel').hidden",
        "the panel back in Vienna's window",
      );
      await waitForPanel("l3", "the panel back, at the caret's line");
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
    // The Git plugin, in its panel: branches (one with a slash in its
    // name), tags and history, each opened by a click, the panel coming
    // back with it; edits stashed on one branch and put back on another,
    // then committed there; a stash deleted once confirmed; and the
    // forge's page for merging, by the panel and by the palette.
    name: "git-panel",
    async run(context) {
      const { page } = context;
      const PANEL = ".plugin-panel-frame";
      const until = async (
        test: (text: string) => boolean,
        what: string,
      ): Promise<void> => {
        const start = Date.now();
        for (;;) {
          // A page opening another branch can't be asked; ask again.
          const text = await page.frameText("main").catch(() => null);
          if (text !== null && test(text)) return;
          if (Date.now() - start > 30_000)
            throw new Error(
              `Timed out waiting for ${what} (the panel shows ${text})`,
            );
          await Bun.sleep(100);
        }
      };
      /** Click a button in the panel, by its text or its label. */
      const click = async (label: string, tries = 5): Promise<void> => {
        const found = await page.inFrames<boolean>((text: string) => {
          for (const b of document.querySelectorAll("[data-e2e]"))
            b.removeAttribute("data-e2e");
          const button = [...document.querySelectorAll("button")].find(
            (b) =>
              b.textContent === text || b.getAttribute("aria-label") === text,
          );
          button?.setAttribute("data-e2e", "");
          button?.scrollIntoView({ block: "center" });
          return !!button;
        }, label);
        expect(found.includes(true), `a button "${label}" in the panel`);
        try {
          await page.clickInFrame(PANEL, "[data-e2e]");
        } catch (error) {
          // Redrawn since it was found (the history, after a commit), and
          // so not clicked.
          if (tries <= 1 || !String(error).includes("Couldn't find"))
            throw error;
          await click(label, tries - 1);
        }
      };
      /** Wait for the button to ask for merging: its label, or none. */
      const request = async (label: string | null): Promise<void> => {
        const start = Date.now();
        for (;;) {
          const labels = await page
            .inFrames<string[] | null>(() =>
              document.querySelector("[role=tablist]")
                ? [...document.querySelectorAll(".ref.open + .request")].map(
                    (b) => b.getAttribute("aria-label") ?? "",
                  )
                : null,
            )
            .catch(() => []);
          const found = labels.find((l) => l !== null);
          if (found && (found[0] ?? null) === label && found.length < 2)
            return;
          expect(
            Date.now() - start < 30_000,
            `the button beside the branch: ${label} (it's ${found})`,
          );
          await Bun.sleep(100);
        }
      };
      /** Show the panel, once the plugin has started and offers it. */
      const panel = async () => {
        const start = Date.now();
        for (;;) {
          await page.press("k", "ctrl");
          await page.type("Show Git");
          if (
            await page.eval<boolean>(
              "[...document.querySelectorAll('#palette li')].some(li => li.textContent.startsWith('Show Git'))",
            )
          )
            break;
          await page.press("Escape");
          expect(
            Date.now() - start < 30_000,
            "the plugin to offer its panel",
          );
          await Bun.sleep(100);
        }
        await page.press("Enter");
        await page.waitFor(
          "!document.querySelector('#plugin-panel').hidden",
          "the panel",
        );
      };
      const at = (ref: string) =>
        page.waitFor(
          `document.querySelector('#repo-ref').textContent.startsWith(${JSON.stringify(ref)}) && ${SETTLED}`,
          `${ref}, open`,
        );
      const edit = async (text: string) => {
        await page.click({ text: "main_s" });
        await page.press("Home");
        await page.type(text);
        await page.press("Enter");
        await page.waitFor(lineWith(text), "the edit");
      };
      const main = await Bun.file(
        `${import.meta.dir}/../fixtures/multi/main.auf`,
      ).text();
      const feature = {
        "main.auf": main.replace("main_s", "-- on the feature\nmain_s"),
      };
      await page.goto(context.base);
      await page.eval(
        `(() => { localStorage.setItem('vienna:accounts', JSON.stringify({ 'github.com': { host: 'github.com', user: 'tester', token: 'mock-token' } })); return true; })()`,
      );
      commitToMirror("github.com/fixture/refs@feature/x", feature);

      await open(context, "main.auf", "fixture/refs");
      await allowPlugins(page, ["Sees this repository's branches, tags"]);
      await panel();
      await until(
        (t) =>
          t.includes("feature/xWork on feature/x") &&
          t.includes("Start") &&
          t.includes("v1Go on") &&
          !t.includes("edited file"),
        "the tree, its branches and tags",
      );
      await request(null);

      // Edited, stashed: the file is as it was.
      await edit("-- set aside");
      await until((t) => t.includes("1 edited file"), "the edit counted");
      await click("Stashes");
      await page.clickInFrame(PANEL, "input");
      await page.type("half done");
      await click("Stash");
      await until(
        (t) =>
          t.includes("half done1 file, from local") &&
          !t.includes("edited") &&
          t.includes("v1Go on"),
        "the stash, the panel back",
      );
      await at("local");
      expect(
        !(await page.eval<boolean>(lineWith("-- set aside"))),
        "the edit should be gone from the branch",
      );

      // Another branch: its own text and history, and the panel again.
      await click("feature/x");
      await at("feature/x");
      await page.waitFor(lineWith("-- on the feature"), "the branch's text");
      expect(
        (await page.eval<string>("location.hash")) ===
          "#fixture/refs@feature/x/-/main.auf",
        "the address names the branch",
      );
      await until(
        (t) => t.includes("v1Go on"),
        "the tree again, on that branch",
      );
      await request("Open a pull request on GitHub…");

      // An edit there refuses the stash, which stays; undone, it's taken.
      await click("Stashes (1)");
      await edit("-- in the way");
      await until((t) => t.includes("1 edited file"), "that edit counted");
      await click("Put back");
      await until(
        (t) => t.includes("main.auf has edits here too"),
        "the stash refused",
      );
      await page.click({ text: "-- in the way" });
      await page.press("z", "ctrl");
      for (let i = 0; i < 20; i++) {
        if (!(await page.eval<boolean>(lineWith("-- in the way")))) break;
        await page.press("z", "ctrl");
      }
      await until((t) => !t.includes("edited file"), "that edit undone");
      await click("Put back");
      await page.waitFor(lineWith("-- set aside"), "the stash put back");
      await at("feature/x");
      await until(
        (t) =>
          t.includes("1 edited file") &&
          !t.includes("half done") &&
          t.includes("v1Go on"),
        "the edit on this branch, the stash gone",
      );
      // The branches' texts differ, so it's an edit to a changed file.
      const note = await page.eval<string>(
        "document.querySelector('#status .status-note')?.textContent ?? ''",
      );
      expect(
        /^main\.auf changed on GitHub after you edited it/.test(note),
        `the conflict should be said: ${note}`,
      );

      // Stashed again, and deleted: only once confirmed.
      await click("Stashes");
      await click("Stash");
      await until(
        (t) => t.includes("1 file, from feature/x") && t.includes("v1Go on"),
        "the stash, unnamed",
      );
      await click("Stashes (1)");
      const asked = "document.querySelector('dialog.confirm')?.open === true";
      await click("Delete…");
      await page.waitFor(asked, "a question first");
      await page.press("Enter");
      await page.waitFor(`!(${asked})`, "Cancel, chosen by default");
      await until((t) => t.includes("from feature/x"), "the stash still");
      // Chromium keeps clicks from the panel's frame (another origin's) for
      // a moment after a modal dialog closes. Again until it takes.
      for (let tries = 1; ; tries++) {
        await click("Delete…");
        try {
          await page.waitFor(asked, "the question again", 500);
          break;
        } catch (error) {
          if (tries >= 10) throw error;
        }
      }
      await page.click({ selector: "dialog.confirm button.primary" });
      await until((t) => !t.includes("from feature/x"), "the stash deleted");

      // Vienna's own commit goes to the branch open, and its history says.
      await edit("-- committed to the branch");
      await page.waitFor(
        `document.querySelector('#status [data-action=commit]') && ${SETTLED}`,
        "the edit counted, and checked",
      );
      await page.click({ selector: "#status [data-action=commit]" });
      await page.waitFor(
        "document.querySelector('.commit textarea')",
        "the commit form",
      );
      await page.click({ selector: ".commit button.primary" });
      await page.waitFor(
        "/^Committed 1 file to feature\\/x/.test(document.querySelector('#status .status-note')?.textContent ?? '')",
        "the commit, to the branch",
      );
      await until(
        (t) =>
          !t.includes("edited file") &&
          t.split("Work on feature/x").length === 3,
        "no edits left, and the new commit in the tree",
      );

      // A commit that's no branch's last: no branch.
      await click("History");
      await click("Start");
      await until(
        (t) =>
          t.includes("Not a branch, so it can't take a commit") &&
          t.includes("v1Go on"),
        "a commit open",
      );
      await page.waitFor(
        "/^[0-9a-f]{7}$/.test(document.querySelector('#repo-ref').textContent)",
        "its id, short, in the header",
      );
      // A branch's last commit opens the branch.
      await click("Work on feature/x");
      await at("feature/x");
      await until(
        (t) => !t.includes("Not a branch") && t.includes("v1Go on"),
        "the panel, all of it",
      );
      await request("Open a pull request on GitHub…");

      // The forge's page for merging.
      const catching =
        "(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return {}; }; return true; })()";
      const opened = (url: string) =>
        page.waitFor(
          `window.__opened.at(-1) === ${JSON.stringify(url)}`,
          `${url}, opened`,
        );
      await page.eval(catching);
      await click("Open a pull request on GitHub…");
      await opened(
        "https://github.com/fixture/refs/compare/feature/x?expand=1",
      );
      await page.eval("(() => { window.__opened = []; return true; })()");
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await page.type("Open a pull request");
      await page.press("Enter");
      await opened(
        "https://github.com/fixture/refs/compare/feature/x?expand=1",
      );

      // The other forges, and a git server, which has less to say.
      for (const [repo, home, says, url] of [
        [
          "gitlab.com/fixture/refs",
          "local",
          "Open a merge request on GitLab…",
          "https://gitlab.com/fixture/refs/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2Fx",
        ],
        [
          "codeberg.org/fixture/refs",
          "local",
          "Open a pull request on Codeberg…",
          "https://codeberg.org/fixture/refs/compare/feature/x",
        ],
        ["git.example.org/fixture/refs.git", "main", null, null],
      ] as const) {
        const forge = repo.replace(/\/.*/, "");
        if (url) commitToMirror(`${forge}/fixture/refs@feature/x`, feature);
        await open(context, "main.auf", repo);
        await allowPlugins(page, []);
        await panel();
        await until(
          (t) =>
            url
              ? t.includes("feature/xWork on feature/x") &&
                t.includes("Go on")
              : t.includes(`BranchesStashes${home}feature/x`),
          `${repo}: the branches`,
        );
        await click("feature/x");
        await at("feature/x");
        if (url) {
          await until(
            (t) => t.includes("v1Go on"),
            `${repo}: the branch's tree`,
          );
          await request(says);
          await page.eval(catching);
          await click(says);
          await opened(url);
        } else {
          await until(
            (t) => t.includes("can't read a plain git server's history"),
            `${repo}: what it can't say`,
          );
          await request(null);
        }
      }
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

      // Axioms, from the bar: given, each joined by a dotted edge to the
      // proofs citing it. An axiom's neighborhood is what rests on it:
      // dne's, the classical theorems.
      await page.clickInFrame(frame, "button.toggle.axioms");
      const axioms = async () =>
        (
          await page.inFrames<[number, number] | null>(() =>
            document.querySelector("svg.canvas")
              ? [
                  document.querySelectorAll(".node.s-given").length,
                  document.querySelectorAll(".edge.axiom").length,
                ]
              : null,
          )
        ).find((a) => a !== null);
      for (const start = Date.now(); ; ) {
        const [given, cited] = (await axioms()) ?? [0, 0];
        if (given === 26 && cited > 0) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `Timed out waiting for the axioms: ${given}, ${cited}`,
          );
        await Bun.sleep(100);
      }
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-axioms.png`,
      );
      await page.inFrames(() => {
        const g = document.querySelector('.node[data-id="logic.mm0#dne"]');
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
      const classical = await waitForBlueprint(
        page,
        (s) => "dne" in s && "drinker" in s && !("add_comm" in s),
        "dne's neighborhood",
      );
      expect(
        ["lem", "peirce", "not_and", "not_all"].every((n) => n in classical),
        `dne's neighborhood: ${Object.keys(classical)}`,
      );
      await page.screenshot(
        `${import.meta.dir}/out/${context.browser}/blueprint-axiom-neighborhood.png`,
      );
      await page.clickInFrame(frame, "button.toggle.axioms");
      await page.clickInFrame(frame, ".switch button:nth-child(1)");
      await waitForBlueprint(
        page,
        (s) => Object.keys(s).length === 59,
        "every theorem again, without the axioms",
      );

      // Side by side: the editor and the view both on screen; a theorem
      // clicked in the view shows its statement in the editor, the view
      // staying, and the caret there marks it in the view.
      await page.click({ selector: "#plugin-view [data-action=split-view]" });
      await page.waitFor(
        "getComputedStyle(document.querySelector('.main')).display !== 'none' && !document.querySelector('#plugin-view').hidden",
        "the editor and the view side by side",
      );
      await dragDivider(page, "#plugin-view", -60);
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
  {
    // In the pseudolocale every message is accented and lengthened, so
    // what's still plain English on screen wasn't translated: Carnap's
    // check. The messages looked for are those with no placeholders and a
    // space or twelve letters, which plain text can't contain by chance.
    name: "pseudolocale",
    async run(context) {
      const { page } = context;
      const { messages } = await import("../../src/locales/en/messages");
      const searchable = Object.keys(messages).filter(
        (id) => !id.includes("{") && (id.includes(" ") || id.length >= 12),
      );
      await useLanguage(context, "en-XA");
      await open(context);
      expect(
        (await page.eval<string>("document.documentElement.lang")) ===
          "en-XA",
        "the page in the pseudolocale",
      );
      const residue: string[] = [];
      const look = async (where: string) => {
        const shown = await page.eval<string>(`(() => {
          const parts = [document.body.innerText];
          for (const e of document.querySelectorAll("[title], [aria-label], [placeholder]"))
            parts.push(e.getAttribute("title") ?? "", e.getAttribute("aria-label") ?? "", e.getAttribute("placeholder") ?? "");
          return parts.join("\\n");
        })()`);
        for (const id of searchable)
          if (shown.includes(id)) residue.push(`${where}: ${id}`);
      };
      await look("the workbench");
      await page.press("k", "ctrl");
      await page.waitFor(
        "!document.querySelector('#palette').hidden",
        "the palette",
      );
      await look("the palette");
      await page.press("Escape");
      await page.press(",", "ctrl");
      await page.waitFor(
        "document.querySelector('#settings').open",
        "the settings",
      );
      await look("the settings");
      await page.press("Escape");
      expect(
        residue.length === 0,
        `English left in the pseudolocale:\n${residue.join("\n")}`,
      );
    },
  },
  {
    // Chosen in Settings, German: Vienna's own words, from its catalog,
    // and the engine's diagnostics, in its own German.
    name: "german",
    async run(context) {
      const { page } = context;
      const { messages } = await import("../../src/locales/de/messages");
      const { setupI18n } = await import("@lingui/core");
      const de = setupI18n({ locale: "de", messages: { de: messages } });
      await useLanguage(context, "de");
      await open(context);
      expect(
        (await page.eval<string>("document.documentElement.lang")) === "de",
        "the page in German",
      );
      const search = await page.eval<string>(
        "document.querySelector('#search .placeholder').textContent",
      );
      const wanted = de.t("Go to a theorem, file or command");
      expect(
        search === wanted && wanted !== "Go to a theorem, file or command",
        `the search box in German: ${search}`,
      );
      // An error, in the engine's German.
      await page.caret("lq", 2);
      await page.press("End");
      await page.type(" junk");
      await page.waitFor(
        "document.querySelector('.cm-lintRange-error')",
        "an error",
      );
      await page.hover({ selector: ".cm-lintRange-error" });
      await page.waitFor(
        "/erwartet/.test(document.querySelector('.cm-tooltip')?.textContent ?? '')",
        "the engine's diagnostic, in German",
      );
    },
  },
  {
    // The plugins in German too: the view's name from its plugin.json's
    // translations (which the builder fills from its catalogs), its own
    // words from its catalogs, in its frame, told the language.
    name: "german-plugins",
    async run(context) {
      const { page } = context;
      const { setupI18n } = await import("@lingui/core");
      const german = async (path: string) =>
        setupI18n({
          locale: "de",
          messages: { de: (await import(path)).messages },
        });
      const vienna = await german("../../src/locales/de/messages");
      const blueprint = await german(
        "../../plugins/blueprint/locales/de/messages",
      );
      await useLanguage(context, "de");
      await open(context, "logic.auf", "fixture/blueprint");
      await allowPlugins(page, []);
      const title = blueprint.t("Blueprint");
      expect(title !== "Blueprint", "the Blueprint's name has German");
      await showView(page, vienna.t("Show {title}", { title }));
      await page.waitFor(
        `document.querySelector('#plugin-view .view-title')?.textContent === ${JSON.stringify(title)}`,
        "the view's title, in German",
      );
      const theorems = blueprint.t("Theorems");
      for (const start = Date.now(); ; ) {
        const shown = await page.frameText(".switch button");
        const lang = await page.inFrames<string>(
          "document.documentElement.lang",
        );
        if (shown === theorems && lang.includes("de")) break;
        if (Date.now() - start > 20_000)
          throw new Error(
            `The view's words weren't German: ${shown} (lang ${lang.join(", ")})`,
          );
        await Bun.sleep(100);
      }
    },
  },
];
