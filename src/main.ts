import "./fonts.css";
import "./style.css";
import { App, FRESH_KEY } from "./app";
import {
  account,
  beginSignIn,
  completeSignIn,
  forgeName,
  signInTarget,
} from "./forge/auth";
import { configure, type ViennaConfig } from "./forge/config";
import {
  canWriteFolders,
  copyFiles,
  folderId,
  folderSource,
  folderText,
  NeedsPermission,
  pickFolder,
  rememberHandle,
} from "./forge/folder";
import { ForgeError, useMirror } from "./forge/http";
import { installUrl, remoteSource, type Source } from "./forge/source";
import { formatRepoSpec, parseRepoSpec } from "./forge/spec";
import { i18n, startI18n } from "./i18n";
import { modKey } from "./i18n/keys";
import { resolveLocale } from "./i18n/locales";
import { fullPath, go, hashFor, routeOf } from "./route";
import { applyTheme, getSettings, onSettingsChange } from "./settings";
import { forgetRepo, recentRepos } from "./store";
import { messageOf } from "./text";
import { credentialsForm } from "./ui/credentials";
import { translatePage } from "./ui/page-text";
import { SettingsDialog } from "./ui/settings-dialog";

const $ = <T extends HTMLElement>(selector: string) =>
  document.querySelector(selector) as T;

// The person's language, before anything is said in it.
const language = getSettings().language;
await startI18n(resolveLocale(language));
translatePage();

applyTheme();
onSettingsChange(applyTheme);
const settingsDialog = new SettingsDialog(
  $("#settings") as HTMLDialogElement,
);
document.addEventListener("keydown", (event) => {
  // Not over another dialog (committing, say).
  if (document.querySelector("dialog:modal")) return;
  if ((event.metaKey || event.ctrlKey) && event.key === ",") {
    event.preventDefault();
    settingsDialog.open();
  }
});

const EXAMPLES = [
  { spec: "gleachkr/Vienna/examples/arithmetic" },
  { spec: "gleachkr/Lean0/spec" },
];

/** Something to do about an error: sign in, or allow a folder. */
interface Remedy {
  label: string;
  run: () => void | Promise<void>;
}

/**
 * The welcome page; after a failed open, with the error, what might help,
 * and what was being opened, in the box to correct or try again.
 */
function showWelcome(
  error?: string,
  remedies: Remedy[] = [],
  tried?: string,
): void {
  $("#workbench").hidden = true;
  const welcome = $("#welcome");
  welcome.hidden = false;
  const form = $("#open-form") as HTMLFormElement;
  const input = $("#open-input") as HTMLInputElement;
  if (tried && !folderId(tried)) input.value = tried;
  const message = $("#open-error");
  message.replaceChildren(error ?? "");
  for (const remedy of remedies) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "remedy";
    button.textContent = remedy.label;
    button.addEventListener("click", () => void remedy.run());
    message.append(" ", button);
  }
  message.hidden = !error;
  if (remedies.length)
    setTimeout(() => message.querySelector("button")?.focus());

  // Only where the browser can open a folder read-write (Chromium); the
  // palette's "Open folder…" still takes a copy elsewhere.
  $("#local-block").hidden = !canWriteFolders();
  const folderButton = $("#open-folder") as HTMLButtonElement;
  folderButton.onclick = async () => {
    try {
      const id = await pickFolder();
      if (id) go(hashFor(folderText(id)));
    } catch (error) {
      message.textContent = messageOf(error);
      message.hidden = false;
    }
  };

  const recent = recentRepos();
  const fill = (
    list: HTMLElement,
    items: Array<{ spec: string; label?: string }>,
  ) => {
    list.replaceChildren(
      ...items.map(({ spec, label }) => {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = hashFor(spec);
        a.textContent = label ?? spec;
        // The address may already be this one (after it failed to open):
        // following the link would change nothing, so open it again.
        a.addEventListener("click", (event) => {
          if (event.button || event.metaKey || event.ctrlKey) return;
          event.preventDefault();
          go(hashFor(spec));
        });
        li.append(a);
        return li;
      }),
    );
  };
  $("#recent-block").hidden = recent.length === 0;
  fill($("#recent-list"), recent);
  fill($("#example-list"), EXAMPLES);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const spec = parseRepoSpec(input.value);
    if (!spec) {
      message.textContent = i18n.t(
        "Enter a repository as owner/name (on GitHub), or paste its URL.",
      );
      message.hidden = false;
      input.focus();
      return;
    }
    go(hashFor(formatRepoSpec(spec)));
  });
  input.focus();
}

/**
 * The dev server can stand in for forges with local checkouts (see
 * scripts/mirror.ts), and set up signing in for tests. Only asked when
 * served from this machine.
 */
async function configureFromDevServer(): Promise<void> {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname))
    return;
  try {
    const response = await fetch(
      new URL("__vienna/config.json", document.baseURI),
    );
    if (!response.ok) return;
    const config = await response.json();
    const absolute = (path: string) =>
      new URL(path, location.origin).href.replace(/\/$/, "");
    if (typeof config.mirror === "string") useMirror(absolute(config.mirror));
    if (config.auth && typeof config.auth === "object") {
      const auth = config.auth as Partial<ViennaConfig>;
      configure({
        ...auth,
        ...(auth.proxy ? { proxy: absolute(auth.proxy) } : {}),
      });
    }
  } catch {
    // Not the dev server, or no mirror: talk to the forges.
  }
}

async function start(): Promise<void> {
  await configureFromDevServer();
  const params = new URLSearchParams(location.search);
  const signIn = await completeSignIn(params);
  if (signIn) {
    if (signIn.error) {
      try {
        sessionStorage.setItem(SIGN_IN_ERROR_KEY, signIn.error);
      } catch {
        // The error is lost; the page still returns to where it was.
      }
    }
    location.replace(signIn.returnTo);
    return;
  }
  let signInError: string | null = null;
  try {
    signInError = sessionStorage.getItem(SIGN_IN_ERROR_KEY);
    sessionStorage.removeItem(SIGN_IN_ERROR_KEY);
  } catch {
    // Nothing to report.
  }
  // An address from before hash routing: ?repo=…&file=…, the file a full
  // path. It opens as it did, and the page's address is rewritten.
  const legacy = params.get("repo");
  const legacyFile = params.get("file") ?? undefined;
  if (legacy)
    history.replaceState(null, "", `${location.pathname}${hashFor(legacy)}`);
  const route = legacy ? { repo: legacy } : routeOf(location.hash);
  // Another place typed or chosen (Back, Forward, a link): open it fresh,
  // once the edits typed here are kept.
  let flush = async () => {};
  addEventListener("hashchange", () => {
    void flush().finally(() => location.reload());
  });
  // Another language: Vienna again, in it, once the edits are kept; and
  // once the settings are closed, not at each choice the arrow keys pass.
  const settings = $("#settings") as HTMLDialogElement;
  const relocalize = () => {
    const now = getSettings().language;
    if (!settings.open && resolveLocale(now) !== resolveLocale(language))
      void flush().finally(() => location.reload());
  };
  onSettingsChange(relocalize);
  settings.addEventListener("close", relocalize);
  if (!route) {
    showWelcome(signInError ?? undefined);
    return;
  }
  const repo = route.repo;
  let source: Source;
  try {
    source = await sourceFor(repo);
  } catch (error) {
    failed(repo, error);
    return;
  }
  $("#welcome").hidden = true;
  $("#workbench").hidden = false;
  $("#search-key").textContent = `${modKey()}K`;
  const app = new App({
    repo: $("#repo-name"),
    ref: $("#repo-ref"),
    search: $("#search") as HTMLButtonElement,
    files: $("#files"),
    editor: $("#editor"),
    notice: $("#notice"),
    status: $("#status"),
    palette: $("#palette"),
    workbench: $("#workbench"),
    filesToggle: $("#files-toggle") as HTMLButtonElement,
    outline: $("#outline"),
    outlineToggle: $("#outline-toggle") as HTMLButtonElement,
    outlineList: $("#outline-list"),
    panel: $("#plugin-panel"),
    view: $("#plugin-view"),
    openSettings: () => settingsDialog.open(),
  });
  settingsDialog.setPlugins(() => app.pluginSettings());
  flush = () => app.flushSaves();
  try {
    let fresh = false;
    try {
      fresh = sessionStorage.getItem(FRESH_KEY) === "1";
      sessionStorage.removeItem(FRESH_KEY);
    } catch {
      // No session storage: use saved listings as usual.
    }
    const file = (folder: string | undefined) =>
      legacyFile ?? (route.file ? fullPath(folder, route.file) : undefined);
    await app.open(source, file, { fresh });
    if (signInError) app.say(signInError);
  } catch (error) {
    failed(repo, error);
  }
}

const SIGN_IN_ERROR_KEY = "vienna:sign-in-error";

/** Ask for a git server's user name and password, under the error. */
function askCredentials(host: string): void {
  const form = credentialsForm(host, () => location.reload());
  $("#open-form").after(form);
  form.scrollIntoView({ block: "nearest" });
  form.querySelector("input")?.focus();
}

async function sourceFor(repo: string): Promise<Source> {
  const folder = folderId(repo);
  if (folder) return folderSource(folder);
  const spec = parseRepoSpec(repo);
  if (!spec) {
    throw new ForgeError(
      i18n.t("“{repo}” doesn't look like a repository.", { repo }),
    );
  }
  return remoteSource(spec);
}

/** Back to the welcome screen, saying what went wrong and what might help. */
function failed(repo: string, error: unknown): void {
  if (error instanceof NeedsPermission) {
    showWelcome(error.message, [
      {
        label: i18n.t(
          "Open {folder}",
          { folder: error.folder },
          {
            comment: "Button: lets Vienna open the folder again.",
          },
        ),
        run: async () => {
          if (await error.grant()) location.reload();
        },
      },
    ]);
    return;
  }
  console.error(error);
  if (!(error instanceof ForgeError)) {
    showWelcome(
      i18n.t("Something went wrong opening {repo}: {reason}", {
        repo,
        reason: messageOf(error),
      }),
      [],
      repo,
    );
    return;
  }
  // A folder this browser no longer has: off the Recent list.
  if (folderId(repo) && error.kind === "not-found") forgetRepo(repo);
  if (error.credentials && error.host) {
    showWelcome(error.message, [], repo);
    askCredentials(error.host);
    return;
  }
  const remedies: Remedy[] = [];
  const host = error.host;
  const needsAccount =
    error.kind === "not-found" ||
    error.kind === "unauthorized" ||
    error.kind === "rate-limit";
  if (host && needsAccount && signInTarget(host)) {
    if (!account(host) || error.kind === "unauthorized") {
      remedies.push({
        label: i18n.t("Sign in to {forge}", { forge: forgeName(host) }),
        run: () => beginSignIn(host),
      });
    }
    const install = installUrl(host);
    if (install && account(host) && error.kind === "not-found") {
      remedies.push({
        label: i18n.t("Give Vienna access to a repository"),
        run: () => location.assign(install),
      });
    }
  }
  showWelcome(error.message, remedies, repo);
}

// The end-to-end tests can't click through a folder picker, so pages served
// from this machine let them hand Vienna a folder directly.
if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  Object.assign(window, { viennaTest: { rememberHandle, copyFiles } });
}

void start();
