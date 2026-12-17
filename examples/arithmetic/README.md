# Arithmetic, from the axioms up

A small Aufbau development to explore in Vienna: classical first-order
logic as natural deduction, Peano arithmetic on top of it, and the familiar
laws of addition, multiplication and order, each proved by induction from
the recursion equations.

| File | What it holds |
|---|---|
| `logic` | The logic: sequents `Γ ⊢ φ`, the natural deduction rules, and some laws (De Morgan, contraposition, Peirce's law, quantifier dualities, the drinker paradox) |
| `arith` | Zero, successor, `+` and `×`, equality (reflexivity and Leibniz's law), Peano's axioms and induction; symmetry, transitivity and congruence derived from Leibniz |
| `addition` | 0 + a = a, commutativity, associativity, cancellation, suc a ≠ a |
| `multiplication` | Commutativity, associativity, distributivity, 1 as identity |
| `order` | `≤` defined from addition; reflexive, transitive, antisymmetric, with 0 least |
| `numerals` | 1 to 4, and 2 + 2 = 4 |
| `exercises` | Seven proofs left open for you, with hints |

Each `.mm0` file states its theorems and each `.auf` file proves them. A
proof is a list of numbered lines, each a sequent and the rule that gives
it, citing earlier lines (`l3`) or the theorem's hypotheses (`#1`).

Things to try:

- Do the exercises: each proof is an open goal, `by ?`. Put the caret on
  the `?` and press Alt Enter for rules that fit. Once the lines are there,
  Alt Shift Enter closes every open goal that one rule closes from them.
- Hover a rule's name to see its statement; F12 jumps to it.
- Open the palette (Ctrl K) and search for a theorem, like `add_comm`.
- Replace a step's justification with `?`, put the caret on it, and press
  Alt Enter: Aufbau suggests rules that fit, and previews each in place.
- Break a line and watch the checker explain what went wrong.

Open it in Vienna as `gleachkr/Vienna/examples/arithmetic`.
