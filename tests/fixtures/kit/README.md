# Kit fixture

A repository whose plugin (plugin/, served from the repository itself,
plain JavaScript) uses each thing Vienna gives plugins that its own
plugins don't, for the plugin-kit scenario: a file type of its own
(`.kit`: `def name`, `use name`) with diagnostics, completion, hover
(registered once it runs), definition, rename, the outline and semantic
tokens; a view showing what it was given (the listing, a binary file, a
file too large, its cache, a setting, a worker of its own, the caret),
with a link back to the editor; and a command that downloads a file.
The end-to-end tests write vienna.toml, and notes/huge.bin (over 25 MB).
