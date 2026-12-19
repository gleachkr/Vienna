# @aufbau/vienna-project

Reading an Aufbau project, for [Vienna](https://grahamlk.me/Vienna/)'s
plugins: what Vienna's Fitch, Blueprint and Typst plugins share. Pure
functions over the project's text (what a plugin reads with
`vienna/readFile`) and Aufbau's reports (`vienna/diagnostics`).

**Unstable**, like the plugin contract (`@aufbau/vienna-plugin`).

- `@aufbau/vienna-project/auf`: an `.auf` file's proof blocks, each
  line's label, statement, rule and references.
- `@aufbau/vienna-project/marks`: Aufbau's diagnostics as marks on proof
  lines and blocks, by label.
- `@aufbau/vienna-project/theory`: the theory a proof file is checked
  against, its imports joined in, for `@aufbau/syntax`'s `parseSpec`.
- `@aufbau/vienna-project/blueprint`: the project's theorems, what each
  proof cites, and how far each has got; a theory's notation.

It expects `@aufbau/syntax` beside it (a peer dependency): the plugin
chooses the version.

## Licence

Apache 2.0.
