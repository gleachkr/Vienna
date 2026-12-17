// The runner's throwaway directories: the browsers' profiles, and its git
// fixtures. Each records the runner that made it, so a later run can tell
// one left behind by a run that was killed (whose browser, adopted by
// init, may still be running) from one a run going on beside it is using.

import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREFIX = /^vienna-(chromium|firefox|git)-[A-Za-z0-9]{6}$/;
const OWNER = "vienna-runner.pid";

/** A new directory for `kind` (a browser's name, or `git`), owned by this process. */
export async function makeTemp(kind: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `vienna-${kind}-`));
  writeFileSync(join(dir, OWNER), String(process.pid));
  return dir;
}

interface Running {
  pid: number;
  args: string;
}

function running(): Running[] {
  const ps = Bun.spawnSync(["ps", "-eo", "pid=,args="]);
  return ps.stdout
    .toString()
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), args: m[2] ?? "" }))
    .filter((p) => p.pid !== process.pid);
}

/** The processes whose command line names `dir`: the browser and its helpers. */
const using = (dir: string) => running().filter((p) => p.args.includes(dir));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function kill(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // Gone already.
    }
  }
}

/**
 * Remove a profile once nothing uses it. A browser's helpers (Chromium's
 * network service, say) can outlive it by a moment and write into the
 * profile on their way out, which would bring a removed directory back;
 * any still there after `grace` ms are killed.
 */
export async function removeProfile(
  dir: string,
  grace = 3000,
): Promise<void> {
  const until = Date.now() + grace;
  let left = using(dir);
  while (left.length && Date.now() < until) {
    await Bun.sleep(50);
    left = using(dir);
  }
  if (left.length) {
    kill(
      left.map((p) => p.pid),
      "SIGKILL",
    );
    await Bun.sleep(100);
  }
  rmSync(dir, { recursive: true, force: true });
}

const ownerOf = (dir: string): number | null => {
  try {
    const pid = Number(readFileSync(join(dir, OWNER), "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

/**
 * Clear up after runs that ended without closing their browsers: kill any
 * browser still on such a profile, and remove the profile. A profile whose
 * runner is alive is left alone; one with no record of its runner (an
 * older run's) is removed only if nothing uses it. Returns what it did.
 */
export async function sweepProfiles(): Promise<{
  killed: number;
  removed: number;
}> {
  let killed = 0;
  let removed = 0;
  // Profiles anywhere a browser still runs on one (a run under another
  // TMPDIR, such as `nix develop`'s, included), and in this TMPDIR.
  const dirs = new Set<string>();
  for (const p of running()) {
    for (const m of p.args.matchAll(
      /(\/\S*\/vienna-(?:chromium|firefox)-[A-Za-z0-9]{6})(?=[\s/]|$)/g,
    ))
      if (m[1]) dirs.add(m[1]);
  }
  for (const name of readdirSync(tmpdir()))
    if (PREFIX.test(name)) dirs.add(join(tmpdir(), name));
  for (const dir of dirs) {
    const owner = ownerOf(dir);
    if (owner === process.pid || (owner !== null && alive(owner))) continue;
    const left = using(dir);
    if (left.length) {
      if (owner === null) continue;
      kill(
        left.map((p) => p.pid),
        "SIGKILL",
      );
      killed += left.length;
      await Bun.sleep(100);
    }
    rmSync(dir, { recursive: true, force: true });
    removed++;
  }
  return { killed, removed };
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, Bun.sleep(ms).then(() => undefined)]);

/**
 * Close a browser and remove its profile: ask it to quit (`ask`, over its
 * own protocol), so it shuts its helpers down and writes what it writes
 * first; kill it if it hasn't gone in a few seconds.
 */
export async function shutDown(
  child: ReturnType<typeof Bun.spawn>,
  profile: string,
  ask: () => Promise<unknown>,
): Promise<void> {
  await within(
    ask().catch(() => {}),
    2000,
  );
  if ((await within(child.exited, 3000)) === undefined) {
    child.kill("SIGKILL");
    await child.exited;
  }
  await removeProfile(profile);
}
