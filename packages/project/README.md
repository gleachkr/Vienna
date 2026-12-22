# @aufbau/vienna-project

Reading an Aufbau project, for [Vienna](https://grahamlk.me/Vienna/)'s
plugins: what Vienna's Fitch, Blueprint, Typst and LaTeX plugins share,
read from the text of the project's files and Aufbau's reports on them
(`vienna/diagnostics`).

**Unstable**, like the plugin contract (`@aufbau/vienna-plugin`).

- `@aufbau/vienna-project/auf`: an `.auf` file's proof blocks, each
  line's label, statement, rule and references.
- `@aufbau/vienna-project/marks`: Aufbau's diagnostics as marks on proof
  lines and blocks, by label.
- `@aufbau/vienna-project/theory`: the theory a proof file is checked
  against, its imports joined in, for `@aufbau/syntax`'s `parseSpec`.
- `@aufbau/vienna-project/blueprint`: the project's theorems, what each
  proof cites, and how far each has got; a theory's notation.
- `@aufbau/vienna-project/steps`: how each line of a proof stands, by
  Aufbau's marks and what it rests on.
- `@aufbau/vienna-project/display`: statements and proof lines as their
  theory displays them, as math in a markup (a `MathStyle`).
- `@aufbau/vienna-project/cited`: `CitedProject`, the project's theorems
  and proof lines for a document citing them: what each says, how it
  stands, completions.
- `@aufbau/vienna-project/links`: the links to them, and what they go to.

It expects `@aufbau/syntax` beside it (a peer dependency): the plugin
chooses the version.

## Licence

Apache 2.0.
