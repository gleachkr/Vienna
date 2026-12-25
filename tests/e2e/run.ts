// End-to-end tests: `bun run e2e`.
//
// Starts the dev server with a mirror serving each tests/fixtures/<name> as
// the repository fixture/<name> (no network, no rate limit), and drives each
// available browser (headless Chromium and Firefox) through every scenario,
// each in a fresh browser context. A screenshot of each scenario's end lands
// in tests/e2e/out/<browser>/.
//
//   bun run e2e                          every scenario, every browser found
//   bun run e2e palette settings         just those scenarios
//   bun run e2e --browser firefox        just one browser
//   bun run e2e --site                   against the production build, served
//                                        under /Vienna/ as GitHub Pages does
//   bun run e2e --with <module>          another repository's scenarios (a
//                                        plugin's): helpers.ts, Suite
//
// Browsers are found on the PATH, or named by CHROME and FIREFOX. Naming a
// browser with --browser makes a missing one an error rather than a skip.

import { cp, mkdir, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseMirrors, resetMirrorCommits } from "../../scripts/mirror";
import { startServer } from "../../scripts/server";
import { Chromium, chromiumBinary } from "./chromium";
import { Firefox, firefoxBinary } from "./firefox";
import { type Suite, Unexplained } from "./helpers";
import { type Host, startHosts } from "./hosts";
import type { Browser } from "./page";
import { makeTemp, sweepProfiles } from "./profiles";
import { type Context, scenarios } from "./scenarios";

const BROWSERS = {
  chromium: {
    binary: chromiumBinary,
    variable: "CHROME",
    launch: (b: string) => Chromium.launch(b),
  },
  firefox: {
    binary: firefoxBinary,
    variable: "FIREFOX",
    launch: (b: string) => Firefox.launch(b),
  },
} as const;
type BrowserName = keyof typeof BROWSERS;

const args = process.argv.slice(2);
const wanted: BrowserName[] = [];
const only = new Set<string>();
let site = false;
let suitePath: string | null = null;
for (let i = 0; i < args.length; i++) {
  const arg = args[i] as string;
  if (arg === "--site") site = true;
  else if (arg === "--with" || arg.startsWith("--with=")) {
    suitePath = resolve(
      arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : (args[++i] ?? ""),
    );
  } else if (arg === "--browser" || arg.startsWith("--browser=")) {
    const value = arg.includes("=")
      ? arg.slice(arg.indexOf("=") + 1)
      : (args[++i] ?? "");
    for (const name of value.split(",")) {
      if (!(name in BROWSERS)) {
        console.error(
          `Unknown browser "${name}". Choose from ${Object.keys(BROWSERS).join(", ")}.`,
        );
        process.exit(2);
      }
      wanted.push(name as BrowserName);
    }
  } else only.add(arg);
}

// Vienna's scripts (the server, the build) read paths from its root.
process.chdir(resolve(import.meta.dir, "../.."));

const suite: Suite | null = suitePath
  ? (await import(suitePath)).default
  : null;
const chosen = (suite?.scenarios ?? scenarios).filter(
  (s) => !only.size || only.has(s.name),
);
if (only.size && !chosen.length) {
  console.error(`No scenario named ${[...only].join(", ")}.`);
  process.exit(2);
}
/** Where screenshots go: out/ beside the scenarios. */
const outDir = resolve(
  suitePath ? dirname(suitePath) : import.meta.dir,
  "out",
);
const names = wanted.length
  ? wanted
  : (Object.keys(BROWSERS) as BrowserName[]);

// Browsers a killed run left running, and their profiles.
const swept = await sweepProfiles();
if (swept.removed) {
  console.log(
    `Cleared ${swept.removed} profile${swept.removed === 1 ? "" : "s"} left by earlier runs${swept.killed ? `, stopping ${swept.killed} browser process${swept.killed === 1 ? "" : "es"}` : ""}.`,
  );
}

// Interrupted (Ctrl-C, or a timeout's SIGTERM): close the browser first,
// so it isn't left running with its profile. The handler stays: `timeout`
// signals the runner and then its whole process group, so a second signal
// can come while the first is being handled, and without a handler it
// would end the runner halfway through.
let current: Browser | null = null;
let scratch: string | null = null;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await current?.close().catch(() => {});
    if (scratch) await rm(scratch, { recursive: true, force: true });
    process.exit(
      128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const)[signal],
    );
  });
}

const SITE_BASE = "/Vienna/";
if (site) {
  const build = Bun.spawnSync(["bun", "scripts/build.ts"], {
    cwd: resolve(import.meta.dir, "../.."),
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) process.exit(1);
}

const control = { apiRequests: 0, refuseApi: false, truncate: false };
// One fixture served as a plain git repository: git's protocol serves what
// is committed, so commit a copy.
/** A git repository holding tests/fixtures/multi, in one commit on main. */
async function gitRepository(dir: string): Promise<string> {
  await rm(dir, { recursive: true, force: true });
  await cp(resolve(import.meta.dir, "../fixtures/multi"), dir, {
    recursive: true,
  });
  for (const command of [
    ["git", "init", "-q", "-b", "main"],
    // Pushes to the checked-out branch update the files too.
    ["git", "config", "receive.denyCurrentBranch", "updateInstead"],
    ["git", "add", "."],
    [
      "git",
      "-c",
      "user.name=Vienna",
      "-c",
      "user.email=vienna@example.invalid",
      "commit",
      "-q",
      "-m",
      "fixture",
    ],
  ]) {
    Bun.spawnSync(command, { cwd: dir });
  }
  return dir;
}
const temp = await makeTemp("git");
scratch = temp;
const gitFixture = await gitRepository(resolve(temp, "multi"));
// A branch whose name has slashes, and even GitLab's marker, in it.
Bun.spawnSync(["git", "branch", "feature/-/x"], { cwd: gitFixture });
// Commits go here, and to the mirror's memory for the forges; both are
// put back before each scenario.
const commitRepo = await gitRepository(resolve(temp, "commit"));
// A repository with no proof files in it yet.
const emptyRepo = resolve(temp, "empty");
await mkdir(emptyRepo, { recursive: true });
await Bun.write(resolve(emptyRepo, "README.md"), "Nothing to prove yet.\n");
// A repository whose vienna.toml names Vienna's citations plugin, at this
// server's address: written once the server is up.
const pluginRepo = resolve(temp, "plugins");
await cp(resolve(import.meta.dir, "../fixtures/plugins"), pluginRepo, {
  recursive: true,
});
// And one naming the Fitch plugin, over forallx: Calgary.
const fitchRepo = resolve(temp, "fitch");
await cp(resolve(import.meta.dir, "../fixtures/fitch"), fitchRepo, {
  recursive: true,
});
// And one naming the Blueprint plugin, over the arithmetic demo.
const blueprintRepo = resolve(temp, "blueprint");
await cp(
  resolve(import.meta.dir, "../../examples/arithmetic"),
  blueprintRepo,
  {
    recursive: true,
  },
);
// And one whose own plugin pins a WebAssembly module, served from the
// repository itself.
const wasmRepo = resolve(temp, "wasm");
await cp(resolve(import.meta.dir, "../fixtures/wasm"), wasmRepo, {
  recursive: true,
});
// The same, its plugin named by `path`: read from the repository, on a
// forge or a git server.
const ownRepo = resolve(temp, "own");
await cp(wasmRepo, ownRepo, { recursive: true });
await mkdir(resolve(ownRepo, ".vienna/plugins"), { recursive: true });
await rename(
  resolve(ownRepo, "plugin"),
  resolve(ownRepo, ".vienna/plugins/adder"),
);
await Bun.write(
  resolve(ownRepo, "vienna.toml"),
  '[plugins.adder]\npath = ".vienna/plugins/adder"\n',
);
for (const command of [
  ["init", "-q", "-b", "main"],
  ["add", "."],
  [
    ...["-c", "user.name=Vienna", "-c", "user.email=vienna@example.invalid"],
    ...["commit", "-q", "-m", "fixture"],
  ],
])
  Bun.spawnSync(["git", ...command], { cwd: ownRepo });
// And one naming the Git plugin: committed, for a git server, once the
// server is up and its address written.
const refsRepo = await gitRepository(resolve(temp, "refs"));
// And one whose own plugin declares a file type, `.note`.
const typesRepo = resolve(temp, "types");
await cp(resolve(import.meta.dir, "../fixtures/types"), typesRepo, {
  recursive: true,
});
// And one whose own plugin uses each thing Vienna gives plugins that its
// own plugins don't (tests/fixtures/kit), with a file too large to hand a
// plugin (over 25 MB): written here, not kept in the fixture.
const kitRepo = resolve(temp, "kit");
await cp(resolve(import.meta.dir, "../fixtures/kit"), kitRepo, {
  recursive: true,
});
await Bun.write(
  resolve(kitRepo, "notes/huge.bin"),
  new Uint8Array(26 * 2 ** 20),
);
// And one whose own plugin tries to reach two hosts (hosts.ts), one it
// declares and one it doesn't.
const networkRepo = resolve(temp, "network");
await cp(resolve(import.meta.dir, "../fixtures/network"), networkRepo, {
  recursive: true,
});
const [declared, undeclared] = startHosts(temp, 2) as [Host, Host];
const networkPlugin = Bun.file(resolve(networkRepo, "plugin/plugin.json"));
await networkPlugin.write(
  JSON.stringify({
    ...(await networkPlugin.json()),
    network: [declared.name],
  }),
);
// Another repository's fixtures.
const suiteRepos = suite ? await suite.repositories(temp) : {};
const resetCommits = async () => {
  resetMirrorCommits();
  await gitRepository(commitRepo);
};

const fixture = (name: string) =>
  resolve(import.meta.dir, "../fixtures", name);
const server = await startServer({
  port: 0,
  mirrors: parseMirrors(
    [
      ...["multi", "notation", "reach", "unknowns"].map(
        (name) => `fixture/${name}=${fixture(name)}`,
      ),
      // The demo offered on the welcome screen, as it is in this checkout.
      `demo/arithmetic=${resolve(import.meta.dir, "../../examples/arithmetic")}`,
      // The same project on other forges, and private ones.
      `gitlab.com/fixture/group/multi=${fixture("multi")}`,
      `codeberg.org/fixture/multi=${fixture("multi")}`,
      `git.example.org/fixture/multi.git=${gitFixture}`,
      `fixture/secret=${fixture("multi")}`,
      `gitlab.com/fixture/secret=${fixture("multi")}`,
      `codeberg.org/fixture/secret=${fixture("multi")}`,
      `git.example.org/fixture/secret.git=${gitFixture}`,
      `fixture/commit=${fixture("multi")}`,
      `fixture/empty=${emptyRepo}`,
      `fixture/plugins=${pluginRepo}`,
      `fixture/fitch=${fitchRepo}`,
      `fixture/blueprint=${blueprintRepo}`,
      `fixture/wasm=${wasmRepo}`,
      `fixture/own=${ownRepo}`,
      `gitlab.com/fixture/own=${ownRepo}`,
      `git.example.org/fixture/own.git=${ownRepo}`,
      ...["", "gitlab.com/", "codeberg.org/"].map(
        (host) => `${host}fixture/refs=${refsRepo}`,
      ),
      `git.example.org/fixture/refs.git=${refsRepo}`,
      `fixture/types=${typesRepo}`,
      `fixture/kit=${kitRepo}`,
      `fixture/network=${networkRepo}`,
      ...Object.entries(suiteRepos).map(
        ([name, dir]) => `fixture/${name}=${dir}`,
      ),
      `gitlab.com/fixture/commit=${fixture("multi")}`,
      `codeberg.org/fixture/commit=${fixture("multi")}`,
      `git.example.org/fixture/commit.git=${commitRepo}`,
    ].join(","),
  ),
  mockAuth: true,
  privateRepos: new Set([
    "github.com/fixture/secret",
    "gitlab.com/fixture/secret",
    "codeberg.org/fixture/secret",
    "git.example.org/fixture/secret.git",
  ]),
  control,
  site: site
    ? { dir: resolve(import.meta.dir, "../../dist"), base: SITE_BASE }
    : undefined,
});
const base = new URL(site ? SITE_BASE.slice(1) : "", server.url).href;
/** The forge mirror, at the server's root in either mode (server.ts). */
const forge = (path: string) =>
  new URL(`/__vienna/forge/raw.githubusercontent.com/${path}`, server.url)
    .href;
await Bun.write(
  resolve(pluginRepo, "vienna.toml"),
  `[plugins.citations]\nurl = "${new URL("plugins/citations/", base).href}"\n`,
);
await Bun.write(
  resolve(fitchRepo, "vienna.toml"),
  `[plugins.fitch]\nurl = "${new URL("plugins/fitch/", base).href}"\n`,
);
await Bun.write(
  resolve(refsRepo, "vienna.toml"),
  `[plugins.git]\nurl = "${new URL("plugins/git/", base).href}"\n`,
);
for (const command of [
  ["add", "."],
  [
    ...["-c", "user.name=Vienna", "-c", "user.email=vienna@example.invalid"],
    ...["commit", "-q", "-m", "plugin"],
  ],
  ["branch", "feature/x"],
])
  Bun.spawnSync(["git", ...command], { cwd: refsRepo });
await Bun.write(
  resolve(wasmRepo, "vienna.toml"),
  `[plugins.wasm]\nurl = "${forge("fixture/wasm/main/plugin/")}"\n`,
);
await Bun.write(
  resolve(typesRepo, "vienna.toml"),
  `[plugins.notes]\nurl = "${forge("fixture/types/main/plugin/")}"\n`,
);
await Bun.write(
  resolve(kitRepo, "vienna.toml"),
  `[plugins.kit]\nurl = "${forge("fixture/kit/main/plugin/")}"\nsettings = { greeting = "Hello from vienna.toml" }\n`,
);
await Bun.write(
  resolve(networkRepo, "vienna.toml"),
  `[plugins.network]\nurl = "${forge("fixture/network/main/plugin/")}"\nsettings = { declared = "${declared.url}", undeclared = "${undeclared.url}" }\n`,
);
await Bun.write(
  resolve(blueprintRepo, "vienna.toml"),
  `[plugins.blueprint]\nurl = "${new URL("plugins/blueprint/", base).href}"\n`,
);

await suite?.ready?.(forge);

/**
 * On CI, a scenario that fails is run once more, and said to be flaky if
 * it passes then: a chance failure doesn't hold up a release, nor hide.
 * Not one that's Unexplained.
 */
const RETRY = !!process.env.CI;
let failures = 0;
let flaky = 0;
let runs = 0;
for (const name of names) {
  const spec = BROWSERS[name];
  const binary = spec.binary();
  if (!binary) {
    if (wanted.length) {
      console.error(
        `${name}: not found. Put it on the PATH or set ${spec.variable}.`,
      );
      failures++;
    } else console.log(`${name}: not found, skipped`);
    continue;
  }
  const out = resolve(outDir, site ? `${name}-site` : name);
  await mkdir(out, { recursive: true });
  console.log(`${name}:`);
  let browser: Browser = await spec.launch(binary);
  current = browser;
  /** Whether the last failure may be tried again. */
  let retry = RETRY;
  /** Run a scenario; what went wrong, or null. */
  const attempt = async (
    scenario: (typeof chosen)[number],
    shot: string,
  ): Promise<string | null> => {
    control.apiRequests = 0;
    control.refuseApi = false;
    control.truncate = false;
    const page = await browser.newPage();
    await resetCommits();
    const context: Context = {
      page,
      base,
      control,
      browser: name,
      commitRepo,
      hosts: { declared, undeclared },
    };
    let wrong: string | null = null;
    try {
      await scenario.run(context);
      if (page.errors.length)
        throw new Error(`Page errors:\n${page.errors.join("\n")}`);
    } catch (error) {
      wrong = String(error);
      retry = RETRY && !(error instanceof Unexplained);
    }
    await page
      .screenshot(resolve(out, `${shot}${wrong ? "-failed" : ""}.png`))
      .catch(() => {});
    await page.close().catch(() => {});
    return wrong;
  };
  const indented = (text: string) => text.split("\n").join("\n        ");
  for (const scenario of chosen) {
    runs++;
    for (const shot of [scenario.name, `${scenario.name}-again`])
      await rm(resolve(out, `${shot}-failed.png`), { force: true });
    let started = performance.now();
    const took = () => `${Math.round(performance.now() - started)} ms`;
    const wrong = await attempt(scenario, scenario.name);
    if (!wrong) {
      console.log(`  ok    ${scenario.name} (${took()})`);
      continue;
    }
    if (retry) {
      // In a browser of its own: the last may be what went wrong.
      await browser.close().catch(() => {});
      browser = await spec.launch(binary);
      current = browser;
      started = performance.now();
      const again = await attempt(scenario, `${scenario.name}-again`);
      if (!again) {
        flaky++;
        console.log(
          `  FLAKY ${scenario.name} (passed the second time, ${took()})\n        ${indented(wrong)}`,
        );
        if (process.env.GITHUB_ACTIONS)
          console.log(
            `::warning title=Flaky: ${scenario.name} (${name})::${wrong.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`,
          );
        continue;
      }
    }
    failures++;
    console.log(`  FAIL  ${scenario.name}\n        ${indented(wrong)}`);
  }
  await browser.close();
  current = null;
}

server.stop(true);
declared.stop();
undeclared.stop();
await rm(temp, { recursive: true, force: true });
console.log(
  `\n${runs - failures} passed${flaky ? ` (${flaky} flaky)` : ""}, ${failures} failed. Screenshots in ${outDir}`,
);
process.exit(failures ? 1 : 0);
