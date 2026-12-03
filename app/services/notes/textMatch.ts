// app/services/notes/textMatch.ts
// NEW: finds a note's text inside some other text, even when the two copies
// don't match character for character.
//
// Why this is needed: one note is shown in two views, and each view gets its
// text from a different place.
//   - The PDF view's text comes from the PDF's text layer.
//   - The reading view's text comes from Europe PMC, bioRxiv, or the converted PDF.
// The words are the same, but the small details often aren't: spaces,
// line-break hyphens ("differ-entiation"), ligatures ("ﬁ" vs "fi"),
// superscript citations ("²²" vs "22"), curly vs straight quotes...
//
// The trick: before comparing, both texts are COMPACTED. Only letters and
// digits are kept, all lower case. While compacting, we remember where each
// kept character came from, so a match can be turned back into a position in
// the original text.
//
// This file has no React and no DOM in it, only plain TypeScript, so both
// views (and tests) can use it.

// ---------- Compacting ----------

// \p{L} = any letter in any alphabet (so Greek letters like α are kept),
// \p{N} = any digit. The "u" flag turns on these Unicode classes.
const KEEP = /[\p{L}\p{N}]/u;

/**
 * One original character → its compact form (zero, one or more characters).
 * normalize('NFKC') turns "look-alike" characters into plain ones:
 *   'ﬁ' → 'fi',  '²' → '2',  'µ' (micro sign) → 'μ' (Greek mu).
 */
function compactChar(ch: string): string {
  const plain = ch.normalize('NFKC').toLowerCase();
  let kept = '';
  for (const c of plain) {
    if (KEEP.test(c)) kept += c;
  }
  return kept;
}

/** A whole string, compacted: "Runx1-deficient cells" → "runx1deficientcells". */
export function compactString(raw: string): string {
  let out = '';
  for (const ch of raw) out += compactChar(ch);
  return out;
}

// ---------- The index ----------

/**
 * Several pieces of original text (paragraphs, or the PDF's text nodes),
 * compacted and joined into ONE long string we can search.
 *
 * The three arrays all have one entry per character of `text`:
 *   piece[i] → which original piece character i came from
 *   from[i]  → where that character starts inside its piece
 *   to[i]    → where it ends (from + 1, or + 2 for a few rare characters)
 * Arrays like these, kept "in step" with a string, are a common way to map
 * one coordinate system onto another.
 */
export interface TextIndex {
  text: string;
  piece: number[];
  from: number[];
  to: number[];
}

export function buildTextIndex(pieces: string[]): TextIndex {
  const chars: string[] = []; // collected in an array and joined once (faster than += in a loop)
  const piece: number[] = [];
  const from: number[] = [];
  const to: number[] = [];

  pieces.forEach((raw, p) => {
    let i = 0; // position inside this piece, in JavaScript string units
    // "for...of" over a string walks whole characters, so emoji and rare
    // symbols made of two units stay together.
    for (const ch of raw) {
      for (const c of compactChar(ch)) {
        chars.push(c);
        piece.push(p);
        from.push(i);
        to.push(i + ch.length);
      }
      i += ch.length;
    }
  });

  return { text: chars.join(''), piece, from, to };
}

/**
 * Where piece p starts in the compact text: a good "hint" position.
 * Returns undefined when that piece has no letters or digits at all.
 */
export function startOfPiece(index: TextIndex, p: number): number | undefined {
  const i = index.piece.findIndex((x) => x >= p);
  return i === -1 ? undefined : i;
}

// ---------- Searching ----------

/** A match in the compact text: start is included, end is not (like slice). */
export interface TextMatch {
  start: number;
  end: number;
}

// Every position where `needle` occurs in `haystack`.
function allIndexes(haystack: string, needle: string): number[] {
  const found: number[] = [];
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    found.push(i);
    i = haystack.indexOf(needle, i + 1);
  }
  return found;
}

// Of several matches, the one closest to the hint (or simply the first).
function nearest(matches: TextMatch[], hint?: number): TextMatch {
  if (hint === undefined) return matches[0];
  return matches.reduce((best, m) =>
    Math.abs(m.start - hint) < Math.abs(best.start - hint) ? m : best
  );
}

const ENDS_LENGTH = 20; // how many compact characters the "first and last words" fallback uses

/**
 * Find `needleRaw` (a note's text) inside the compact `haystack`.
 *
 * @param hint - a compact position the note is probably near, used to pick
 *               between several matches (e.g. a short phrase used twice).
 * @returns the match, or null if the text isn't there.
 */
export function findText(
  haystack: string,
  needleRaw: string,
  hint?: number
): TextMatch | null {
  const needle = compactString(needleRaw);
  if (needle.length === 0) return null; // nothing searchable (e.g. only punctuation)

  // 1. The whole text, exactly (after compacting).
  const exact = allIndexes(haystack, needle).map((start) => ({
    start,
    end: start + needle.length,
  }));
  if (exact.length > 0) return nearest(exact, hint);

  // 2. Long notes only: match the first and last few words, and accept
  //    anything in between of about the right length. This survives small
  //    differences in the middle, like "[12]" in one source and "¹²" in another
  //    when one of them also has an author name.
  if (needle.length >= ENDS_LENGTH * 2) {
    const head = needle.slice(0, ENDS_LENGTH);
    const tail = needle.slice(-ENDS_LENGTH);
    const maxLength = Math.round(needle.length * 1.5) + ENDS_LENGTH;

    const loose: TextMatch[] = [];
    for (const start of allIndexes(haystack, head)) {
      const tailAt = haystack.indexOf(tail, start + ENDS_LENGTH);
      const end = tailAt + ENDS_LENGTH;
      if (tailAt !== -1 && end - start <= maxLength) loose.push({ start, end });
    }
    if (loose.length > 0) return nearest(loose, hint);
  }

  return null;
}
