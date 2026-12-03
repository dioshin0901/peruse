'use client';

// app/components/ReadingView.tsx
// Draws a reading document as one comfortable column of text.
// It only DRAWS: loading, saving and converting all happen in useReadingDocument.
//
// Two things make the text interactive:
//   - Notes: paragraphs show your highlights (MarkedText), and selecting text
//     hands a PendingSelection up to PdfReader (readReadingSelection).
//   - Step 5: figure and table references ("Fig. 2B") are links that open
//     that figure in the Figures & Tables panel.
//
// CHANGED (visual overhaul): only classNames. Links use the accent green, grey
// text uses the neutral (slate) family, and the serif is now Source Serif (set in layout.tsx).

import { AlertTriangle, Loader2 } from 'lucide-react';
import { Paper, PendingSelection } from '../types/paper';
import { ReadingState } from '../hooks/useReadingDocument';
import {
  Paragraph,
  ReadingSource,
  ReadyReadingDocument,
  Section,
  Span,
} from '../types/readingDocument';
import { FigureTarget, findReferencedItem } from '@/app/services/reading/linkFigureRefs';
import { NoteMark, readReadingSelection } from '@/app/services/notes/readingViewNotes';
import { button, link, noticeInfo, sectionLabel } from '@/app/styles/ui';
import MarkedText from './MarkedText';

// The banner text for each source. Record forces one entry per source.
const SOURCE_LABEL: Record<ReadingSource, string> = {
  europepmc: 'Full text from Europe PMC',
  biorxiv: 'Full text from bioRxiv',
  pdf: 'Converted from the PDF; layout may contain errors',
};

// One shared empty list, for paragraphs with no notes. (A new [] on every
// render would be a "different" array each time, for no reason.)
const NO_MARKS: NoteMark[] = [];

export interface ReadingViewProps {
  paper: Paper; // for the header (title, authors, journal, year)
  state: ReadingState;
  onShowPdf: () => void; // switch back to the PDF view
  // Notes: block id → the highlights to draw in it (from locateNotesInReading).
  marks: Record<string, NoteMark[]>;
  // Notes: called when you finish selecting some text.
  onSelect: (selection: PendingSelection) => void;
  // Step 5: called when a figure or table link is clicked.
  onOpenFigure: (target: FigureTarget) => void;
}

// What every paragraph needs, bundled into one object so it can be handed
// down through the (recursive) sections in a single prop.
interface ParagraphContext {
  doc: ReadyReadingDocument; // to look up which figure a link means
  marks: Record<string, NoteMark[]>; // notes, by block id
  onOpenFigure: (target: FigureTarget) => void;
}

// ---------- Small pieces ----------

// The paper's details, from its metadata (Crossref), not from the PDF text.
// The same fields PaperList shows in its table, so the two always agree.
function PaperHeader({ paper }: { paper: Paper }) {
  return (
    <header className="mb-8 border-b border-neutral-200 pb-6">
      {/* Title. Falls back to the file name, like PaperList does. */}
      <h1 className="text-[28px] font-semibold leading-tight text-neutral-900">
        {paper.title || paper.fileName}
      </h1>

      {/* Authors: the full list here, unlike the shortened one in PaperList. */}
      {paper.authors && paper.authors.length > 0 && (
        <p className="mt-3 font-sans text-sm leading-relaxed text-neutral-700">
          {paper.authors.join(', ')}
        </p>
      )}

      {/* Journal and year, each on its own labelled row.
          <dl> is HTML's "description list": <dt> = label, <dd> = value.
          <>…</> is a Fragment: groups two elements without adding a wrapper. */}
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-sans text-xs">
        {paper.journal && (
          <>
            <dt className={sectionLabel}>Journal</dt>
            <dd className="text-neutral-800">{paper.journal}</dd>
          </>
        )}
        {paper.year && (
          <>
            <dt className={sectionLabel}>Published</dt>
            <dd className="text-neutral-800">{paper.year}</dd>
          </>
        )}
      </dl>
    </header>
  );
}

// One piece of a paragraph.
//   offset = where this span starts inside its paragraph, so MarkedText can
//            tell which part of the note highlights fall in THIS span.
// A figure/table reference that matches a figure in this paper is a link;
// everything else is plain (but possibly highlighted) text.
function SpanView({
  span,
  offset,
  marks,
  ctx,
}: {
  span: Span;
  offset: number;
  marks: NoteMark[];
  ctx: ParagraphContext;
}) {
  // The text itself, with any note highlights on it.
  const text = <MarkedText text={span.text} offset={offset} marks={marks} />;

  const target = findReferencedItem(span, ctx.doc); // null for plain text, or no match
  // No figure to go to ("Supplementary Fig. 2", a figure that wasn't found…)
  // → plain text, never a link that leads nowhere.
  if (!target) return <span>{text}</span>;

  return (
    // An <a> (not a <button>) so a long link can wrap across lines like text.
    // href gives it a real address (it also works with the keyboard: Tab, Enter);
    // preventDefault stops the browser jumping there, and we open the panel instead.
    // The link's words stay ordinary text inside it, so notes and selection
    // offsets work the same as anywhere else in the paragraph.
    <a
      href={`#panel-${target.id}`}
      onClick={(e) => {
        e.preventDefault();
        ctx.onOpenFigure(target);
      }}
      title={target.panel ? `Show panel ${target.panel}` : 'Show in the Figures & Tables panel'}
      // CHANGED: the shared green link style (was blue).
      className={link}
    >
      {text}
    </a>
  );
}

// One paragraph.
//   data-block-id: which block a selection is in (readReadingSelection reads it).
//   data-page:     the PDF page, when known (React leaves the attribute out
//                  when the value is undefined).
function ParagraphView({ paragraph, ctx }: { paragraph: Paragraph; ctx: ParagraphContext }) {
  const marks = ctx.marks[paragraph.id] ?? NO_MARKS;

  // Each span needs its starting position in the paragraph: the total length
  // of the spans before it. A running total, worked out as we go.
  let offset = 0;

  return (
    <p data-block-id={paragraph.id} data-page={paragraph.pageNumber} className="mb-4">
      {paragraph.spans.map((span, i) => {
        const start = offset;
        offset += span.text.length;
        return <SpanView key={i} span={span} offset={start} marks={marks} ctx={ctx} />;
      })}
    </p>
  );
}

// One section. It draws its own subsections by using ITSELF, a "recursive
// component", the same idea as renderTree in CollectionSidebar.
function SectionView({ section, ctx }: { section: Section; ctx: ParagraphContext }) {
  // A variable holding a tag name. TypeScript sees 'h2' | 'h3', both valid JSX tags.
  const Heading = section.level === 1 ? 'h2' : 'h3';

  return (
    // scroll-mt-6: when something scrolls to a section, stop 24px short of the
    // top edge, so the heading isn't flush against it.
    <section id={`reading-${section.id}`} className="scroll-mt-6">
      {/* A section with an empty heading (unheaded intro text) draws no heading. */}
      {section.heading && (
        <Heading
          // CHANGED: headings are in the serif too (were sans), so the page reads
          // as one typeface; the size steps (22px / 18px) do the separating.
          className={
            section.level === 1
              ? 'mb-3 mt-10 text-[22px] font-semibold leading-snug text-neutral-900'
              : 'mb-2 mt-6 text-lg font-semibold leading-snug text-neutral-900'
          }
        >
          {section.heading}
        </Heading>
      )}
      {section.paragraphs.map((p) => (
        <ParagraphView key={p.id} paragraph={p} ctx={ctx} />
      ))}
      {section.subsections.map((sub) => (
        <SectionView key={sub.id} section={sub} ctx={ctx} />
      ))}
    </section>
  );
}

// ---------- The view ----------

export default function ReadingView({
  paper,
  state,
  onShowPdf,
  marks,
  onSelect,
  onOpenFigure,
}: ReadingViewProps) {
  // Each "if … return" handles one case of the union. After both, TypeScript
  // knows the only case left is 'ready', so `state.doc` is allowed below.

  if (state.kind === 'loading') {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-neutral-600">
        <Loader2 className="h-4 w-4 animate-spin" />
        {state.message}
      </div>
    );
  }

  if (state.kind === 'failed' || state.kind === 'error') {
    // Inside here state is either case; check again to read the right field.
    const message = state.kind === 'failed' ? state.reason : state.message;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-neutral-700">
        <AlertTriangle className="h-6 w-6 text-amber-600" />
        <p className="max-w-sm">{message}</p>
        <button type="button" onClick={onShowPdf} className={button('secondary')}>
          Back to PDF
        </button>
      </div>
    );
  }

  const { doc } = state; // "destructuring": same as const doc = state.doc
  const ctx: ParagraphContext = { doc, marks, onOpenFigure };

  // When the mouse button is released, see if some text was selected.
  // (A plain click, e.g. on a figure link, selects nothing: we ignore it.)
  const handleMouseUp = () => {
    const selection = readReadingSelection();
    if (selection) onSelect(selection);
  };

  return (
    <div className="h-full overflow-y-auto bg-white" onMouseUp={handleMouseUp}>
      {/* max-w-[68ch] = about 68 characters per line, comfortable to read.
          leading-[1.7] = generous line spacing for long reading. */}
      <article className="mx-auto max-w-[68ch] px-6 py-12 font-serif text-[17px] leading-[1.7] text-neutral-900">
        <PaperHeader paper={paper} />

        <p className={`${noticeInfo} mb-8 font-sans`}>{SOURCE_LABEL[doc.source]}</p>

        {doc.abstract.length > 0 && (
          // CHANGED: a green rule down the left marks the abstract as special.
          <section className="mb-10 border-l-2 border-accent-200 pl-5 text-neutral-800">
            <h2 className={`${sectionLabel} mb-2 font-sans`}>Abstract</h2>
            {doc.abstract.map((p) => (
              <ParagraphView key={p.id} paragraph={p} ctx={ctx} />
            ))}
          </section>
        )}

        {doc.sections.map((s) => (
          <SectionView key={s.id} section={s} ctx={ctx} />
        ))}
      </article>
    </div>
  );
}
