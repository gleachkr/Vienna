# Network fixture

A repository whose plugin (plugin/, served from the repository itself,
plain JavaScript) tries to reach two hosts, one its plugin.json declares
and one it doesn't, every way a page or a worker can, for the
plugin-network scenario: from its worker (worker.js), then from its view
(view.js). The hosts are the end-to-end tests' own (tests/e2e/hosts.ts),
which note what reaches them; the tests write their addresses into
plugin.json's `network` and, as settings, into vienna.toml.
