# LaTeX fixture

A paper in LaTeX beside a small theory, for the LaTeX plugin's e2e
scenario: a document in a folder of its own, a section it inputs, macros
from a folder beside it (`shared/`, read by `..`), a figure, a
bibliography, and notes input by nothing that name the paper as their
document in a `% !TeX root` comment. Only packages the engine's bundle
has, so the scenario needs no network. tests/e2e/run.ts adds the plugin,
built, with its pinned resources served from here, and the vienna.toml
naming it.
