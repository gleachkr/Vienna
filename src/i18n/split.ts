// A translated sentence with an element in it (a link, a key, a name in
// bold): translated whole, with VALUE where the element goes, then split
// around it, so the translation decides where the element falls. As
// Carnap's splitAtValue.
//
//   const [before, after] = splitAtValue(translated); // with VALUE as {file}
//   p.append(before, link, after);

/** A stand-in for the element: NUL, which no message contains. */
export const VALUE = "\u0000";

/** The text before VALUE and after it; all of it before, if it's absent. */
export function splitAtValue(text: string): [string, string] {
  const at = text.indexOf(VALUE);
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
}
