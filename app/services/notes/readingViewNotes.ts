// app/services/notes/readingNotes.ts
// NEW: everything about notes IN THE READING VIEW, in one place:
//   1. readingBlocks          → list every piece of text a note can sit in
//   2. locateNotesInReading   → find where each note is in the reading view
//   3. splitByMarks           → cut a piece of text into plain and highlighted parts
//   4. readReadingSelection   → turn the text you just selected into a PendingSelection
// 1–3 are pure functions (no React, no DOM). Only 4 touches the page.

import { Highlight, PendingSelection } from '../../types/paper';
import {
  Paragraph,
  ReadyReadingDocument,
  Section,
} from '../../types/readingDocument';
import { buildTextIndex, findText, startOfPiece, TextIndex } from './textMatch';

// ---------- 1. Blocks ----------

// Where a block is drawn: the main text, or a caption in one of the panel's tabs.
export type NotePlace = 'text' | 'figures' | 'tables';

// A "block" is one piece of text a note can be made in: a paragraph or a caption.
interface ReadingBlock {
  id: string; // the paragraph's id, or captionBlockId(...) for a caption
  text: string; // its plain text, exactly as drawn on screen
  place: NotePlace;
  pageNumber?: number; // PDF page, when known (PDF conversions only)
}

/**
 * Figures and paragraphs have separate id lists, so a caption gets a prefix
 * to make sure it can never clash with a paragraph id.
 */
export function captionBlockId(figureOrTableId: string): string {
  return `caption-${figureOrTableId}`;
}

/** A paragraph's plain text: all its spans joined (see Paragraph in readingDocument.ts). */
export function paragraphText(p: Paragraph): string {
  return p.spans.map((s) => s.text).join('');
}

/** Every block in reading order: abstract, sections, figure captions, table captions. */
function readingBlocks(doc: ReadyReadingDocument): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];

  const addParagraph = (p: Paragraph) =>
    blocks.push({ id: p.id, text: paragraphText(p), place: 'text', pageNumber: p.pageNumber });

  // Sections contain sections, so we walk them with a function that calls itself.
  const addSection = (s: Section) => {
    s.paragraphs.forEach(addParagraph);
    s.subsections.forEach(addSection);
  };

  doc.abstract.forEach(addParagraph);
  doc.sections.forEach(addSection);

  for (const f of doc.figures) {
    if (f.caption) {
      blocks.push({ id: captionBlockId(f.id), text: f.caption, place: 'figures', pageNumber: f.pageNumber });
    }
  }
  for (const t of doc.tables) {
    if (t.caption) {
      blocks.push({ id: captionBlockId(t.id), text: t.caption, place: 'tables', pageNumber: t.pageNumber });
    }
  }
  return blocks;
}

// ---------- 2. Locating notes ----------

/** One highlighted stretch inside one block, in that block's own character positions. */
export interface NoteMark {
  noteId: string;
  color: Highlight['color'];
  start: number;
  end: number; // not included, like slice()
}

export interface ReadingNoteSpots {
  // block id → the marks to draw in it
  marks: Record<string, NoteMark[]>;
  // note id → the first block it's in (used to jump to it)
  places: Record<string, { blockId: string; place: NotePlace }>;
}

/**
 * A good place to start looking for a note, so a short phrase that appears
 * twice is matched in the right spot.
 *   - Made in the reading view? Its anchor says exactly where.
 *   - Made in the PDF? Start at the first block from the same page (if known).
 */
function readingHint(
  h: Highlight,
  blocks: ReadingBlock[],
  index: TextIndex
): number | undefined {
  if (h.anchor) {
    const p = blocks.findIndex((b) => b.id === h.anchor!.blockId);
    if (p !== -1) {
      // The first compact character in that block at or after the anchor's offset.
      const i = index.piece.findIndex(
        (x, k) => x > p || (x === p && index.from[k] >= h.anchor!.offset)
      );
      if (i !== -1) return i;
    }
  }
  if (h.pageNumber !== undefined) {
    const p = blocks.findIndex((b) => b.pageNumber === h.pageNumber);
    if (p !== -1) return startOfPiece(index, p);
  }
  return undefined;
}

/**
 * Find every note in the reading document.
 * A note that isn't found (its text isn't in this version of the paper) is
 * simply left out: it still shows in the notes list, just not highlighted here.
 */
export function locateNotesInReading(
  doc: ReadyReadingDocument,
  highlights: Highlight[]
): ReadingNoteSpots {
  const blocks = readingBlocks(doc);
  const index = buildTextIndex(blocks.map((b) => b.text));
  const marks: Record<string, NoteMark[]> = {};
  const places: ReadingNoteSpots['places'] = {};

  for (const h of highlights) {
    const match = findText(index.text, h.text, readingHint(h, blocks, index));
    if (!match) continue;

    // A note can run across two paragraphs, so cut the match at block borders.
    let i = match.start;
    while (i < match.end) {
      const p = index.piece[i];
      let j = i;
      while (j + 1 < match.end && index.piece[j + 1] === p) j++; // last character in the same block

      const block = blocks[p];
      if (!marks[block.id]) marks[block.id] = [];
      marks[block.id].push({ noteId: h.id, color: h.color, start: index.from[i], end: index.to[j] });
      if (!places[h.id]) places[h.id] = { blockId: block.id, place: block.place };

      i = j + 1;
    }
  }

  return { marks, places };
}

// ---------- 3. Splitting text by marks ----------

/** One part of a piece of text, and every note that covers it (often none). */
export interface TextSegment {
  start: number;
  end: number;
  marks: NoteMark[];
}

/**
 * Cut the stretch [from, to) of a block into parts at every mark's edge.
 * "from" and "to" are block positions, so a paragraph can call this once per
 * span, with each span's own position in the paragraph.
 */
export function splitByMarks(from: number, to: number, marks: NoteMark[]): TextSegment[] {
  // A Set ignores duplicates, so two marks sharing an edge make one cut.
  const cuts = new Set<number>([from, to]);
  for (const m of marks) {
    if (m.start > from && m.start < to) cuts.add(m.start);
    if (m.end > from && m.end < to) cuts.add(m.end);
  }
  const sorted = [...cuts].sort((a, b) => a - b);

  const segments: TextSegment[] = [];
  for (let k = 0; k < sorted.length - 1; k++) {
    const start = sorted[k];
    const end = sorted[k + 1];
    segments.push({
      start,
      end,
      marks: marks.filter((m) => m.start <= start && m.end >= end), // marks covering this whole part
    });
  }
  return segments;
}

// ---------- 4. Reading the selection (DOM) ----------

// The block element a DOM node is inside: any element with data-block-id.
function blockOf(node: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest<HTMLElement>('[data-block-id]') ?? null;
}

/**
 * The text you've selected in the reading view (or a figure caption), as a
 * PendingSelection, or null if nothing usable is selected.
 * ReadingView and FiguresPanel both call this when the mouse button is released.
 */
export function readReadingSelection(): PendingSelection | null {
  const selection = window.getSelection();
  const text = selection?.toString().trim();
  if (!selection || !text || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);

  // The block the selection starts in. If it starts in a gap between blocks
  // (e.g. you began dragging in the margin), fall back to the block it ends in.
  const startBlock = blockOf(range.startContainer);
  const block = startBlock ?? blockOf(range.endContainer);
  if (!block) return null; // e.g. a selection in the title or a heading

  // How many characters into the block the selection starts:
  // a second range from the block's beginning up to the selection's start.
  let offset = 0;
  if (startBlock) {
    const before = document.createRange();
    before.selectNodeContents(block);
    before.setEnd(range.startContainer, range.startOffset);
    offset = before.toString().length;
  }

  // dataset reads data-… attributes: data-block-id → dataset.blockId.
  const page = block.dataset.page;
  return {
    text,
    anchor: { blockId: block.dataset.blockId ?? '', offset },
    pageNumber: page ? Number(page) : undefined,
  };
}
