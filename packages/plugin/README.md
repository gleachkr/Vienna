# @aufbau/vienna-plugin

Writing a plugin for [Vienna](https://grahamlk.me/Vienna/), the browser
IDE for Aufbau. This package has the plugin's side of the contract as
types, and a reference builder. You don't need either: any tooling will
do that produces what Vienna loads.

**Unstable.** This is API version 1, Vienna's v0. It will change, and
Vienna refuses a plugin written for another version, saying which.

## What Vienna loads

A repository names its plugins in `vienna.toml`, by URL, or by a folder
of its own:

```toml
[plugins.typst]
url = "https://example.org/vienna-typst/"

[plugins.ours]
path = ".vienna/plugins/ours"
```

Vienna fetches `plugin.json` there (or the URL itself, if it names a
`.json` file), then every file it names, relative to it.

A `path` is relative to `vienna.toml`, and stays inside its folder. Keep
such plugins under `.vienna/`: their files aren't shown in the file list
(those under any other dot folder can't be read). Commit what Vienna
loads, not its source: Vienna builds nothing. It reads the files as it
does the proofs, signed in as the person is, so a private repository's
plugins work. In a folder open from this computer, reload the page to run
a plugin's new code. What such a plugin keeps (`cache`) is for that
repository alone.

The files, wherever they are:

- **`plugin.json`**: see `PluginJson` in `src/plugin-json.ts`. Vienna asks
  the person before running a plugin, saying what it sees, what hosts it
  reaches, what it downloads, and what it may do. It asks again whenever
  `plugin.json` or a script changes.
- **A classic script for the worker (`main`), and one for each panel and
  view.** Each must be one file with no `import` and no `import.meta`,
  because it starts from a blob: URL inside an opaque-origin sandbox. It
  can't fetch its own files, and it can reach only the hosts that
  `network` lists (over HTTPS; not by WebSocket). A panel or view has
  WebRTC, which Vienna can't hold to that list, and says so when it asks.
- **Resources**, each pinned in `plugin.json` by SHA-256 (and, please,
  size). Vienna fetches them once, checks them, keeps them in the
  browser, and hands them over as `vienna.resource(url)`. They are for
  anything too large to bundle, such as a compiler's WebAssembly. A
  resource may come from anywhere, or from beside `plugin.json` by a
  relative URL.

## What it is given

The worker is a **language server**. Vienna is the LSP client, speaking
JSON-RPC strings through the worker's `postMessage` and `onmessage`.
Diagnostics, code actions, commands, hover, completion, semantic tokens
and the rest are plain LSP, declared in the plugin's capabilities. The
rest is under `vienna/` (`src/protocol.ts`):

- **Requests the plugin may send** (`Requests`):
  - `vienna/readFile` and `vienna/listFiles`, for the repository files
    it sees (its `files` globs);
  - `vienna/saveFile`, a download for the person;
  - `vienna/cache/get` and `vienna/cache/put`, with the `cache`
    permission;
  - `vienna/git/…`, with the `git` permission: below.
- **Notifications Vienna sends** (`FromVienna`):
  - the caret, while one of its panels or views is open;
  - Aufbau's diagnostics, if it asks with capability
    `experimental.vienna.diagnostics`;
  - panels and views opened and closed, and their messages.
- **Notifications the plugin sends** (`ToVienna`): messages to its open
  panels and views; and `vienna/failed`, that it's broken (its
  WebAssembly crashed, say), for Vienna to offer to restart it, as it
  does a worker that stops on an error.

A command that may take a while can say so. `workspace/executeCommand`
comes with LSP's `workDoneToken`; send `$/progress` with that token and
the status line shows it, after the plugin's name:

```ts
send({ method: "$/progress", params: { token, value: {
  kind: "begin", title: "Exporting PDF…" } } });
```

A `report` changes its `message` or `percentage`; a `begin` with a
percentage fills the meter as it goes. It's gone at `end`, or when the
command is answered. A command has ten minutes. Vienna makes no tokens
but these (no `window/workDoneProgress/create`).

With the `git` permission a plugin gets about the repository: `head`
(what's open), `refs` and `log`; `open`, which goes to a branch, tag or
commit; `stash/list`, `push`, `pop` and `drop`; and `mergeRequest`, which
opens the forge's page for a pull or merge request in a new tab. Vienna
does each itself, so the plugin never has a token. It can't commit: that's
Vienna's, to the branch open. A stash is a branch's edits set aside in
this browser, not one of git's. `vienna/git/didChange` says to ask for
`head` again. What moves the person or their edits is refused unless a
panel or view of the plugin's is open, or a command of its runs. Opening a
ref, stashing and unstashing open the page afresh, and the plugin's panel
with it.

`initialize` carries LSP's `locale`: the person's language (`en`, `de`,
or the `en-XA` pseudolocale), for a plugin with translations of its own.
A frame's `vienna.layout` says whether it's beside the editor (`split`)
or in a window of its own (`detached`).

The globals, `vienna`, differ between the worker and a frame (a panel or
view). So declare the one you need:

```ts
import type { WorkerVienna } from "@aufbau/vienna-plugin";
declare const vienna: WorkerVienna;

import type { FrameVienna } from "@aufbau/vienna-plugin";
declare const vienna: FrameVienna<ToView, FromView>;
```

## Building

The reference builder is Bun's:

```sh
bunx vienna-plugin build [dir] [out] [--no-minify]
```

From the `plugin.json` in `dir`, it writes the plugin to `out`:

- each named script `x.js`, bundled from `x.ts` into a classic script;
- the resources named by relative URL, each checked against its pinned
  hash;
- `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.md`, if the plugin has
  them;
- plugin.json, with `translations` filled from its catalogs, if it has
  any (see "Translating").

A script may `import source from "./y.ts?worker"` to get `y.ts` bundled,
as text, for a worker it starts from a blob: URL. Only the script itself
may do this, not a module it imports.

With Nix, Vienna's flake exports the same build:

```nix
{
  inputs.vienna.url = "github:gleachkr/Vienna";
  inputs.nixpkgs.follows = "vienna/nixpkgs";
  outputs = { vienna, nixpkgs, ... }: {
    packages.x86_64-linux.default = vienna.lib.buildPlugin {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      pname = "my-plugin";
      src = ./.;
      # The plugin's npm dependencies, fetched by its bun.lock: a hash Nix
      # reports on the first build. Leave it out if there are none.
      depsHash = "sha256-…";
    };
  };
}
```

`nix build` then gives the folder to serve. The build puts this package,
and `@aufbau/vienna-project` (reading an Aufbau project: proof blocks,
Aufbau's marks, theories, the theorem graph), in the plugin's
`node_modules`, from Vienna's source: they aren't on npm, so the plugin's
`package.json` doesn't name them. Outside Nix, copy them there from the
same commit of Vienna (vienna-typst's `scripts/vienna.ts` does).

## Translating

A plugin may speak the person's language (`initialize`'s `locale` in
the worker, `vienna.locale` in a frame), with any tools. Vienna's own
plugins use Lingui, as Vienna does, and this package makes that the
short way:

- **Its words:** `@aufbau/vienna-plugin/i18n` gives `pluginI18n(catalogs,
  locale)`, a Lingui translator over the plugin's compiled catalogs
  (`lingui compile`, `.ts`, bundled with it). Name it `i18n` and write
  `i18n.t("English text", { values })`: the English is the message's id.
  A worker makes it first and, on `initialize`,
  `i18n.activate(localeFor(catalogs, params.locale))`.
- **Its plugin.json's words:** its name, panels' and views' titles, and
  settings' titles, descriptions and choices, which Vienna shows before
  the plugin runs, go in plugin.json's `translations`, by language, each
  keyed by the English: `{ "de": { "Blueprint": "Blaupause" } }`. List
  `@aufbau/vienna-plugin/lingui`'s `pluginJsonExtractor` beside Lingui's
  own (`extractors` in `lingui.config.ts`) and they're extracted with
  the rest; the builder then fills `translations` from the compiled
  catalogs in `locales/<language>/messages.ts`, keeping any written in
  plugin.json over them.

Vienna's `lingui.config.ts` and `plugins/*/i18n.ts` are worked examples.

## Testing in Vienna

Vienna's end-to-end runner takes another repository's scenarios:

```sh
bun <vienna>/tests/e2e/run.ts --with tests/e2e/suite.ts [--site] …
```

The module's default export is a `Suite` (Vienna's
`tests/e2e/helpers.ts`, with the steps its own scenarios share): its
scenarios, and its fixture repositories, served as `fixture/<name>`.
`tests/e2e/plugin-fixture.ts` builds a plugin into one, its pinned
resources beside it.

## Licence

Apache 2.0.
