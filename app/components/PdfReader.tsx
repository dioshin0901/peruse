'use client';

// app/components/PdfReader.tsx
// A "shell": it owns the things BOTH views share, and shows one view at a time.
//   - the signed PDF link (fetched once)
//   - the reading document (from useReadingDocument)
//   - which mode is showing: 'pdf' or 'reading'
//   - notes: the pending selection, saving/editing/deleting, and where each
//     note is in each view (so a note card can jump to it)
//   - which figure a link (or a note card) last asked the panel to show
// The drawing happens in PdfPagesView, ReadingView, FiguresPanel and NotesList.
//
// CHANGED (visual overhaul): only the top bar's look. switchClass and
// toggleClass are gone; their jobs moved to segmentedItem() and
// toggleButton() in styles/ui.ts, which the library screen uses too.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, FileText, Images } from 'lucide-react';
import { Paper, Highlight, PendingSelection } from '@/app/types/paper';
import { getPaperFileUrl } from '@/app/services/paperRepository';
import { useReadingDocument } from '@/app/hooks/useReadingDocument';
import { FigureTarget } from '@/app/services/reading/linkFigureRefs';
import {
  ReadingNoteSpots,
  captionBlockId,
  locateNotesInReading,
} from '@/app/services/notes/readingViewNotes';
import {
  barPrimary,
  button,
  errorText,
  segmented,
  segmentedItem,
  toggleButton,
} from '@/app/styles/ui';
import PdfPagesView from './PdfPagesView';
import ReadingView from './ReadingView';
import NotesList from './NotesList';
import FiguresPanel, { FigureFocus } from './FiguresPanel';

// ---------- Props (unchanged) ----------
export interface PdfReaderProps {
  paper: Paper;
  onClose: () => void;
  onUpdateHighlights: (paperId: string, highlights: Highlight[]) => void;
}

type ReaderMode = 'pdf' | 'reading';

const NO_SPOTS: ReadingNoteSpots = { marks: {}, places: {} };

export default function PdfReader({
  paper,
  onClose,
  onUpdateHighlights,
}: PdfReaderProps) {
  // ---------- The PDF link (same as before) ----------
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFileUrl(null);
    setLoadError(null);

    getPaperFileUrl(paper.filePath)
      .then((url) => {
        if (!cancelled) setFileUrl(url);
      })
      .catch((err) => {
        console.error('Could not get PDF link:', err);
        if (!cancelled) setLoadError('Could not load this PDF.');
      });

    return () => {
      cancelled = true;
    };
  }, [paper.filePath]);

  // ---------- The reading document ----------
  // Starts as soon as the reader opens, even in PDF mode, so it's usually
  // ready by the time you switch.
  const reading = useReadingDocument(paper, fileUrl);

  // ---------- Which view is showing ----------
  const [mode, setMode] = useState<ReaderMode>('pdf');

  // ---------- The Figures & Tables panel (reading mode) ----------
  // It has an on/off switch. Notes doesn't: the notes panel is always on
  // screen, in both views, so it needs no state at all.
  const [figuresOpen, setFiguresOpen] = useState(false); // closed: text gets the room

  // The figures and tables exist only once the reading document is ready.
  const figures = reading.kind === 'ready' ? reading.doc.figures : [];
  const tables = reading.kind === 'ready' ? reading.doc.tables : [];

  // ---------- Where each note is ----------

  // In the reading view: which paragraphs/captions to highlight, and the first
  // block each note is in. useMemo works this out again ONLY when the document
  // or the notes change, not on every render (it searches the whole paper).
  const readingSpots = useMemo(
    () =>
      reading.kind === 'ready'
        ? locateNotesInReading(reading.doc, paper.highlights)
        : NO_SPOTS,
    [reading, paper.highlights]
  );

  // In the PDF view: the page of each reading-view note that PdfPagesView
  // found in the PDF (note id → page). Reported back through onLocate.
  const [pdfPages, setPdfPages] = useState<Record<string, number>>({});

  // useCallback keeps the SAME function between renders. That matters here:
  // PdfPagesView lists onLocate in its effect's dependencies, so a new function
  // every render would make it search the whole PDF again every render.
  const handleLocate = useCallback(
    (pages: Record<string, number>) => setPdfPages(pages),
    []
  );

  // ---------- Step 5: the figure the panel should show ----------
  // It lives here, not in either child, because ReadingView (where the click
  // happens) and FiguresPanel (which scrolls) both need it.
  const [figureFocus, setFigureFocus] = useState<FigureFocus | null>(null);

  // Called by ReadingView when "Fig. 2B" is clicked: open the panel (if it
  // was closed) and ask it to show the figure. `{ ...target, at: … }` copies
  // the target's fields and adds the click time.
  const openFigure = (target: FigureTarget, noteId?: string) => {
    setFiguresOpen(true);
    setFigureFocus({ ...target, at: Date.now(), noteId });
  };

  // ---------- Notes ----------
  // The selection lives here because NotesList shows it and saveNote saves it.
  const [selection, setSelection] = useState<PendingSelection | null>(null);

  // A selection from any view. (The notes panel is always showing, so its
  // "Save note" form appears straight away.)
  const handleSelect = (s: PendingSelection) => setSelection(s);

  const saveNote = (color: Highlight['color'], note: string) => {
    if (!selection) return;

    // One Highlight, whichever view it came from. The PDF view supplies
    // pageNumber + rects; the reading view supplies anchor (+ pageNumber when
    // the paragraph knows its page). Missing ones are simply undefined.
    const newHighlight: Highlight = {
      id: crypto.randomUUID(),
      paperId: paper.id,
      pageNumber: selection.pageNumber,
      text: selection.text,
      color,
      note: note.trim() || undefined,
      timestamp: Date.now(),
      rects: selection.rects,
      anchor: selection.anchor,
    };

    onUpdateHighlights(paper.id, [...paper.highlights, newHighlight]);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const deleteNote = (id: string) => {
    onUpdateHighlights(
      paper.id,
      paper.highlights.filter((h) => h.id !== id)
    );
  };

  const editNote = (id: string, note: string) => {
    onUpdateHighlights(
      paper.id,
      paper.highlights.map((h) =>
        h.id === id ? { ...h, note: note.trim() || undefined } : h
      )
    );
  };

  // The figure or table whose caption a block id belongs to (or undefined).
  const captionOwner = (blockId: string) =>
    [...figures, ...tables].find((item) => captionBlockId(item.id) === blockId);

  // What a note card says about where the note is: "Page 4",
  // "Figure 2 caption · Page 5", or "In the text" when no page is known yet.
  const describePlace = (h: Highlight): string => {
    const parts: string[] = [];
    const spot = readingSpots.places[h.id];
    if (spot && spot.place !== 'text') {
      const owner = captionOwner(spot.blockId);
      if (owner) parts.push(`${owner.label} caption`);
    }
    const page = h.pageNumber ?? pdfPages[h.id];
    if (page !== undefined) parts.push(`Page ${page}`);
    // join(' · ') puts " · " between the parts; "|| …" is used when there are none.
    return parts.join(' · ') || (spot ? 'In the text' : 'Note');
  };

  // Scroll the first element matching a CSS selector into the middle of its panel.
  const scrollToSelector = (selector: string) =>
    document
      .querySelector(selector)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });

  // Show a note in the reading view. Returns false if it isn't there.
  const showInReading = (h: Highlight): boolean => {
    const spot = readingSpots.places[h.id];
    if (!spot) return false;
    setMode('reading');

    if (spot.place === 'text') {
      // setTimeout: wait a moment for the reading view to be on screen.
      // [data-note-ids~="id"] = a highlight whose id list contains this note (see MarkedText).
      setTimeout(() => scrollToSelector(`[data-note-ids~="${h.id}"]`), 50);
    } else {
      // A note in a caption: open the panel on that figure, aimed at the note.
      const owner = captionOwner(spot.blockId);
      if (owner) {
        openFigure(
          { kind: spot.place === 'tables' ? 'table' : 'figure', id: owner.id },
          h.id
        );
      }
    }
    return true;
  };

  // Show a note in the PDF view. Returns false if its page isn't known.
  const showInPdf = (h: Highlight): boolean => {
    const page = h.pageNumber ?? pdfPages[h.id];
    if (page === undefined) return false;
    setMode('pdf');
    setTimeout(() => {
      // The highlight itself if it's drawn ([data-pdf-note], see PdfPagesView),
      // otherwise the top of its page.
      const mark = document.querySelector(`[data-pdf-note="${h.id}"]`);
      if (mark) mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else
        document
          .getElementById(`pdf-page-${page}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return true;
  };

  // A note card was clicked: show the note in the view you're in, or, if it
  // can't be found there, in the other view.
  const jumpToNote = (h: Highlight) => {
    if (mode === 'reading') {
      if (!showInReading(h)) showInPdf(h);
    } else if (!showInPdf(h)) {
      showInReading(h);
    }
  };

  // ---------- Render ----------
  return (
    <div className="fixed inset-0 z-40 flex bg-white text-neutral-900">
      {/* LEFT: top bar + the current view. min-w-0 lets the title truncate. */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* CHANGED: barPrimary (h-12), the same height as the library header
            AND the Notes / Figures panel headers beside it, so all their
            bottom borders meet in one line across the screen. */}
        <div className={`${barPrimary} gap-3`}>
          <button type="button" onClick={onClose} className={button('ghost')}>
            <ArrowLeft className="h-4 w-4" />
            Library
          </button>

          {/* A thin vertical line between "Back" and the title. */}
          <span className="h-5 w-px shrink-0 bg-neutral-200" />

          <span
            title={paper.title || paper.fileName}
            className="min-w-0 flex-1 truncate font-serif text-[15px] font-medium text-neutral-900"
          >
            {paper.title || paper.fileName}
          </span>

          {/* The PDF / Reading switch: same component as List / Graph. */}
          <div className={segmented('md')}>
            <button
              type="button"
              onClick={() => setMode('pdf')}
              className={segmentedItem(mode === 'pdf')}
            >
              <FileText className="h-3.5 w-3.5" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => setMode('reading')}
              className={segmentedItem(mode === 'reading')}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Reading
            </button>
          </div>

          {/* The Figures & Tables button, only in reading mode.
              aria-pressed tells screen readers it's an on/off button. */}
          {mode === 'reading' && (
            <button
              type="button"
              onClick={() => setFiguresOpen((open) => !open)}
              aria-pressed={figuresOpen}
              className={toggleButton(figuresOpen)}
            >
              <Images className="h-4 w-4" />
              Figures &amp; Tables
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1">
          {loadError ? (
            <p className={`${errorText} p-6`}>{loadError}</p>
          ) : (
            <>
              {/* The PDF view stays mounted and is only HIDDEN in reading mode,
                  so switching back doesn't re-render every page or lose your place.
                  key={paper.id}: a different paper gets a fresh view (page count, zoom).
                  active: it only searches for reading-view notes while on screen. */}
              <div className={mode === 'pdf' ? 'h-full' : 'hidden'}>
                <PdfPagesView
                  key={paper.id}
                  fileUrl={fileUrl}
                  highlights={paper.highlights}
                  onSelect={handleSelect}
                  active={mode === 'pdf'}
                  onLocate={handleLocate}
                />
              </div>

              {/* The reading view is cheap to draw, so it's only mounted when shown. */}
              {mode === 'reading' && (
                <ReadingView
                  paper={paper}
                  state={reading}
                  onShowPdf={() => setMode('pdf')}
                  marks={readingSpots.marks}
                  onSelect={handleSelect}
                  onOpenFigure={(target) => openFigure(target)}
                />
              )}
            </>
          )}
        </div>
      </div>

      {/* RIGHT. Two panels, side by side.
            Figures & Tables → reading mode only, when its switch is on
            Notes            → always, in both views.
                               Placed last, so it sits at the far right in both modes. */}
      {mode === 'reading' && figuresOpen && (
        <FiguresPanel
          figures={figures}
          tables={tables}
          focus={figureFocus}
          marks={readingSpots.marks}
          onSelect={handleSelect}
          onClose={() => setFiguresOpen(false)}
        />
      )}
      <NotesList
        highlights={paper.highlights}
        selection={selection}
        onSave={saveNote}
        onDelete={deleteNote}
        onEdit={editNote}
        onJump={jumpToNote}
        describePlace={describePlace}
      />
    </div>
  );
}
