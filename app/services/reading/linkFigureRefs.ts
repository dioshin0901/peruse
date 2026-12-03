// app/services/reading/linkFigureRefs.ts
// NEW (Step 5): turns figure and table references in the text into links.
//
// "…expressed in the placenta (Fig. 2B and Table 1)."
//   becomes the spans
//   "…expressed in the placenta (" | "Fig. 2B" → fig2, panel B | " and " | "Table 1" → tab1 | ")."
//
// It runs ONCE, in buildReadingDocument, after whichever route made the text:
//   - PDF route: every paragraph is one plain span, so this finds all the links.
//   - XML routes: most links are already marked by the XML (<xref>); this only
//     catches the odd reference the XML left as plain text.
// Then, when you click a link, findReferencedItem works out which figure it means.

import {
  Figure,
  Paragraph,
  ReadyReadingDocument,
  Section,
  Span,
  Table,
  figureKey,
} from '../../types/readingDocument';

// ==========================================================================
// PATTERNS
// ==========================================================================

// The start of a reference: "Fig", "Fig.", "Figs.", "Figure", "Figures",
// "Table", "Tables", maybe "Extended Data " in front, then a number.
//   \b      = the start of a word ("configuration" doesn't count)
//   (?=\d)  = "followed by a digit", without taking the digit ("Fig. S3" doesn't count:
//             supplementary figures aren't in the paper, so there's nothing to link to)
//   g       = find every match, not just the first; i = ignore upper/lower case
const HEAD = /\b(Extended\s+Data\s+)?(Figs?\.?|Figures?|Tables?)\s?(?=\d)/gi;

// Words just BEFORE a reference that mean "not in this paper's figures":
// "Supplementary Fig 2", "SI Appendix, Fig. 4", "Supporting Figure 1".
// $ = "at the very end" of the text just before the reference.
const SUPPLEMENT_BEFORE = /(supplementa(ry|l)|SI\s+Appendix,?|supporting|appendix)\s*$/i;

// One panel letter, written right after the number: the "B" in "2B", the "a" in "2a".
// (?![a-z0-9]) = NOT followed by a lowercase letter or digit, so "2and" or
// "Cas9" don't count. [’′″']* = any prime marks after it ("D′", Frontiers style).
const PANEL_LETTER = /^([A-Za-z])(?![a-z0-9])[’′″']*/;

// PNAS style: a space between number and panel ("Fig. 1 A and B", "Fig. 4 A–C").
// Only a CAPITAL, and only when what follows looks like the end of a reference
// (a bracket, comma, dash… or "and B"). Otherwise "Fig. 2 A total of…" would count.
const SPACED_PANEL_LETTER =
  /^ ([A-Z])(?=\s?[)\],;.–—-]|\s+(?:and|&)\s+[A-Z](?![A-Za-z])|$)[’′″']*/;

// More panel letters after the first: "–C" (a range), ",C" / ", C" (a list),
// " and C". [A-Za-z](?![A-Za-z0-9]) = a single letter standing alone, so
// "and SI Appendix" doesn't add an "S".
const MORE_PANELS = /^(\s?[–—-]\s?|\s?,\s?|\s+(?:and|&)\s+)([A-Za-z])(?![A-Za-z0-9])[’′″']*/;

// Between two numbered items: "Figs. 2 and 4", "Fig 1C and 1D", "Figs. 2–4".
// (?=\d) = the next thing must be a number.
const NEXT_ITEM = /^(\s?[–—-]\s?|\s?,\s?|\s+(?:and|&)\s+)(?=\d)/;

// ==========================================================================
// READING ONE REFERENCE
// ==========================================================================

// One numbered item in a reference: "2B" in "Fig. 2B", or "4" in "Figs. 2 and 4".
interface Item {
  start: number; // where it starts in the text
  end: number; // where it ends
  number: string; // "2"
  panel?: string; // "B", "a–c", "A and B"…
}

// Reads the panel letters right after a number, starting at `pos`.
// Returns the letters and where they end (or null if there aren't any).
function readPanels(text: string, pos: number): { panel: string; end: number } | null {
  const first = text.slice(pos).match(PANEL_LETTER) ?? text.slice(pos).match(SPACED_PANEL_LETTER);
  if (!first) return null;

  let panel = first[0].trim();
  let end = pos + first[0].length;
  let previous = first[1]; // the last letter read

  // More letters, only if they go UP the alphabet in the same case
  // ("A–C", "a,b", "B and C"). This stops "Fig 2A, a key result" from
  // taking the "a", because a lowercase "a" doesn't follow a capital "A".
  for (;;) {
    // "for (;;)" = loop until a `break`
    const more = text.slice(end).match(MORE_PANELS);
    if (!more) break;
    const letter = more[2];
    const sameCase = (letter === letter.toUpperCase()) === (previous === previous.toUpperCase());
    if (!sameCase || letter.toLowerCase() <= previous.toLowerCase()) break;
    panel += more[0];
    end += more[0].length;
    previous = letter;
  }

  // Tidy for display: "A  and  B" → "A and B".
  return { panel: panel.replace(/\s+/g, ' ').trim(), end };
}

// Reads one numbered item ("2", "2B", "10h–j") starting at `pos`, or null.
function readItem(text: string, pos: number): Item | null {
  const number = text.slice(pos).match(/^\d+/);
  if (!number) return null;
  const afterNumber = pos + number[0].length;
  const panels = readPanels(text, afterNumber);
  return {
    start: pos,
    end: panels ? panels.end : afterNumber,
    number: number[0],
    panel: panels?.panel,
  };
}

// ==========================================================================
// SPLITTING TEXT INTO SPANS
// ==========================================================================

/**
 * Splits plain text into spans, with each figure or table reference as its
 * own link span. Text with no references comes back as a single plain span.
 * The spans' text, joined back together, is exactly the original text
 * (Step 6's highlights rely on that).
 */
export function splitFigureRefs(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0; // where the next piece of plain text starts

  const plain = (to: number) => {
    if (to > last) spans.push({ text: text.slice(last, to), kind: 'text' });
  };

  // A fresh copy of HEAD for this text: a /g pattern remembers where it got
  // to (lastIndex), so sharing one copy between calls would skip matches.
  const head = new RegExp(HEAD.source, HEAD.flags);
  let match: RegExpExecArray | null;

  while ((match = head.exec(text)) !== null) {
    // "Supplementary Fig. 2": not in this paper's figures, so leave it as text.
    const before = text.slice(Math.max(0, match.index - 30), match.index);
    if (SUPPLEMENT_BEFORE.test(before)) continue;

    const isTable = /^tab/i.test(match[2]);
    const isPlural = /^(figs\.?|figures|tables)$/i.test(match[2]);
    const prefix = `${match[1] ? 'ed' : ''}${isTable ? 'tab' : 'fig'}`; // "ed" = Extended Data

    // The first item comes straight after the head ("Fig. " + "2B").
    const first = readItem(text, match.index + match[0].length);
    if (!first) continue;
    first.start = match.index; // the first link covers "Fig. 2B", not just "2B"
    const items: Item[] = [first];

    // Further items: "Figs. 2 and 4", "Fig 1C and 1D", "Figs. 2–4".
    // To avoid linking "Fig 3, 4 weeks later", a further number only counts if
    // it's a range, or the head was plural, or panel letters are involved.
    let pos = first.end;
    for (;;) {
      const separator = text.slice(pos).match(NEXT_ITEM);
      if (!separator) break;
      const next = readItem(text, pos + separator[0].length);
      if (!next) break;
      const isRange = /[–—-]/.test(separator[0]);
      const previous = items[items.length - 1];
      if (!(isRange || isPlural || previous.panel || next.panel)) break;
      items.push(next);
      pos = next.end;
    }

    // Turn the items into spans, with plain text between them.
    for (const item of items) {
      plain(item.start);
      spans.push({
        text: text.slice(item.start, item.end),
        kind: isTable ? 'tableRef' : 'figureRef',
        target: `${prefix}${item.number}`, // the figure's key, e.g. "fig2" (see figureKey)
        panel: item.panel,
      });
      last = item.end;
    }
    head.lastIndex = last; // carry on searching after this reference
  }

  plain(text.length); // whatever is left after the last reference
  return spans;
}

/**
 * Adds links to a whole reading document, in place.
 * Only plain 'text' spans are split; links the XML already made are left alone.
 */
export function linkFigureReferences(doc: ReadyReadingDocument): void {
  const link = (paragraph: Paragraph) => {
    // flatMap: like map, but each span can turn into SEVERAL spans, all
    // collected into one flat list.
    paragraph.spans = paragraph.spans.flatMap((span) =>
      span.kind === 'text' ? splitFigureRefs(span.text) : [span]
    );
  };
  // A recursive walk, like SectionView: a section, then its subsections.
  const walk = (section: Section) => {
    section.paragraphs.forEach(link);
    section.subsections.forEach(walk);
  };
  doc.abstract.forEach(link);
  doc.sections.forEach(walk);
}

// ==========================================================================
// WHICH FIGURE DOES A LINK MEAN?
// ==========================================================================

// What a link leads to: a figure or table in the panel, plus the panel letter(s).
export interface FigureTarget {
  kind: 'figure' | 'table';
  id: string; // the figure's id in the panel
  panel?: string; // "B", "a–c"…
}

/**
 * Finds the figure or table a link span points to, or null if there isn't
 * one in this paper (then the reading view shows the words as plain text).
 *
 * Several ways to match, tried in order, because ids differ between routes:
 *   1. the same id: XML links point at the XML's figure ids; PDF figures use "fig2"
 *   2. the same key, worked out from the target ("fig2"), the link's own words
 *      ("Fig. 2B" → "fig2"), or bare XML link text ("2B" → "Fig 2B" → "fig2")
 */
export function findReferencedItem(span: Span, doc: ReadyReadingDocument): FigureTarget | null {
  if (span.kind !== 'figureRef' && span.kind !== 'tableRef') return null;
  const isTable = span.kind === 'tableRef';
  const pool: (Figure | Table)[] = isTable ? doc.tables : doc.figures;

  // 1. Same id.
  let found = pool.find((item) => item.id === span.target);

  // 2. Same key.
  if (!found) {
    const keys = [
      span.target,
      figureKey(span.text),
      figureKey(`${isTable ? 'Table' : 'Fig'} ${span.text}`),
    ];
    found = pool.find((item) => {
      const key = figureKey(item.label);
      return key !== undefined && keys.includes(key);
    });
  }

  return found ? { kind: isTable ? 'table' : 'figure', id: found.id, panel: span.panel } : null;
}
