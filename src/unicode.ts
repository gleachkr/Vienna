// Mathematical symbols and the names they can be typed by, after `\` in the
// editor or in the palette's symbol mode. Names follow LaTeX where it has
// one, with the shorter spellings Lean and Agda users expect alongside.
// A project's own notation comes first wherever symbols are offered; this
// table covers everything else.

import { i18n } from "./i18n";

export interface UnicodeSymbol {
  symbol: string;
  /** The first name is the one shown; the rest also match. */
  names: string[];
  /** Its group's name, translated (read when shown). */
  group: string;
}

const table: Array<[string, string, string]> = [
  // Logic
  ["Logic", "∀", "forall all"],
  ["Logic", "∃", "exists ex"],
  ["Logic", "∄", "nexists"],
  ["Logic", "∃!", "existsunique"],
  ["Logic", "¬", "neg not lnot"],
  ["Logic", "∧", "wedge and land"],
  ["Logic", "∨", "vee or lor"],
  ["Logic", "→", "to rightarrow imp r"],
  ["Logic", "←", "leftarrow gets l"],
  ["Logic", "↔", "leftrightarrow iff lr"],
  ["Logic", "⇒", "Rightarrow implies"],
  ["Logic", "⇐", "Leftarrow"],
  ["Logic", "⇔", "Leftrightarrow"],
  ["Logic", "⊤", "top true"],
  ["Logic", "⊥", "bot false"],
  ["Logic", "⊢", "vdash turnstile"],
  ["Logic", "⊣", "dashv"],
  ["Logic", "⊨", "models vDash"],
  ["Logic", "⊬", "nvdash"],
  ["Logic", "⊭", "nvDash"],
  ["Logic", "□", "box square"],
  ["Logic", "◇", "diamond"],
  ["Logic", "∴", "therefore"],
  ["Logic", "∵", "because"],
  ["Logic", "⊕", "oplus xor"],
  ["Logic", "⊗", "otimes"],
  ["Logic", "⊸", "multimap lollipop"],
  ["Logic", "⅋", "parr"],
  // Relations
  ["Relations", "≠", "neq ne"],
  ["Relations", "≡", "equiv"],
  ["Relations", "≢", "nequiv"],
  ["Relations", "≈", "approx"],
  ["Relations", "≅", "cong iso"],
  ["Relations", "≃", "simeq"],
  ["Relations", "∼", "sim"],
  ["Relations", "≤", "le leq"],
  ["Relations", "≥", "ge geq"],
  ["Relations", "<", "lt"],
  ["Relations", ">", "gt"],
  ["Relations", "≺", "prec"],
  ["Relations", "≻", "succ"],
  ["Relations", "≼", "preceq"],
  ["Relations", "≜", "triangleq defeq"],
  ["Relations", "≔", "coloneq assign"],
  ["Relations", "∣", "mid divides"],
  ["Relations", "∤", "nmid"],
  ["Relations", "∥", "parallel"],
  ["Relations", "⊥", "perp"],
  ["Relations", "∝", "propto"],
  // Sets
  ["Sets", "∈", "in mem"],
  ["Sets", "∉", "notin nin"],
  ["Sets", "∋", "ni"],
  ["Sets", "⊆", "subseteq sub"],
  ["Sets", "⊂", "subset ssub"],
  ["Sets", "⊇", "supseteq"],
  ["Sets", "⊃", "supset"],
  ["Sets", "⊈", "nsubseteq"],
  ["Sets", "∪", "cup union"],
  ["Sets", "∩", "cap inter"],
  ["Sets", "⋃", "bigcup Union"],
  ["Sets", "⋂", "bigcap Inter"],
  ["Sets", "∖", "setminus diff"],
  ["Sets", "∅", "emptyset empty"],
  ["Sets", "℘", "powerset wp"],
  ["Sets", "×", "times prod"],
  ["Sets", "⊎", "uplus"],
  ["Sets", "∁", "complement"],
  // Arrows and maps
  ["Arrows", "↦", "mapsto"],
  ["Arrows", "⟶", "longrightarrow"],
  ["Arrows", "⟼", "longmapsto"],
  ["Arrows", "↪", "hookrightarrow inj"],
  ["Arrows", "↠", "twoheadrightarrow surj"],
  ["Arrows", "⇝", "leadsto"],
  ["Arrows", "↑", "uparrow"],
  ["Arrows", "↓", "downarrow"],
  ["Arrows", "⇑", "Uparrow"],
  ["Arrows", "⇓", "Downarrow"],
  ["Arrows", "↻", "circlearrowright"],
  ["Arrows", "∘", "circ comp o"],
  ["Arrows", "⟹", "Longrightarrow"],
  ["Arrows", "⟷", "longleftrightarrow"],
  // Operators
  ["Operators", "∑", "sum Sigma"],
  ["Operators", "∏", "prod Pi"],
  ["Operators", "∐", "coprod"],
  ["Operators", "∫", "int"],
  ["Operators", "∂", "partial"],
  ["Operators", "∇", "nabla"],
  ["Operators", "√", "sqrt"],
  ["Operators", "∞", "infty inf"],
  ["Operators", "±", "pm"],
  ["Operators", "∓", "mp"],
  ["Operators", "·", "cdot"],
  ["Operators", "•", "bullet"],
  ["Operators", "⋆", "star"],
  ["Operators", "†", "dagger"],
  ["Operators", "⊔", "sqcup join"],
  ["Operators", "⊓", "sqcap meet"],
  ["Operators", "⨆", "bigsqcup"],
  ["Operators", "⨅", "bigsqcap"],
  ["Operators", "⋯", "cdots"],
  ["Operators", "…", "ldots dots"],
  ["Operators", "′", "prime"],
  // Brackets
  ["Brackets", "⟨", "langle <"],
  ["Brackets", "⟩", "rangle >"],
  ["Brackets", "⟦", "llbracket [["],
  ["Brackets", "⟧", "rrbracket ]]"],
  ["Brackets", "⌈", "lceil"],
  ["Brackets", "⌉", "rceil"],
  ["Brackets", "⌊", "lfloor"],
  ["Brackets", "⌋", "rfloor"],
  ["Brackets", "‖", "Vert norm"],
  // Number sets and letters
  ["Letters", "ℕ", "N nat naturals"],
  ["Letters", "ℤ", "Z int integers"],
  ["Letters", "ℚ", "Q rat rationals"],
  ["Letters", "ℝ", "R real reals"],
  ["Letters", "ℂ", "C complex"],
  ["Letters", "𝔹", "B bool"],
  ["Letters", "ℓ", "ell"],
  ["Letters", "ℵ", "aleph"],
  ["Letters", "𝒫", "calP"],
  // Greek
  ...(
    [
      ["α", "alpha a"],
      ["β", "beta b"],
      ["γ", "gamma g"],
      ["δ", "delta d"],
      ["ε", "epsilon e"],
      ["ζ", "zeta z"],
      ["η", "eta h"],
      ["θ", "theta th"],
      ["ι", "iota i"],
      ["κ", "kappa k"],
      ["λ", "lambda l fun"],
      ["μ", "mu m"],
      ["ν", "nu n"],
      ["ξ", "xi x"],
      ["π", "pi p"],
      ["ρ", "rho r"],
      ["σ", "sigma s"],
      ["τ", "tau t"],
      ["υ", "upsilon u"],
      ["φ", "phi f"],
      ["χ", "chi ch"],
      ["ψ", "psi ps"],
      ["ω", "omega w"],
      ["Γ", "Gamma G"],
      ["Δ", "Delta D"],
      ["Θ", "Theta Th"],
      ["Λ", "Lambda L"],
      ["Ξ", "Xi X"],
      ["Π", "Pi P"],
      ["Σ", "Sigma S"],
      ["Φ", "Phi F"],
      ["Ψ", "Psi Ps"],
      ["Ω", "Omega W"],
    ] as const
  ).map(([symbol, names]): [string, string, string] => [
    "Greek",
    symbol,
    names,
  ]),
  // Sub- and superscripts
  ...["₀₁₂₃₄₅₆₇₈₉"].flatMap((digits) =>
    [...digits].map((d, i): [string, string, string] => [
      "Scripts",
      d,
      `_${i}`,
    ]),
  ),
  ...["⁰¹²³⁴⁵⁶⁷⁸⁹"].flatMap((digits) =>
    [...digits].map((d, i): [string, string, string] => [
      "Scripts",
      d,
      `^${i}`,
    ]),
  ),
];

/** A group's name as shown: translated when read, after the catalog is in. */
function groupName(group: string): string {
  switch (group) {
    case "Logic":
      return i18n.t(
        "Logic",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Relations":
      return i18n.t(
        "Relations",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Sets":
      return i18n.t(
        "Sets",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Arrows":
      return i18n.t(
        "Arrows",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Operators":
      return i18n.t(
        "Operators",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Brackets":
      return i18n.t(
        "Brackets",
        {},
        { comment: "A group of mathematical symbols, in the symbol list." },
      );
    case "Letters":
      return i18n.t(
        "Letters",
        {},
        {
          comment:
            "A group of mathematical symbols, in the symbol list. Letter-like symbols: ℕ, ℝ, ℓ, ℵ.",
        },
      );
    case "Greek":
      return i18n.t(
        "Greek",
        {},
        {
          comment:
            "A group of mathematical symbols, in the symbol list. Greek letters.",
        },
      );
    case "Scripts":
      return i18n.t(
        "Scripts",
        {},
        {
          comment:
            "A group of mathematical symbols, in the symbol list. Subscript and superscript digits: ₀, ¹.",
        },
      );
    default:
      return group;
  }
}

export const UNICODE_SYMBOLS: readonly UnicodeSymbol[] = table.map(
  ([group, symbol, names]) => ({
    symbol,
    names: names.split(" "),
    get group() {
      return groupName(group);
    },
  }),
);
