A repository whose plugin (plugin/, served from the repository itself)
pins a WebAssembly module by its hash: Vienna fetches and checks it, and
the plugin's worker compiles it. The end-to-end tests write vienna.toml.
