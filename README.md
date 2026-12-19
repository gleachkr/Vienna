# Vienna

A browser-based IDE for metamath zero, powered by 
[Aufbau](https://github.com/gleachkr/Aufbau). You can open a repo at most 
forges, make edits, check proofs, and commit your changes directly to the repo.

Ctrl-K opens a command palette with most of the functionality. `\name` provides 
access to autocomplete and unicode symbols.

To develop:

```sh
nix develop
bun install
bun run dev        # http://localhost:5173
bun run validate   # typecheck, unit tests, lint
bun run e2e        # end-to-end tests in headless Chromium and Firefox
bun run build      # static site in dist/
```

For tests:

```sh
bun run e2e                     # every scenario, every browser found
bun run e2e palette settings    # just those scenarios
bun run e2e --browser firefox   # just one browser
bun run e2e --site              # against the production build
bun run e2e --with <module>     # another repository's scenarios
```

Plugins: the contract, types and a reference builder are in
`packages/plugin` (`@aufbau/vienna-plugin`); reading an Aufbau project,
shared by plugins, in `packages/project` (`@aufbau/vienna-project`).
`nix build .#plugins` builds Vienna's own (in `plugins/`); when `bun.lock`
changes, update the hash in `flake.nix` (set it to `pkgs.lib.fakeHash`
and build: Nix says the one it got; left as it was, Nix may reuse what it
has under the old one). A
plugin repository builds with `vienna.lib.buildPlugin` (see
`packages/plugin/README.md`), and may run its end-to-end scenarios with
Vienna's runner (`--with`; `tests/e2e/helpers.ts`, `Suite`). The Typst
and LaTeX plugins live in their own: vienna-typst, vienna-latex.

Licence: Apache 2.0 (`LICENSE`, `NOTICE`). The packages the site and its
plugins bundle keep their own licences, listed in `THIRD-PARTY-NOTICES.md`
(`bun scripts/notices.ts` writes it; a test checks it's current).
