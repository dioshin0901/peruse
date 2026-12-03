// app/services/reading/pdfToReading.ts
// Route 3 of the build guide: turn a PDF's text layer into a ReadingDocument.
//
// A PDF doesn't know about paragraphs or headings. It only knows "draw these
// characters at this position, in this font, at this size". So we rebuild the structure:
//   1. pieces of text → lines, in reading order    (readPageLines)
//   2. drop running headers, footers, page numbers (removeRepeatedLines)
//   3. find the standard section headings          (splitIntoBlocks)  ← NEW approach
//   4. read each kept section on its own           (readBlock)
//
// The rule (CHANGED in version 3): we only keep text that sits inside a
// recognised section: Abstract, Introduction, Results, Discussion, Methods…
// Everything else (title, authors, sidebars, references, stray figure text)
// is ignored, because it falls outside those sections.

import { pdfjs } from 'react-pdf';
import {
  READING_DOC_VERSION,
  ReadingDocument,
  Paragraph,
  Section,
  Figure, // NEW (Step 4)
  Table, // NEW (Step 4)
  FigureBox, // NEW (Step 4)
  figureKey, // NEW (Step 4)
} from '../../types/readingDocument'; // "../../" = up two folders: reading/ → services/ → app/
import { toSuperscript } from './textUtils'; // NEW: shared with jatsToReading.ts

// Same worker setting as extractMetadataFromPDF.ts and PdfPagesView.tsx.
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

// ==========================================================================
// TYPES USED ONLY INSIDE THIS FILE (not exported)
// ==========================================================================

// The parts of a pdf.js text item that we use.
// transform is 6 numbers; [4] is the x position and [5] the y position.
// PDF y counts UP from the BOTTOM of the page, so a bigger y = higher on the page.
interface PdfTextItem {
  str: string; // the characters
  transform: number[];
  width: number;
  height: number; // usually the font size, sometimes 0
  fontName: string; // NEW: an internal name like "g_d0_f3". Bold and regular text get different names.
}

// CHANGED: a label for which column a line is in, made by the XY-cut below:
// '1L' / '1R' = left / right of the page's first column gap, '1L2R' = right
// part of the left part, and so on. '' = no column gap found (one column).
type Column = string;

// One line of text after we've glued the pieces together.
interface Line {
  text: string;
  x: number; // left edge
  right: number; // right edge
  y: number; // height on the page (bigger = higher)
  size: number; // font size in points
  font: string; // NEW: the font that holds most of this line's letters
  fontShare: number; // NEW: how much of the line is in that font (1 = all of it, 0.6 = 60%)
  page: number;
  column: Column;
  // NEW: a line in two or more fonts is split into its first "run" (lead) and the
  // rest. Used for run-in headings, where a bold heading and the body text share
  // one line: "Extraction. S. alba seeds were…" → lead "Extraction." + rest "S. alba seeds…".
  lead?: { text: string; font: string };
  rest: string;
  restFont?: string; // the font the rest starts in
  runs: { text: string; font: string }[]; // NEW: every stretch of one font, in order
}

// The three kinds of standard heading.
//   abstract → its text goes into doc.abstract
//   main     → Introduction, Results…: kept as a section
//   skip     → References, Acknowledgements, Highlights…: ignored
type HeadingKind = 'abstract' | 'main' | 'skip';

// NEW: a stretch of lines between two standard headings.
// 'front' is everything before the first standard heading (title, authors…).
interface Block {
  kind: HeadingKind | 'front';
  heading: string;
  lines: Line[];
}

// NEW: what reading a block produces, in order. A list like
//   [para, para, heading "Runx1 is required…", para, heading …, para]
// is easier to search and cut than a finished tree (see the 'front' block below).
// Another discriminated union: `type` says which case it is.
type Item =
  | { type: 'paragraph'; paragraph: Paragraph }
  | { type: 'heading'; text: string };

// ==========================================================================
// HEADING WORD LISTS
// ==========================================================================
// /^( … )$/i is a regular expression: ^ = start, $ = end, | = "or",
// ? = "optional", \W* = any symbols, i = ignore upper/lower case.
// The WHOLE line must be one of these, so "Results" matches but
// "These results suggest…" does not.

const ABSTRACT_HEADING = /^(abstract|summary)$/i;

const MAIN_HEADING =
  /^(introduction|background|results|discussion|results and discussion|conclusions?|limitations( of (the|this) study)?|methods|materials and methods|materials & methods|methods and materials|methods summary|experimental procedures|experimental section|online methods|star\W*methods)$/i;

// Sections we deliberately leave out. Several of these sit BETWEEN the
// abstract and the introduction (Highlights, eLife digest, Author summary),
// so naming them stops their text being glued onto the abstract.
const SKIP_HEADING =
  /^(references( and notes)?|bibliography|literature cited|acknowledge?ments?|author contributions|contributions|competing (financial )?interests|declaration of interests|conflicts? of interest|funding( information)?|data availability( statement)?|data,? materials,? and software availability|code availability|additional information|supplementary (information|materials?|data)|supporting information|extended data|online content|highlights|in brief|graphical abstract|elife digest|author summary|significance( statement)?|keywords|abbreviations|ethics declarations|reporting summary|peer review( information)?)$/i;

// NEW: the start of a bulleted list item.
const BULLET = /^[•▪◦‣●]/;

// NEW: skipped sections that are BOXES set beside the main text (PNAS's
// Significance sits in a sidebar next to the abstract). Skipping one ends
// when its column ends, so the main text after it isn't lost.
const BOX_HEADING =
  /^(highlights|in brief|graphical abstract|elife digest|author summary|significance( statement)?|keywords)$/i;

// NEW: the start of a figure or table caption, e.g.
//   "Figure 2. Runx1…"   "Fig. 3 | Knockout…"   "Extended Data Fig. 1:"   "Table 1."
// The punctuation after the number is what separates a caption from a
// sentence like "Figure 2A shows that…", which is normal text.
const CAPTION_START =
  /^(extended\s+data\s+|supplementary\s+)?(fig(ure)?s?\.?|table)\s*S?\d+[A-Za-z]?\s*[.:|]/i;

// ==========================================================================
// SMALL HELPERS
// ==========================================================================

// A "type guard": when it returns true, TypeScript treats `item` as a PdfTextItem.
// Same idea as your `(doi): doi is string => Boolean(doi)` in extractMetadataFromPDF.ts.
function isTextItem(item: unknown): item is PdfTextItem {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    'transform' in item
  );
}

// An item's font size. "a || b || c" = the first one that isn't 0/empty.
function fontSize(item: PdfTextItem): number {
  return item.height || Math.abs(item.transform[3]) || 10;
}

// NEW (bug fix): is this piece of text written left → right, the normal way?
// transform = [a, b, c, d, x, y]. For ordinary text a (the horizontal scale) is
// positive and b (the upward tilt of the baseline) is 0. Text turned 90° has
// a = 0 and b = ±size, as in the Europe PMC margin watermark: [0, -12, 12, 0, 20, 663].
// We don't look at c: some PDFs fake italics by slanting letters, which sets c only.
// (b may be up to 5% of a, for text tilted a tiny bit by rounding.)
function isHorizontal(item: PdfTextItem): boolean {
  const [a, b] = item.transform;
  return a > 0 && Math.abs(b) <= a * 0.05;
}

// How many letters a string has (digits, spaces and symbols don't count).
function countLetters(text: string): number {
  return (text.match(/[a-z]/gi) ?? []).length;
}

// The key with the biggest number in a Map, e.g. the font with the most letters.
// <K> is a "generic": the function works for any key type (string fonts, number sizes).
function biggestKey<K>(counts: Map<K, number>, fallback: K): K {
  let best = fallback;
  let most = -1;
  counts.forEach((count, key) => {
    if (count > most) {
      most = count;
      best = key;
    }
  });
  return best;
}

// Adds `amount` to a Map entry, starting from 0 if it isn't there yet.
function addTo<K>(counts: Map<K, number>, key: K, amount: number) {
  counts.set(key, (counts.get(key) ?? 0) + amount);
}

// The value that appears most often in a list of numbers.
function mostCommon(values: number[]): number {
  const counts = new Map<number, number>();
  values.forEach((v) => addTo(counts, v, 1));
  return biggestKey(counts, values[0] ?? 0);
}

// The middle value of a list (0 if the list is empty).
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b); // [...values] copies first
  return sorted[Math.floor(sorted.length / 2)];
}

// A label for "this page, this column", e.g. "3:left". Used as a Map key.
function columnKey(line: Line): string {
  return `${line.page}:${line.column}`;
}

// A paragraph's plain text: all its spans joined together.
function plainText(paragraph: Paragraph): string {
  return paragraph.spans.map((s) => s.text).join('');
}

// ==========================================================================
// STEP 1: TEXT PIECES → LINES, IN READING ORDER (one page at a time)
// ==========================================================================

// Works out a line's lead (first font run) and rest from its runs.
function setLeadAndRest(line: Line) {
  const runs = line.runs;
  line.lead = undefined;
  line.rest = '';
  line.restFont = undefined;
  if (runs.length > 1) {
    line.lead = { text: runs[0].text.trim(), font: runs[0].font };
    line.rest = runs
      .slice(1)
      .map((r) => r.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    line.restFont = runs[1].font;
  }
}

// NEW: puts back together a line that was cut into pieces on the same row.
// A fully justified line can have word gaps wider than 1.5 font sizes
// (Frontiers: 17 pt at 9.5 pt text), which looked like separate pieces of the
// page. After the XY-cut, pieces that are on the same row AND in the same
// column (no column gap between them) must be one line, so they're rejoined.
function mergeRowPieces(lines: Line[]): Line[] {
  const merged: Line[] = [];
  for (const line of lines) {
    const last = merged[merged.length - 1];
    const sameRow =
      last &&
      last.page === line.page &&
      last.column === line.column &&
      Math.abs(last.y - line.y) < 1 &&
      line.x > last.right &&
      Math.abs(last.size - line.size) <= last.size * 0.15;
    if (!sameRow) {
      merged.push(line);
      continue;
    }
    // Join the text, runs and font information of the two pieces.
    const longer = line.text.length > last.text.length ? line : last;
    const total = last.text.length + line.text.length;
    const shareOfMain =
      (last.font === longer.font ? last.text.length * last.fontShare : 0) +
      (line.font === longer.font ? line.text.length * line.fontShare : 0);
    const joined: Line = {
      ...last,
      text: `${last.text} ${line.text}`,
      right: line.right,
      font: longer.font,
      fontShare: total > 0 ? shareOfMain / total : 1,
      runs: [...last.runs, { text: ' ', font: last.font }, ...line.runs],
    };
    setLeadAndRest(joined);
    merged[merged.length - 1] = joined;
  }
  return merged;
}

// NEW: superscripts and subscripts (citation numbers "mice²²,²³", "Ca²⁺", "CO₂")
// are small pieces raised or lowered a few points from their line, so they used
// to end up as separate tiny lines and be thrown away. Here each small piece that
// TOUCHES a bigger piece beside it is moved onto that piece's line. Raised ones
// are turned into superscript characters, so they still read as superscripts.
function snapSuperscripts(items: PdfTextItem[]) {
  // The page's normal text size: the size holding the most letters, counting
  // only longer pieces (20+ characters), so a figure full of tiny labels
  // doesn't make "normal" look small.
  const lettersBySize = new Map<number, number>();
  items
    .filter((i) => i.str.length >= 20)
    .forEach((i) =>
      addTo(lettersBySize, Math.round(fontSize(i) * 2) / 2, i.str.length)
    );
  const pageTextSize = biggestKey(lettersBySize, 10);

  for (const small of items) {
    if (small.str.trim() === '') continue;
    const s = fontSize(small);
    // A superscript is smaller than the page's normal text. This stops normal
    // text being taken for one next to an odd glyph that reports a huge size
    // (Frontiers' "®" claims 17.5 pt beside 9.5 pt text).
    if (s > pageTextSize * 0.85) continue;

    for (const host of items) {
      const h = fontSize(host);
      if (host === small || s > h * 0.8) continue; // the host must be clearly bigger

      const dy = small.transform[5] - host.transform[5]; // + = raised, − = lowered
      if (Math.abs(dy) < 0.5 || Math.abs(dy) > h * 0.6) continue; // not raised, or too far away

      // Touching: starts where the host ends, or ends where the host starts (2 pt slack).
      const hostRight = host.transform[4] + host.width;
      const smallRight = small.transform[4] + small.width;
      const touches =
        Math.abs(small.transform[4] - hostRight) <= 2 ||
        Math.abs(host.transform[4] - smallRight) <= 2;
      if (!touches) continue;

      if (dy > 0) {
        // [...text] splits a string into its characters.
        small.str = toSuperscript(small.str); // CHANGED: now shared, in textUtils.ts
      }
      small.transform = [...small.transform]; // a copy, so pdf.js's own data isn't changed
      small.transform[5] = host.transform[5]; // same height as its host → same line
      break;
    }
  }
}

function readPageLines(
  items: PdfTextItem[],
  pageWidth: number,
  pageNumber: number
): Line[] {
  const middle = pageWidth / 2;

  // Ignore completely empty pieces, then sort top of page → bottom.
  // CHANGED: pieces that are just a space " " are KEPT. Some PDFs (PNAS) store
  // every space as its own tiny piece, and dropping them ran words together
  // ("A. thalianaandS. lycopersicum").
  // NEW (bug fix): also ignore ROTATED text, e.g. the "Europe PMC Funders Author
  // Manuscripts" watermark running up the page margin. The code below assumes text
  // runs left → right, so a sideways piece looked like a 200 pt wide horizontal line
  // and got glued onto real body text ("…Author Manuscriptsimplantation, and the…").
  // Only done when most of the page is horizontal, so a page whose content is all
  // drawn sideways (a landscape table) still keeps its text.
  const nonEmpty = items.filter((item) => item.str !== '');
  const flatLetters = nonEmpty
    .filter(isHorizontal)
    .reduce((n, i) => n + i.str.length, 0);
  const allLetters = nonEmpty.reduce((n, i) => n + i.str.length, 0);
  const visible =
    flatLetters >= allLetters * 0.5 ? nonEmpty.filter(isHorizontal) : nonEmpty;
  snapSuperscripts(visible); // NEW
  visible.sort((a, b) => b.transform[5] - a.transform[5]);

  // 1a. Group pieces at (almost) the same height into rows.
  // "Almost": a superscript citation sits slightly higher than its line.
  const rows: PdfTextItem[][] = [];
  for (const item of visible) {
    const row = rows[rows.length - 1];
    // CHANGED: the allowed height difference uses the SMALLER of the two font
    // sizes. Otherwise small margin text (PLOS's funding sidebar) sitting a few
    // points above a big heading joins its row, and gets glued onto the heading.
    const sameHeight =
      row &&
      Math.abs(row[0].transform[5] - item.transform[5]) <=
        Math.min(fontSize(row[0]), fontSize(item)) * 0.5;
    if (sameHeight) row.push(item);
    else rows.push([item]);
  }

  // 1b. Inside each row, glue pieces left → right into lines.
  // A big horizontal gap means "a different line": on a two-column page the
  // left and right columns share rows, separated by the gap in the middle.
  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.transform[4] - b.transform[4]); // left to right

    let current: Line | null = null;
    let fonts = new Map<string, number>(); // NEW: font → letters, for the current line
    let sizes = new Map<number, number>(); // NEW: font size → letters, for the current line
    let runs: { text: string; font: string }[] = []; // NEW: stretches of one font, in order

    // NEW: adds text to the line's runs. Punctuation and spaces join the run
    // they follow, whatever their font: PNAS sets "-" in a different font, and
    // "(SUGR" + "-" + "1)." should stay one bold run.
    const addRun = (str: string, font: string) => {
      const last = runs[runs.length - 1];
      if (last && (last.font === font || /^[\s\-–—.,;:()[\]]+$/.test(str)))
        last.text += str;
      else runs.push({ text: str, font });
    };

    // NEW: finishing a line now also picks its main font, and its lead + rest.
    const finishLine = () => {
      if (!current) return;
      current.font = biggestKey(fonts, '');
      let total = 0;
      fonts.forEach((count) => (total += count));
      current.fontShare =
        total > 0 ? (fonts.get(current.font) ?? 0) / total : 1;
      // CHANGED: the line's size is the size MOST of its letters use (it was the
      // biggest piece). One odd glyph (Frontiers' "®" reports 17.5 pt in a
      // 9.5 pt line, PNAS sets "-" at 10 pt in 8 pt headings) no longer changes it.
      current.size = biggestKey(sizes, current.size);
      current.runs = runs;
      setLeadAndRest(current);
      lines.push(current);
    };

    for (const item of row) {
      // NEW: a space piece just adds a space to the line (it has no real width or height).
      if (item.str.trim() === '') {
        if (current) {
          current.text += ' ';
          addRun(' ', item.fontName);
        }
        continue;
      }

      const x = item.transform[4];
      const size = fontSize(item);

      if (current) {
        const gap = x - current.right;
        const crossesMiddle = current.right <= middle && x >= middle;
        // CHANGED: 1.5 (was 3). Gaps between words are well under one letter-width,
        // so a gap of 1.5 font sizes or more means separate pieces of the page.
        // NEW: pieces of clearly different sizes with a space between them are
        // different things (8 pt margin text next to 10 pt body text). A
        // superscript citation is smaller too, but it touches its word (no gap).
        // The gap must be wider than a word space (0.8 font sizes): PNAS's run-in
        // headings are 8 pt next to 10 pt body text, with a normal space between.
        const differentSize =
          Math.abs(size - current.size) > Math.max(size, current.size) * 0.15 &&
          gap > size * 0.8;
        const startsNewLine =
          gap > size * 1.5 ||
          differentSize ||
          (crossesMiddle && gap > size * 0.8);

        if (!startsNewLine) {
          const needsSpace = gap > size * 0.15; // add a space only if there's a visible gap
          const piece = (needsSpace ? ' ' : '') + item.str;
          current.text += piece;
          current.right = Math.max(current.right, x + item.width);
          current.size = Math.max(current.size, size); // the biggest so far, while gluing
          addTo(fonts, item.fontName, item.str.length);
          addTo(sizes, size, item.str.length);
          addRun(piece, item.fontName);
          continue;
        }
        finishLine(); // the gap was too big: this line is finished
      }

      current = {
        text: item.str,
        x,
        right: x + item.width,
        y: item.transform[5],
        size,
        font: '',
        fontShare: 1,
        page: pageNumber,
        column: '', // set later by the XY-cut
        rest: '',
        runs: [],
      };
      fonts = new Map([[item.fontName, item.str.length]]);
      sizes = new Map([[size, item.str.length]]);
      runs = [{ text: item.str, font: item.fontName }];
    }
    finishLine();
  }

  // Tidy the text: runs of spaces → one space, no spaces at the ends.
  for (const line of lines) line.text = line.text.replace(/\s+/g, ' ').trim();
  return lines.filter((l) => l.text !== ''); // still top to bottom; orderPage sorts out columns
}

// ==========================================================================
// STEP 1b: COLUMNS AND READING ORDER (one page at a time)
// ==========================================================================
// CHANGED: split out of readPageLines, so it can run AFTER margin text is
// removed. Otherwise a sidebar down the left margin looks like a "left column".

// CHANGED: reading order by "XY-cut", a standard method for page layout.
// One page can mix layouts: Nature's page 1 has a narrow sidebar (dates), a wide
// abstract, and then a two-column introduction; PNAS's page 1 has a wide main
// column beside a narrow sidebar. So instead of looking for one column split
// per page, we cut the page into pieces, again and again:
//   1. If there's a clear VERTICAL gap that no line crosses → columns.
//      Read everything left of it, then everything right of it.
//   2. Otherwise, if there's a clearly WIDER-than-normal HORIZONTAL gap that no
//      line crosses → stacked blocks (title block above columns). Read the
//      top piece, then the bottom piece.
//   3. Otherwise the piece is a single column: read it top to bottom.
// Each piece is cut again in the same way, so mixed layouts sort themselves out.
// (The minimum horizontal gap is bigger than the normal space between lines,
// because two columns usually share the same line positions; cutting at an
// ordinary line gap would read half of the left column, then half the right.)
// `path` records the column cuts made so far; every line gets it as its column
// label, so lines on the same side of every column gap share a label. Each cut
// gets its own number (`cuts.count`), so the right side of one split ("1R", e.g.
// Nature's abstract beside its sidebar) never shares a label with the right side
// of another split further down the page ("2R", the introduction's right column).
function xyCut(
  lines: Line[],
  minGap: number,
  path = '',
  cuts = { count: 0 }
): Line[] {
  if (lines.length <= 1) {
    lines.forEach((l) => (l.column = path));
    return lines;
  }

  // 1. Vertical cut: go through the lines from left to right, tracking how far
  // right the text reaches so far; a 3 pt+ gap before the next line starts = a cut.
  const byX = [...lines].sort((a, b) => a.x - b.x);
  let reach = byX[0].right;
  for (let i = 1; i < byX.length; i++) {
    if (byX[i].x - reach >= 3) {
      const id = ++cuts.count;
      return [
        ...xyCut(byX.slice(0, i), minGap, `${path}${id}L`, cuts),
        ...xyCut(byX.slice(i), minGap, `${path}${id}R`, cuts),
      ];
    }
    reach = Math.max(reach, byX[i].right);
  }

  // 2. Horizontal cut: the same idea from top to bottom. A line covers roughly
  // from 0.25 × its size below its baseline to 0.8 × its size above it.
  const top = (l: Line) => l.y + l.size * 0.8;
  const bottom = (l: Line) => l.y - l.size * 0.25;
  const byY = [...lines].sort((a, b) => top(b) - top(a)); // highest first
  let lowest = bottom(byY[0]);
  let bestGap = 0;
  let bestAt = -1;
  for (let i = 1; i < byY.length; i++) {
    const gap = lowest - top(byY[i]);
    if (gap >= minGap && gap > bestGap) {
      bestGap = gap;
      bestAt = i;
    }
    lowest = Math.min(lowest, bottom(byY[i]));
  }
  if (bestAt > 0) {
    // A horizontal cut keeps the same column label: the column carries on.
    return [
      ...xyCut(byY.slice(0, bestAt), minGap, path, cuts),
      ...xyCut(byY.slice(bestAt), minGap, path, cuts),
    ];
  }

  // 3. A single column: top to bottom (and left to right within a row).
  // CHANGED: pieces less than 1 pt apart in height count as the same row, so
  // they're ordered left to right. (Two halves of one Frontiers line differed by
  // a tiny fraction of a point, and the right half was read first.)
  lines.forEach((l) => (l.column = path));
  return [...lines].sort((a, b) =>
    Math.abs(a.y - b.y) < 1 ? a.x - b.x : b.y - a.y
  );
}

function orderPage(lines: Line[], bodySize: number): Line[] {
  // xyCut also labels each line's column, used later to measure indents and
  // line gaps (lines are only compared with lines in the same column).
  // Minimum horizontal gap: 0.6 × body size. The ordinary gap between lines is
  // about 0.25 × body size; the gap under a page-wide caption can be under 1 ×
  // (PNAS: 9.0 pt at 10 pt text), so 0.6 sits safely between the two.
  // Then rejoin any line that was cut into pieces on one row (see mergeRowPieces).
  return mergeRowPieces(xyCut(lines, bodySize * 0.6));
}

// ==========================================================================
// STEP 2: DROP RUNNING HEADERS, FOOTERS AND PAGE NUMBERS
// ==========================================================================
// A line that appears on many pages ("Cell Reports 42, 112345") is junk.
// Digits become "#" first, so "Page 3" and "Page 4" count as the same line.

function removeRepeatedLines(lines: Line[], pageCount: number): Line[] {
  // CHANGED: the key keeps LETTERS only. Nature alternates its header between
  // "Nature | Vol 650 | 12 February 2026 | 429" and "430 | Nature | Vol 650 | …",
  // and both become "naturevolfebruary", so they count as one repeated line.
  const keyOf = (line: Line) => line.text.toLowerCase().replace(/[^a-z]/g, '');

  const pagesByKey = new Map<string, Set<number>>();
  lines.forEach((line) => {
    const pages = pagesByKey.get(keyOf(line)) ?? new Set<number>();
    pages.add(line.page);
    pagesByKey.set(keyOf(line), pages);
  });

  // CHANGED: a quarter of the pages (was half). Nature prints "Article" on every
  // other page, and Extended Data pages at the end dilute the count further.
  const limit = Math.max(3, pageCount * 0.25);

  return lines.filter((line) => {
    // CHANGED: lines with fewer than 3 letters (page numbers, panel letters, and
    // also the scraps of a widely spaced line: "at", "E15.5") are NOT dropped
    // here any more. They're dropped after the scraps are rejoined (pdfToReading).
    if (countLetters(line.text) < 3) return true;
    const spread = pagesByKey.get(keyOf(line))?.size ?? 0;
    return spread < limit;
  });
}

// NEW: drop text that sits wholly in the left margin, e.g. PLOS's sidebar
// (citation, editor, dates, funding), which runs down the left of pages 1–2.
// "The margin" = left of where the paper's body text usually starts.
function removeMarginLines(lines: Line[], bodySize: number): Line[] {
  const bodyStarts = lines
    .filter((l) => Math.abs(l.size - bodySize) <= bodySize * 0.1)
    .map((l) => Math.round(l.x));

  // CHANGED: the LEFTMOST common left edge, not the most common one. On a
  // two-column page there are two common edges (Frontiers: x 45 and x 306), and
  // if the right column happened to have more lines, the whole left column was
  // treated as "margin" and thrown away. An edge counts as common if at least
  // 10% of body lines start there.
  const counts = new Map<number, number>();
  bodyStarts.forEach((x) => addTo(counts, x, 1));
  const common = [...counts.entries()] // [x, count] pairs
    .filter(([, count]) => count >= bodyStarts.length * 0.1)
    .map(([x]) => x);
  const textLeft =
    common.length > 0 ? Math.min(...common) : mostCommon(bodyStarts);
  // A line that ENDS before the text starts (with 5 pt slack) is margin text.
  // NEW (bug fix): unless it's BIGGER than body text. Europe PMC author manuscripts
  // set "Abstract" and "Methods" (12 pt) out to the left of the 10 pt body text,
  // and they were thrown away as margin text. Sidebars like PLOS's are small print.
  return lines.filter(
    (l) => l.right >= textLeft - 5 || l.size >= bodySize * 1.1
  );
}

// ==========================================================================
// MEASUREMENTS USED BY STEPS 3 AND 4
// ==========================================================================

// The size and font that hold the most letters in a group of lines: its normal text.
// Measured per section, because some journals print Methods smaller than Results.
function dominantStyle(lines: Line[]): { size: number; font: string } {
  const lettersBySize = new Map<number, number>();
  lines.forEach((l) =>
    addTo(lettersBySize, Math.round(l.size * 2) / 2, l.text.length)
  );
  const size = biggestKey(lettersBySize, 10);

  // The main font among lines of that size.
  const lettersByFont = new Map<string, number>();
  lines
    .filter((l) => Math.abs(l.size - size) <= 0.5)
    .forEach((l) => addTo(lettersByFont, l.font, l.text.length));

  return { size, font: biggestKey(lettersByFont, '') };
}

interface ColumnShape {
  left: number;
  width: number;
}

// The left edge and width of each column on each page, keyed by columnKey().
// CHANGED: measured from body-size lines only. A long figure caption can start
// further left than the text (PLOS: caption at x=144, text at x=200); if the
// caption counted, every text line would look indented and become its own paragraph.
function measureColumns(
  lines: Line[],
  bodySize: number
): Map<string, ColumnShape> {
  const bodyLines = lines.filter(
    (l) => Math.abs(l.size - bodySize) <= bodySize * 0.1
  );
  const groups = new Map<string, Line[]>();
  bodyLines.forEach((line) => {
    const group = groups.get(columnKey(line)) ?? [];
    group.push(line);
    groups.set(columnKey(line), group);
  });

  // The left edge is where MOST lines start, so an indented line doesn't move it.
  const shapes = new Map<string, ColumnShape>();
  groups.forEach((group, key) => {
    const left = mostCommon(group.map((l) => Math.round(l.x)));
    const right = Math.max(...group.map((l) => l.right));
    shapes.set(key, { left, width: right - left });
  });
  return shapes;
}

// The normal distance from one line to the next, so we can spot a bigger gap.
function findLineSpacing(lines: Line[], bodySize: number): number {
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const above = lines[i - 1];
    const below = lines[i];
    if (columnKey(above) !== columnKey(below)) continue;
    const gap = above.y - below.y;
    if (gap > 0 && gap < bodySize * 3) gaps.push(gap);
  }
  return median(gaps) || bodySize * 1.2;
}

// ==========================================================================
// STEP 3: FIND THE STANDARD HEADINGS, AND CUT THE PAPER INTO BLOCKS
// ==========================================================================

// Strip numbering ("2.", "2.1", "II.") and a trailing "." or ":" from a heading.
function cleanHeading(text: string): string {
  return text
    .replace(/^(\d+(\.\d+)*\.?|[ivx]+\.)\s+/i, '')
    .replace(/[.:]$/, '')
    .trim();
}

// Which standard heading do these words name, if any?
function kindOfWords(text: string): HeadingKind | null {
  const words = cleanHeading(text);
  if (ABSTRACT_HEADING.test(words)) return 'abstract';
  if (MAIN_HEADING.test(words)) return 'main';
  if (SKIP_HEADING.test(words)) return 'skip';
  return null;
}

// Is this line one of the standard headings? Returns its kind, or null.
function headingKind(line: Line, bodySize: number): HeadingKind | null {
  // Short, and not smaller than body text (so a tiny "Methods" inside a figure doesn't count).
  if (line.text.length > 60 || line.size < bodySize * 0.9) return null;
  return kindOfWords(line.text);
}

// NEW: a standard heading set run-in, at the start of a line of body text:
// "ACKNOWLEDGMENTS. Anika Damm would like…". The lead is in its own font and
// ends with "."; matching a standard name exactly is strong enough, whatever its size.
function runInHeadingKind(line: Line): HeadingKind | null {
  if (!line.lead || !line.rest || !/\.$/.test(line.lead.text)) return null;
  return kindOfWords(line.lead.text);
}

// How a heading is shown: "INTRODUCTION" → "Introduction", "STAR★METHODS" → "STAR Methods".
function displayHeading(text: string): string {
  const words = cleanHeading(text);
  if (/^star\W*methods$/i.test(words)) return 'STAR Methods';
  if (words === words.toUpperCase())
    return words[0] + words.slice(1).toLowerCase();
  return words;
}

// Walks every line once. Each standard heading starts a new block; every other
// line joins the current block.
function splitIntoBlocks(lines: Line[], bodySize: number): Block[] {
  const blocks: Block[] = [{ kind: 'front', heading: '', lines: [] }];
  let current = blocks[0]; // where lines go right now
  let beforeBox: Block | null = null; // NEW: the block a sidebar box interrupted
  let boxColumn = ''; // NEW: the page + column the box sits in
  let boxIsFootnote = false; // NEW (bug fix): true when the "box" is small-print footnotes
  let lastLine: Line | null = null;

  for (const line of lines) {
    // NEW: we're in a sidebar box and the column has changed → the box is over,
    // so go back to the block it interrupted.
    // NEW (bug fix): a footnote box is also over when body-size text comes back.
    const footnoteOver = boxIsFootnote && line.size >= bodySize * 0.9;
    if (beforeBox && (columnKey(line) !== boxColumn || footnoteOver)) {
      current = beforeBox;
      beforeBox = null;
      boxIsFootnote = false;
    }

    const kind = headingKind(line, bodySize);
    const runInKind = kind ? null : runInHeadingKind(line);

    if (kind || runInKind) {
      const headingText = kind ? line.text : line.lead!.text; // "!" = "I know lead exists here"
      const block: Block = {
        kind: (kind ?? runInKind)!,
        heading: displayHeading(headingText),
        lines: [],
      };

      // NEW: a box set in a different column from the text before it is a sidebar.
      const isSidebarBox =
        block.kind === 'skip' &&
        BOX_HEADING.test(cleanHeading(headingText)) &&
        lastLine !== null &&
        columnKey(lastLine) !== columnKey(line);
      // NEW (bug fix): a skipped section whose heading is run-in at the start of a
      // SMALL-PRINT line is a footnote, e.g. "Data availability. Microarray data…"
      // at the foot of a Europe PMC manuscript's first page. It must only swallow
      // the small print after it; before, it swallowed the entire main text,
      // because no other standard heading came until "Extended Data".
      const isFootnote =
        block.kind === 'skip' &&
        runInKind !== null &&
        line.size < bodySize * 0.9;

      if (isSidebarBox || isFootnote) {
        // If we're already inside a box, keep the block from BEFORE that box.
        beforeBox = beforeBox ?? current;
        boxColumn = columnKey(line);
        boxIsFootnote = isFootnote;
      } else {
        beforeBox = null;
        boxIsFootnote = false;
      }

      blocks.push(block);
      current = block;
      // A run-in heading's body text belongs to its new block, minus the heading words.
      if (runInKind)
        current.lines.push({
          ...line,
          text: line.rest,
          lead: undefined,
          rest: '',
        });
    } else {
      current.lines.push(line);
    }
    lastLine = line;
  }
  return blocks;
}

// ==========================================================================
// STEP 4: READ ONE BLOCK → SUBHEADINGS AND PARAGRAPHS
// ==========================================================================

// Things every block needs to share: measurements of the whole paper, and the
// id counters (so ids stay unique across blocks: p1, p2… s1, s2…).
interface Shared {
  columns: Map<string, ColumnShape>;
  lineSpacing: number;
  paperStyle: { size: number; font: string }; // the whole paper's normal text
  ids: { paragraph: number; section: number };
}

function readBlock(lines: Line[], shared: Shared): Item[] {
  const { columns, lineSpacing, ids } = shared;
  // This section's OWN normal text size and font. A very short section
  // (a few lines) is too small to measure reliably, so it uses the whole paper's.
  const letters = lines.reduce((sum, l) => sum + l.text.length, 0);
  const { size: textSize, font: textFont } =
    letters >= 500 ? dominantStyle(lines) : shared.paperStyle;

  // NEW: does this line START with a run-in subheading? If so, split it.
  //   "Extraction. S. alba seeds…"
  //   "Downregulation of sugr-1 Inhibits Host invasion. Given that…"  (italic inside)
  //   "H. glycines SUGR Homology. The H. glycines SUGR-1 homolog…"     (italic first)
  // We add up the line's font runs from the start, as long as they are NOT the
  // section's text font, and stop at the first point where the text so far
  // ends with "." and there's more text after it.
  interface RunIn {
    heading: string;
    rest: string;
    headingFont: string; // the font of the heading's LAST run (the bold one)
    restFont: string;
  }
  // `continuing` = true when heading lines are already being collected above:
  // then this line can be the heading's LAST line and may start in lowercase
  // ("…human and mouse geni-" / "tal tubercle. We conducted…").
  function splitRunIn(l: Line, continuing = false): RunIn | null {
    if (l.runs.length < 2 || CAPTION_START.test(l.text)) return null; // "Fig. 1." is a caption
    let heading = '';
    for (let k = 0; k < l.runs.length - 1; k++) {
      const run = l.runs[k];
      if (run.font === textFont) return null; // reached body text without finding "."
      heading += run.text;
      const t = heading.trim();
      if (/\.$/.test(t)) {
        const rest = l.runs
          .slice(k + 1)
          .map((r) => r.text)
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        const isHeading =
          rest !== '' &&
          (continuing || /^[A-Z0-9]/.test(t)) &&
          t.length <= 150 &&
          countLetters(t) >= 3 &&
          !/^[A-Z]\.\s?[a-z]+\.$/.test(t); // "H. schachtii." is a species, not a heading
        return isHeading
          ? {
              heading: t,
              rest,
              headingFont: run.font,
              restFont: l.runs[k + 1].font,
            }
          : null;
      }
    }
    return null;
  }
  const hasRunInLead = (l: Line) => splitRunIn(l) !== null;

  // NEW: the fonts this section uses for run-in subheadings. A line written
  // ENTIRELY in one of them is part of a heading too, even if it's small: PNAS
  // sets subheadings at 8 pt (body text is 10 pt), and long ones wrap over
  // several lines before the body text starts.
  const headingFonts = new Set<string>();
  lines.forEach((l) => {
    const runIn = splitRunIn(l);
    if (runIn) headingFonts.add(runIn.headingFont);
  });
  const inHeadingFont = (l: Line) =>
    headingFonts.has(l.font) && l.fontShare >= 0.9;

  const items: Item[] = [];
  let paragraphText = '';
  let paragraphPage = 1;
  let headingLines: Line[] = []; // the subheading being collected (it may wrap onto 2 lines)
  let inCaption = false; // true while skipping a figure or table caption
  let captionPrev: Line | null = null; // NEW: the previous caption line
  let bulletX: number | null = null; // NEW: where the current list item's "•" sits (null = not a list item)
  let prev: Line | null = null; // the previous line we kept

  // ---------- Building blocks ----------

  function finishParagraph() {
    const text = paragraphText.trim();
    paragraphText = '';
    if (!text) return;
    items.push({
      type: 'paragraph',
      paragraph: {
        id: `p${++ids.paragraph}`, // ++x adds 1 FIRST, so ids start at p1
        spans: [{ text, kind: 'text' }], // one plain span; Step 5 splits out "Fig. 2B"
        pageNumber: paragraphPage,
      },
    });
  }

  // Adds a line to the paragraph, rejoining hyphenated words ("differen-" + "tiation").
  function appendLine(line: Line) {
    if (!paragraphText) {
      paragraphText = line.text;
      paragraphPage = line.page;
      bulletX = BULLET.test(line.text) ? line.x : null; // NEW: is this paragraph a list item?
      return;
    }
    if (/[a-z]-$/i.test(paragraphText) && /^[a-z]/.test(line.text)) {
      paragraphText = paragraphText.slice(0, -1) + line.text;
    } else if (/[_/]$/.test(paragraphText)) {
      paragraphText += line.text; // NEW: "Hsc_" + "gene_14352" → "Hsc_gene_14352" (no space)
    } else {
      paragraphText += ' ' + line.text;
    }
  }

  // The lines collected as a "subheading" were really the start of a bold
  // paragraph: move them into the paragraph, and leave it open so the
  // following lines carry on into it.
  function headingToParagraph() {
    finishParagraph();
    headingLines.forEach(appendLine);
    headingLines = [];
  }

  // Joins heading lines. A line ending in "-" joins with no space:
  //   "geni-" + "tal tubercle"            → "genital tubercle" (lowercase next: a split word)
  //   "Endothelial-to-" + "Haematopoietic" → keeps the hyphen (capital next: a real hyphen)
  // A final "." is removed: "Extraction." is shown as "Extraction".
  function joinHeading(texts: string[]): string {
    const joined = texts.reduce((all, t) => {
      if (all === '') return t;
      if (/[a-z]-$/i.test(all) && /^[a-z]/.test(t)) return all.slice(0, -1) + t;
      return all + (all.endsWith('-') ? '' : ' ') + t;
    }, '');
    return joined.replace(/\s+/g, ' ').replace(/\.$/, '').trim(); // "In  Situ" → "In Situ"
  }

  function finishHeading() {
    if (headingLines.length === 0) return;
    const text = joinHeading(headingLines.map((l) => l.text));

    if (text.length > 200 || headingLines.length > 3) {
      // Too long for a heading: it's a paragraph set in bold (e.g. Nature's abstract).
      headingToParagraph();
      finishParagraph();
    } else {
      items.push({ type: 'heading', text });
    }
    headingLines = [];
  }

  // ---------- Tests ----------

  // Does `line` begin a new paragraph, given the line before it?
  function startsNewParagraph(line: Line, previous: Line): boolean {
    // Size changed. CHANGED: 10% (was 15%). Nature's abstract is 9.5 pt above
    // 8.3 pt text, a 14% difference that used to be missed.
    if (Math.abs(line.size - previous.size) > textSize * 0.1) return true;

    // NEW: a clear gap above this line, measured even across "columns", as long
    // as the two lines overlap side to side (Nature's wide abstract sits above
    // the left column of the introduction). Moving up to the top of the next
    // column isn't a gap: that line is HIGHER on the page, so the gap is negative.
    const overlapsSideways = line.x < previous.right && previous.x < line.right;
    if (
      line.page === previous.page &&
      overlapsSideways &&
      previous.y - line.y > lineSpacing * 1.5
    ) {
      return true;
    }

    // Switching between the normal font and a line that is ENTIRELY another font
    // (regular authors → bold abstract, bold abstract → regular text) starts a
    // new paragraph. "Entirely" (90%+) matters: a short last line like
    // "schachtii [25]." is mostly italic, but it still belongs to its paragraph.
    // CHANGED: only when the previous line looks like a paragraph's end (ends a
    // sentence, or stops short). Otherwise a sentence set in italics, filling
    // whole lines in the middle of a paragraph (Frontiers), split the paragraph.
    const fullyOther = (l: Line) => l.font !== textFont && l.fontShare >= 0.9;
    const prevShapeForFont = columns.get(columnKey(previous));
    const prevLooksFinished =
      /[.!?:]["')\]]?$/.test(previous.text) ||
      (prevShapeForFont !== undefined &&
        previous.right - prevShapeForFont.left < prevShapeForFont.width * 0.8);
    if (
      line.font !== previous.font &&
      (fullyOther(line) || fullyOther(previous)) &&
      prevLooksFinished
    ) {
      return true;
    }

    // Indented. CHANGED (bug fix): not when the line is lined up exactly with the
    // line above it in the same column. That's a whole block set in from the edge
    // (Europe PMC sets the abstract 18 pt in from the authors), and every one of its
    // lines used to become its own paragraph. A real first-line indent sticks out
    // from the line above it.
    const shape = columns.get(columnKey(line));
    const linedUpWithAbove =
      columnKey(line) === columnKey(previous) &&
      Math.abs(line.x - previous.x) < 1;
    if (shape && line.x - shape.left > textSize * 0.6 && !linedUpWithAbove)
      return true;

    if (
      columnKey(line) === columnKey(previous) &&
      previous.y - line.y > lineSpacing * 1.5
    ) {
      return true; // extra space above
    }

    // The previous line ended a sentence AND stopped well short of the column edge.
    const prevShape = columns.get(columnKey(previous));
    const endsSentence = /[.!?:]["')\]]?$/.test(previous.text);
    const isShort = prevShape
      ? previous.right - prevShape.left < prevShape.width * 0.8
      : false;
    return endsSentence && isShort;
  }

  // Could this line be part of a subheading?
  // Either clearly BIGGER than the section's text, or the SAME size in a
  // DIFFERENT font (bold). Body lines with a few italic gene names still count
  // as the normal font, because the line's font is whichever holds most letters.
  function looksLikeSubheading(line: Line): boolean {
    if (!/^[A-Z0-9]/.test(line.text) || line.text.length > 150) return false;
    if (CAPTION_START.test(line.text)) return false;
    // NEW: written entirely in this section's run-in heading font → a heading line,
    // even if it ends in "," (a long heading wrapping: "…Inside Plant Roots,").
    if (inHeadingFont(line)) return true;
    if (/[,;]$/.test(line.text)) return false;

    const bigger = line.size >= textSize * 1.1;
    const boldSameSize =
      line.font !== textFont &&
      line.fontShare >= 0.9 && // the WHOLE line is in the other font, not just a gene name
      Math.abs(line.size - textSize) <= textSize * 0.1;
    return bigger || boldSameSize;
  }

  // Is `line` the second line of the subheading above it (a heading that wrapped)?
  // Only if it's in the same font and size, in the same column, right underneath.
  function continuesHeading(line: Line, above: Line): boolean {
    // NEW: two lines both in run-in heading fonts belong together, even if the
    // fonts differ (PNAS mixes bold and bold-italic) or a hyphen changed the size.
    const bothHeadingFont = inHeadingFont(line) && inHeadingFont(above);
    return (
      (bothHeadingFont ||
        (line.font === above.font && Math.abs(line.size - above.size) < 0.5)) &&
      columnKey(line) === columnKey(above) &&
      above.y - line.y <= above.size * 1.6
    );
  }

  // ---------- The walk ----------

  for (const line of lines) {
    // Smaller than this section's normal text: captions, footnotes, text inside
    // figures, affiliations. Never main text, so skip it.
    // NEW exception: small lines that are (or start with) a run-in heading.
    const isHeadingText = inHeadingFont(line) || hasRunInLead(line);
    if (line.size < textSize * 0.9 && !isHeadingText) continue;

    // Still inside a caption? Keep skipping until a visible break from the
    // caption line above. CHANGED: caption lines are compared with each other
    // (captionPrev), and `prev` keeps pointing at the body text BEFORE the
    // figure, so a paragraph interrupted by a figure carries on after it.
    if (inCaption && captionPrev) {
      if (!startsNewParagraph(line, captionPrev)) {
        captionPrev = line;
        continue;
      }
      inCaption = false;
    }

    // Is there a visible paragraph break between the previous line and this one?
    let breaks = !prev || startsNewParagraph(line, prev);

    // NEW: bulleted lists. A "•" always starts a new item. Inside an item, a line
    // lined up with the item's text (just right of the "•") carries the item on,
    // even though it looks indented compared with the column.
    if (BULLET.test(line.text)) {
      breaks = true;
    } else if (
      bulletX !== null &&
      prev &&
      line.x > bulletX + 1 &&
      line.x - bulletX < textSize * 2 &&
      columnKey(line) === columnKey(prev) &&
      prev.y - line.y <= lineSpacing * 1.5
    ) {
      breaks = false;
    }
    // A new paragraph starts at a break, or when nothing is being collected
    // (e.g. right after a subheading).
    const isNewParagraph = breaks || !paragraphText;

    // A caption starts here: skip it (Step 4 will move captions into the Figures panel).
    // CHANGED: checked first, so a bold "Fig. 1." isn't taken for a run-in heading,
    // and the paragraph being collected is left open (see above).
    if (isNewParagraph && CAPTION_START.test(line.text)) {
      finishHeading();
      inCaption = true;
      captionPrev = line;
      continue;
    }

    // NEW: a run-in subheading. Any heading lines just above it are its first
    // lines (a heading that wrapped). Heading → its own item; the rest of the
    // line starts the paragraph underneath.
    const continuing = headingLines.length > 0;
    const runIn =
      isNewParagraph || continuing ? splitRunIn(line, continuing) : null;
    if (runIn) {
      let texts = headingLines.map((l) => l.text);
      const lastAbove = headingLines[headingLines.length - 1];
      headingLines = [];
      finishParagraph();
      // Heading lines above are a complete heading of their own, one level up, if
      // they already END with "." ("Effectostimulin Extraction and Associated
      // Analyses." then "Extraction. …"), or if they're in a DIFFERENT font
      // (Nature: "Analysis of scRNA-seq data" in a bigger bold, then
      // "Per-library analyses. …") → two headings.
      // (A different font counts only if it ISN'T one of this section's run-in
      // heading fonts: PNAS mixes bold and bold-italic within ONE heading.)
      const separate =
        lastAbove &&
        (/\.$/.test(lastAbove.text.trim()) ||
          !headingFonts.has(lastAbove.font));
      if (texts.length > 0 && separate) {
        items.push({ type: 'heading', text: joinHeading(texts) });
        texts = [];
      }
      items.push({
        type: 'heading',
        text: joinHeading([...texts, runIn.heading]),
      });
      // The body part of the line, as a line of its own ("{ ...line, … }" = a copy
      // with some fields changed). It's also what the NEXT line is compared with.
      // It counts as the section's normal font, even if it starts with an italic
      // word, so the next line isn't mistaken for a new paragraph.
      // (Its size counts as the section's text size too: a long small-print
      // heading can now make the whole line's size small.)
      const bodyPart: Line = {
        ...line,
        text: runIn.rest,
        font: textFont,
        fontShare: 1,
        size: textSize,
      };
      appendLine(bodyPart);
      prev = bodyPart;
      continue;
    }

    // NEW: the second line of a BIG subheading that wrapped, even if it starts in
    // lowercase ("Common Lymphatic Genes Are Expressed" / "in the Placenta").
    // Same size and font as the heading line above, right underneath it.
    const lastHeadingLine = headingLines[headingLines.length - 1];
    if (
      lastHeadingLine &&
      lastHeadingLine.size >= textSize * 1.1 &&
      line.text.length <= 150 &&
      continuesHeading(line, lastHeadingLine)
    ) {
      headingLines.push(line);
      prev = line;
      continue;
    }

    // A subheading line: it must stand on its own (start a new paragraph),
    // or continue a subheading we're already collecting.
    if (
      looksLikeSubheading(line) &&
      (isNewParagraph || headingLines.length > 0)
    ) {
      const last = headingLines[headingLines.length - 1];
      if (last && !continuesHeading(line, last)) finishHeading(); // a NEW subheading
      if (headingLines.length === 0) finishParagraph();
      headingLines.push(line);
      prev = line;
      continue;
    }

    // An ordinary line right after "subheading" lines, in the SAME font with no
    // break, means those lines were a bold paragraph all along (a heading never
    // runs straight on into a lowercase line).
    const lastHeading = headingLines[headingLines.length - 1];
    if (lastHeading && !breaks && line.font === lastHeading.font) {
      headingToParagraph();
      appendLine(line);
      prev = line;
      continue;
    }

    finishHeading(); // otherwise, an ordinary line ends the subheading

    if (isNewParagraph) finishParagraph();

    appendLine(line);
    prev = line;
  }

  finishHeading();
  finishParagraph();
  return items;
}

// Turns a list of items into a Section: paragraphs before the first subheading
// belong to the section itself; each subheading starts a subsection.
function buildSection(heading: string, items: Item[], shared: Shared): Section {
  const section: Section = {
    id: `s${++shared.ids.section}`,
    heading,
    level: 1,
    paragraphs: [],
    subsections: [],
  };

  let current = section; // where paragraphs go right now
  for (const item of items) {
    if (item.type === 'heading') {
      current = {
        id: `s${++shared.ids.section}`,
        heading: item.text,
        level: 2,
        paragraphs: [],
        subsections: [],
      };
      section.subsections.push(current);
    } else {
      current.paragraphs.push(item.paragraph);
    }
  }
  return section;
}

// Does a paragraph read like an abstract? (For journals that print it with no heading.)
//   long, ends a sentence, and not comma-heavy like an affiliation list.
function looksLikeAbstract(text: string): boolean {
  const commas = (text.match(/,/g) ?? []).length;
  return (
    text.length >= 500 && /[.!?]$/.test(text) && commas / text.length < 0.03
  );
}

// NEW (bug fix): splits the main text off an "Abstract" block that swallowed it.
// Nature letters have no "Introduction" or "Results" heading, so when the PDF
// prints an "Abstract" heading (Europe PMC author manuscripts do), everything up
// to "Methods" lands in the abstract block. But these abstracts are set as a
// block with its OWN left edge (x = 108, while the main text starts at x = 150),
// so the abstract ends where two text lines in a row start at a new left edge.
// Two in a row, so a single indented first line of a paragraph doesn't count.
// Only tried when the block is too long to be just an abstract (abstracts are at
// most ~3000 characters), so an abstract set in two columns isn't cut in half.
function splitOffMainText(block: Block, bodySize: number): Block[] {
  const lines = block.lines;
  const isText = (l: Line) => l.size >= bodySize * 0.9; // skip footnotes and captions
  const letters = lines
    .filter(isText)
    .reduce((n, l) => n + countLetters(l.text), 0);
  const first = lines.find(isText);
  if (!first || letters < 3000) return [block];

  const insetX = first.x; // the abstract's own left edge
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isText(line) || Math.abs(line.x - insetX) < 2) continue; // still the abstract

    // `line` starts somewhere else. Does the next text line start there too?
    const next = lines.slice(i + 1).find(isText);
    if (next && Math.abs(next.x - line.x) < 2) {
      return [
        { ...block, lines: lines.slice(0, i) }, // the abstract
        { kind: 'main', heading: '', lines: lines.slice(i) }, // unheaded main text
      ];
    }
  }
  return [block];
}

// ==========================================================================
// PUTTING IT TOGETHER
// ==========================================================================

function assemble(
  lines: Line[],
  bodySize: number
): { abstract: Paragraph[]; sections: Section[] } {
  const shared: Shared = {
    columns: measureColumns(lines, bodySize),
    lineSpacing: findLineSpacing(lines, bodySize),
    paperStyle: dominantStyle(lines),
    ids: { paragraph: 0, section: 0 },
  };

  // CHANGED (bug fix): an abstract block may turn into two blocks (see splitOffMainText).
  // flatMap = map, where each call returns a LIST, then join all the lists into one.
  const blocks = splitIntoBlocks(lines, bodySize).flatMap((block) =>
    block.kind === 'abstract' ? splitOffMainText(block, bodySize) : [block]
  );
  const hasAbstractHeading = blocks.some((b) => b.kind === 'abstract');

  const abstract: Paragraph[] = [];
  const sections: Section[] = [];

  for (const block of blocks) {
    // References, Acknowledgements, Highlights…: not wanted.
    if (block.kind === 'skip') continue;

    const items = readBlock(block.lines, shared);

    if (block.kind === 'abstract') {
      // Keep the paragraphs only (a structured abstract's subheadings are dropped).
      items.forEach((item) => {
        if (item.type === 'paragraph') abstract.push(item.paragraph);
      });
      continue;
    }

    if (block.kind === 'main') {
      sections.push(buildSection(block.heading, items, shared));
      continue;
    }

    // The 'front' block (everything before the first standard heading).
    // With an Abstract heading, it's only title, authors and affiliations: ignore it.
    if (hasAbstractHeading) continue;

    // No Abstract heading (Nature, Science): the abstract is the first paragraph
    // that reads like one. What comes after it, up to the first standard heading,
    // is the unheaded main text (Nature has no "Introduction" or "Results" headings),
    // so it's kept as a section with no heading. What comes before it is ignored.
    const start = items.findIndex(
      (item) =>
        item.type === 'paragraph' &&
        looksLikeAbstract(plainText(item.paragraph))
    );
    if (start === -1) continue; // no abstract found: ignore the front matter

    const found = items[start];
    if (found.type === 'paragraph') abstract.push(found.paragraph); // check `type` again so TypeScript knows

    const rest = items.slice(start + 1); // slice = copy from start+1 to the end
    if (rest.length > 0) sections.push(buildSection('', rest, shared));
  }

  // NEW: unheaded text after the abstract and BEFORE a "Results" heading is the
  // introduction (PNAS, Science), so label it. Nature has no "Results" heading
  // (its unheaded text is introduction and results together), so it stays unlabelled.
  const first = sections[0];
  if (
    first &&
    first.heading === '' &&
    sections.some((s) => /^results/i.test(s.heading))
  ) {
    first.heading = 'Introduction';
  }

  return { abstract, sections };
}

// ==========================================================================
// NEW (Step 4): FIGURE AND TABLE CAPTIONS → WHERE TO CROP
// ==========================================================================

// A page's size in PDF points.
interface PageSize {
  width: number;
  height: number;
}

// Joins caption lines, rejoining words split by a line-end hyphen.
function joinCaption(texts: string[]): string {
  return texts.reduce((all, t) => {
    if (all === '') return t;
    if (/[a-z]-$/i.test(all) && /^[a-z]/.test(t)) return all.slice(0, -1) + t;
    return `${all} ${t}`;
  }, '');
}

// The middle value of a list (0 if empty).
function middleValue(values: number[]): number {
  return median(values);
}

/**
 * Finds every figure and table caption, and works out where its picture is.
 *   Figures: the picture is ABOVE the caption, up to the nearest line of prose
 *            (or the top of the page).
 *   Tables:  the table is BELOW the caption (table captions sit on top), down
 *            to the nearest line of prose (or the bottom of the page).
 *   Width:   a caption spanning most of the page → the whole text width;
 *            otherwise the caption's own column.
 * "Prose" = a body-size line at least 70% as wide as a normal text line, so the
 * small labels INSIDE a figure don't count as the edge of the figure.
 */
function findFigures(
  lines: Line[],
  bodySize: number,
  pages: PageSize[]
): { figures: Figure[]; tables: Table[] } {
  const figures: Figure[] = [];
  const tables: Table[] = [];
  const seen = new Set<string>(); // keys already found ("fig1"…), so each is used once

  // The width of a normal line of text, measured across the WHOLE paper. (On a
  // page that holds only a figure, the "lines" are the figure's own labels.)
  const bodyLinesAll = lines.filter(
    (l) => Math.abs(l.size - bodySize) <= bodySize * 0.1
  );
  const normalWidth = middleValue(bodyLinesAll.map((l) => l.right - l.x));

  // The text area's left and right edges, also across the whole paper. The 5th
  // and 95th percentiles ignore the odd stray line far out in a margin.
  const sortedLefts = bodyLinesAll.map((l) => l.x).sort((a, b) => a - b);
  const sortedRights = bodyLinesAll.map((l) => l.right).sort((a, b) => a - b);
  const textArea = {
    left: sortedLefts[Math.floor(sortedLefts.length * 0.05)] ?? 0,
    right: sortedRights[Math.floor(sortedRights.length * 0.95)] ?? 0,
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!CAPTION_START.test(line.text) || /^supplementary/i.test(line.text))
      continue;

    // A caption starts a block of its own: a new page or column, a different
    // size, a gap above, or smaller-than-body print. This leaves out a body
    // sentence that happens to begin "Figure 2. …" mid-paragraph.
    const prev = lines[i - 1];
    const startsBlock =
      !prev ||
      prev.page !== line.page ||
      prev.column !== line.column ||
      Math.abs(prev.size - line.size) > 0.5 ||
      prev.y - line.y > line.size * 1.8 ||
      line.size < bodySize * 0.95;
    if (!startsBlock) continue;

    const key = figureKey(line.text);
    if (!key) continue;

    // Already found? Normally skip it. But Nature's Extended Data figures say
    // "See next page for caption." under the picture; the real caption is the
    // NEXT occurrence, so take its text (keeping the picture's crop box).
    if (seen.has(key)) {
      const earlier = [...figures, ...tables].find((f) => f.id === key);
      if (earlier && /^see (the )?next page/i.test(earlier.caption)) {
        const texts = [line.text];
        for (let j = i + 1; j < lines.length; j++) {
          const above = lines[j - 1];
          const next = lines[j];
          const gap = above.y - next.y;
          if (
            next.page !== line.page ||
            next.column !== line.column ||
            Math.abs(next.size - line.size) > 0.5 ||
            gap <= 0 ||
            gap > above.size * 1.8 ||
            CAPTION_START.test(next.text)
          )
            break;
          texts.push(next.text);
        }
        earlier.caption = joinCaption(texts).replace(
          /^((extended\s+data\s+)?(fig(ure)?s?\.?|table)\s*S?\d+[A-Za-z]?)\s*[.:|]?\s*/i,
          ''
        );
      }
      continue;
    }
    seen.add(key);

    // Collect the caption: the lines right below, same page, column and size.
    const capLines = [line];
    for (let j = i + 1; j < lines.length; j++) {
      const above = capLines[capLines.length - 1];
      const next = lines[j];
      const gap = above.y - next.y;
      if (
        next.page !== above.page ||
        next.column !== above.column ||
        Math.abs(next.size - above.size) > 0.5 ||
        gap <= 0 ||
        gap > above.size * 1.8 ||
        CAPTION_START.test(next.text)
      ) {
        break;
      }
      capLines.push(next);
    }

    // Split "Fig. 1 | Runx1 expression…" into label "Fig. 1" and the caption text.
    const full = joinCaption(capLines.map((l) => l.text));
    const labelMatch = full.match(
      /^((extended\s+data\s+)?(fig(ure)?s?\.?|table)\s*S?\d+[A-Za-z]?)\s*[.:|]?\s*/i
    );
    const label = labelMatch ? labelMatch[1] : key;
    const caption = labelMatch ? full.slice(labelMatch[0].length) : full;

    const box = cropBox(
      capLines,
      key.includes('tab'),
      lines,
      bodySize,
      normalWidth,
      textArea,
      pages[line.page]
    );

    if (key.includes('tab')) {
      tables.push({ id: key, label, caption, pageNumber: line.page, box });
    } else {
      figures.push({ id: key, label, caption, pageNumber: line.page, box });
    }
  }

  return { figures, tables };
}

// Works out the crop box for one caption (see findFigures). Returns undefined
// when there's no sensible region (e.g. the figure is on a different page).
function cropBox(
  capLines: Line[],
  isTable: boolean,
  lines: Line[],
  bodySize: number,
  normalWidth: number, // NEW: a normal text line's width, from the whole paper
  textArea: { left: number; right: number }, // NEW: the text area's edges, from the whole paper
  page: PageSize | undefined
): FigureBox | undefined {
  if (!page) return undefined;
  const { width: W, height: H } = page;
  const first = capLines[0];
  const last = capLines[capLines.length - 1];

  const pageLines = lines.filter(
    (l) => l.page === first.page && !capLines.includes(l)
  );
  const bodyLines = pageLines.filter(
    (l) => Math.abs(l.size - bodySize) <= bodySize * 0.1
  );
  const prose = bodyLines.filter(
    (l) => l.right - l.x >= (normalWidth || W * 0.4) * 0.7
  );

  // ---------- Width ----------
  const capLeft = Math.min(...capLines.map((l) => l.x));
  const capRight = Math.max(...capLines.map((l) => l.right));
  // CHANGED: the paper's text area, not just this page's lines (a page holding
  // only a figure has no real text lines to measure).
  const textLeft = textArea.right > textArea.left ? textArea.left : capLeft;
  const textRight = textArea.right > textArea.left ? textArea.right : capRight;

  // Start with the caption's own width: its column, or the whole text width
  // when the caption itself spans most of the page. (Widened later if needed.)
  const wideCaption = capRight - capLeft > (textRight - textLeft) * 0.6;
  let x0: number;
  let x1: number;
  if (wideCaption) {
    x0 = Math.min(textLeft, capLeft);
    x1 = Math.max(textRight, capRight);
  } else {
    // The caption's column: body lines that overlap it side to side.
    const column = bodyLines.filter((l) => l.x < capRight && l.right > capLeft);
    x0 = Math.min(capLeft, ...column.map((l) => l.x));
    x1 = Math.max(capRight, ...column.map((l) => l.right));
  }
  const overlaps = (l: Line) => l.x < x1 && l.right > x0;

  // Things that end a crop. Prose always; for tables, also a heading just below
  // the table ("Statistical Analyses"). Not for figures: big titles INSIDE a
  // figure ("Placental Weight") would cut it short.
  const stops = isTable
    ? [...prose, ...pageLines.filter((l) => l.size >= bodySize * 1.15)]
    : prose;

  // ---------- Height (PDF y counts UP from the bottom) ----------
  let top: number;
  let bottom: number;
  if (!isTable) {
    // Figure: above the caption, up to the nearest prose line above it.
    const captionTop = first.y + first.size;
    const above = stops.filter(
      (l) => overlaps(l) && l.y - l.size * 0.3 > captionTop
    );
    const nearest = above.length ? Math.min(...above.map((l) => l.y)) : null;
    top = nearest !== null ? nearest - bodySize * 0.4 : H * 0.95;
    bottom = captionTop + 1;
  } else {
    // Table: below the caption, down to the nearest prose line below it.
    const captionBottom = last.y - last.size * 0.3;
    const below = stops.filter(
      (l) => overlaps(l) && l.y + l.size < captionBottom
    );
    const nearest = below.length
      ? Math.max(...below.map((l) => l.y + l.size))
      : null;
    top = captionBottom - 1;
    bottom = nearest !== null ? nearest + 2 : H * 0.05;
  }

  if (top - bottom < 40) return undefined; // too thin to be a figure

  // NEW: widen a narrow-caption crop to the whole text width, unless there's
  // prose BESIDE it (then it really is a one-column figure). Nature sets a
  // narrow caption in one column under a figure spanning the whole page.
  if (!wideCaption) {
    const beside = prose.filter((l) => {
      const lineTop = l.y + l.size * 0.8;
      const lineBottom = l.y - l.size * 0.25;
      const sideBySide = l.right <= x0 || l.x >= x1;
      return sideBySide && lineTop > bottom && lineBottom < top;
    });
    if (beside.length === 0) {
      x0 = Math.min(x0, textLeft);
      x1 = Math.max(x1, textRight);
    }
  }

  // Convert to fractions of the page, measured from the TOP-left (like highlight rects).
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const left = clamp((x0 - 4) / W);
  const right = clamp((x1 + 4) / W);
  const topFrac = clamp((H - top) / H);
  const bottomFrac = clamp((H - bottom) / H);
  return {
    x: left,
    y: topFrac,
    width: right - left,
    height: bottomFrac - topFrac,
  };
}

// ==========================================================================
// READING A PDF'S LAYOUT (shared by both exported functions)
// ==========================================================================

// CHANGED (Step 4): the page-reading part of pdfToReading, moved into its own
// function so findPdfFigures can use it too.
// Returns null for a PDF with (almost) no text: a scan.
async function readLayout(
  pdfUrl: string,
  onProgress?: (message: string) => void
): Promise<{ lines: Line[]; bodySize: number; pages: PageSize[] } | null> {
  // getDocument returns a "loading task"; its .promise gives the PDF.
  // We keep the task so we can release it at the end (works in every pdf.js version).
  const loadingTask = pdfjs.getDocument({ url: pdfUrl });
  const pdf = await loadingTask.promise;

  try {
    let lines: Line[] = [];
    const pages: PageSize[] = []; // NEW: each page's size, for crop boxes (index = page number)

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      onProgress?.(`Reading page ${pageNumber} of ${pdf.numPages}…`);

      const page = await pdf.getPage(pageNumber);
      const { width, height } = page.getViewport({ scale: 1 });
      pages[pageNumber] = { width, height };
      const content = await page.getTextContent();

      const items: PdfTextItem[] = [];
      for (const item of content.items) {
        if (isTextItem(item)) items.push(item);
      }

      lines = lines.concat(readPageLines(items, width, pageNumber));
    }

    // Almost no letters → a scanned PDF.
    const totalLetters = lines.reduce(
      (sum, l) => sum + countLetters(l.text),
      0
    );
    if (totalLetters < pdf.numPages * 100) return null;

    lines = removeRepeatedLines(lines, pdf.numPages);
    const bodySize = dominantStyle(lines).size;

    // Margin text goes FIRST, then each page's columns are worked out.
    lines = removeMarginLines(lines, bodySize);
    let ordered: Line[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const pageLines = lines.filter((l) => l.page === pageNumber);
      ordered = ordered.concat(orderPage(pageLines, bodySize));
    }

    // Drop lines with fewer than 3 letters (page numbers, lone panel letters,
    // axis numbers), now that scraps of widely spaced lines are rejoined.
    ordered = ordered.filter((l) => countLetters(l.text) >= 3);

    return { lines: ordered, bodySize, pages };
  } finally {
    loadingTask.destroy(); // release the PDF from memory
  }
}

// ==========================================================================
// THE EXPORTED FUNCTIONS
// ==========================================================================

/**
 * Convert a PDF (by its signed URL) into a ReadingDocument.
 * onProgress is optional: it's called with messages like "Reading page 3 of 12…".
 * The figures and tables come back with crop boxes but no pictures yet:
 * buildReadingDocument crops and saves them (cropFigures.ts).
 */
export async function pdfToReading(
  pdfUrl: string,
  onProgress?: (message: string) => void
): Promise<ReadingDocument> {
  // A small helper so both failure cases below build the same shape.
  const failed = (reason: string): ReadingDocument => ({
    version: READING_DOC_VERSION,
    status: 'failed',
    source: 'pdf',
    createdAt: Date.now(),
    reason,
  });

  const layout = await readLayout(pdfUrl, onProgress);
  if (!layout)
    return failed('This PDF has no text layer (it is probably a scan).');

  onProgress?.('Finding the sections…');
  const { abstract, sections } = assemble(layout.lines, layout.bodySize);

  // Nothing recognised at all → say so, rather than showing a blank page.
  if (abstract.length === 0 && sections.length === 0) {
    return failed(
      "Couldn't find this paper's sections (Abstract, Introduction, Results…) in the PDF."
    );
  }

  const { figures, tables } = findFigures(
    layout.lines,
    layout.bodySize,
    layout.pages
  );

  return {
    version: READING_DOC_VERSION,
    status: 'ready',
    source: 'pdf',
    createdAt: Date.now(),
    abstract,
    sections,
    figures, // CHANGED (Step 4)
    tables, // CHANGED (Step 4)
  };
}

/**
 * NEW (Step 4): just the figure and table captions and crop boxes from a PDF,
 * without converting the text. Used when the text came from online XML but
 * the figures still need cropping from your PDF.
 */
export async function findPdfFigures(
  pdfUrl: string
): Promise<{ figures: Figure[]; tables: Table[] }> {
  const layout = await readLayout(pdfUrl);
  if (!layout) return { figures: [], tables: [] };
  return findFigures(layout.lines, layout.bodySize, layout.pages);
}
