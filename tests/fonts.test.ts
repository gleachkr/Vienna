import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { UNICODE_SYMBOLS } from "../src/unicode";
import { unpaintedBy } from "./helpers/woff2-cmap";

/**
 * Every non-ASCII character in the .mm0 and .auf files of gleachkr/Lean0 and
 * gleachkr/Aufbau, gathered on 2026-12-14: what real Aufbau source asks the
 * code font to paint, beyond what the symbol table offers.
 */
const USED_IN_THE_WILD =
  "§¬±²³·×àèéöüŁΓΔΛΠΣΦαβγδηλσφωᵈᵤ–—…‹›₀₁₂ₐₒₓₖₗₘₚₛₜℕ↑→↔↦↾⇒⇔∀∃∅∈∉∊∋∏∑∖∘√∛∣∧∨∩∪≃≈≋≐≔≠≡≤≥≺≼⊆⊔⊕⊗⊢⊤⊥⊨⊩⊸⋀⋃⋆⋏⌈⌉⌊⌋□▷○⟅⟆⟚⟦⟧⟨⟩⟪⟫⟮⟯⟹⟺⦃⦄⨟𝒫𝔹";

const root = resolve(import.meta.dir, "..");
const fontsCss = await Bun.file(resolve(root, "src/fonts.css")).text();
const faces = [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(
  (match) => match[1] ?? "",
);
const juliaFiles = faces
  .filter((face) => face.includes('font-family: "JuliaMono"'))
  .map((face) => face.match(/url\("([^"]+)"\)/)?.[1] ?? "")
  .map((url) => resolve(root, "src", url));

/**
 * A code font missing a character doesn't fail: the browser borrows it from
 * whatever the reader's machine has, which looks fine on the machine of
 * whoever chose the font, and knocks formulas off the column grid on others.
 */
describe("the code font", () => {
  test("is declared, regular, italic and medium, from files that exist", async () => {
    expect(juliaFiles.length).toBe(3);
    for (const file of juliaFiles) {
      expect(await Bun.file(file).exists()).toBe(true);
    }
  });

  test("paints every symbol the editor offers, in every face", async () => {
    const symbols = UNICODE_SYMBOLS.map((s) => s.symbol).join("");
    for (const file of juliaFiles) {
      const font = new Uint8Array(await Bun.file(file).arrayBuffer());
      expect({ file, missing: unpaintedBy(font, symbols) }).toEqual({
        file,
        missing: "",
      });
    }
  });

  test("paints every character real Aufbau source uses", async () => {
    for (const file of juliaFiles) {
      const font = new Uint8Array(await Bun.file(file).arrayBuffer());
      expect({ file, missing: unpaintedBy(font, USED_IN_THE_WILD) }).toEqual({
        file,
        missing: "",
      });
    }
  });
});

describe("font declarations", () => {
  test("don't import fontsource's own CSS, which Bun breaks", async () => {
    const main = await Bun.file(resolve(root, "src/main.ts")).text();
    expect(main).not.toMatch(/import\s+"@fontsource/);
    const rules = fontsCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toContain("woff2-variations");
  });
});
