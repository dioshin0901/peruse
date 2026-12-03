// app/services/reading/textUtils.ts
// Small text helpers shared by both converters (pdfToReading and jatsToReading),
// so text from the PDF and text from online XML look the same in the reading view.

// Unicode has real superscript forms of digits and a few symbols.
// Record<string, string> = "an object whose keys and values are both strings".
const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
};

/**
 * "22,23" → "²²,²³". Characters with no superscript form (letters, commas) stay as they are.
 * [...text] splits a string into its characters; `?? c` keeps c when there's no match.
 */
export function toSuperscript(text: string): string {
  return [...text].map((c) => SUPERSCRIPT[c] ?? c).join('');
}
