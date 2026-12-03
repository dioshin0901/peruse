'use client';

// app/components/PdfPagesView.tsx
// The PDF pages: page rendering, zoom, text selection and the highlight overlay.
// It doesn't save notes itself: a selection goes up through onSelect(...).
//
// It can also draw notes made in the READING view.
// Those notes have text but no rects (no position on a page). So when the PDF
// view is on screen, it searches the pages' text layer for each such note's
// text and works out its rects. The result is kept here, not saved:
// it's cheap to work out again, and saving it would mean a second database
// write that could overwrite a note you were making at the same moment.
//
// CHANGED (visual overhaul): only the zoom bar and page frames at the bottom.

import { useEffect, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { Highlight, HighlightRect, PendingSelection } from '@/app/types/paper';
import { HIGHLIGHT_BG } from '@/app/styles/highlightColors';
import { buildTextIndex, findText, startOfPiece } from '@/app/services/notes/textMatch';
import { barSecondary, iconButton } from '@/app/styles/ui';

import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

export interface PdfPagesViewProps {
  fileUrl: string | null; // null while the signed link is still loading
  highlights: Highlight[];
  onSelect: (selection: PendingSelection) => void;
  active: boolean; // true when the PDF view is on screen (it's only hidden, never removed)
  onLocate: (pages: Record<string, number>) => void; // tells PdfReader which page each found note is on
}

// Where a note is drawn: a page and that page's rects.
interface PdfSpot {
  pageNumber: number;
  rects: HighlightRect[];
}

// ----------- Constants ------------
const BASE_PAGE_WIDTH = 750;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

// Rounds to 2 decimals and keeps zoom between MIN_ZOOM and MAX_ZOOM.
function clampZoom(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rounded));
}

/**
 * A range of text → its rectangles, as fractions of the page.
 * (Shared by handleTextSelection and the note finder.)
 */
function rectsInPage(range: Range, pageEl: Element): HighlightRect[] {
  const pageRect = pageEl.getBoundingClientRect();
  return Array.from(range.getClientRects())
    .filter((r) => r.width > 1 && r.height > 1)
    .map((r) => ({
      x: (r.left - pageRect.left) / pageRect.width,
      y: (r.top - pageRect.top) / pageRect.height,
      width: r.width / pageRect.width,
      height: r.height / pageRect.height,
    }))
    .filter(
      (r) =>
        r.x >= 0 &&
        r.y >= 0 &&
        r.x + r.width <= 1.01 &&
        r.y + r.height <= 1.01
    );
}

export default function PdfPagesView({
  fileUrl,
  highlights,
  onSelect,
  active,
  onLocate,
}: PdfPagesViewProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);

  const changeZoom = (delta: number) =>
    setZoom((prev) => clampZoom(prev + delta));

  // Ctrl + mouse wheel zoom.
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY / 500);
      setZoom((prev) => clampZoom(prev * factor));
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  // ---------- Text selection ----------
  const handleTextSelection = () => {
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (!selection || !text || selection.rangeCount === 0) return;

    const pageEl =
      selection.anchorNode?.parentElement?.closest('[id^="pdf-page-"]');
    if (!pageEl) return; // selection is outside the PDF

    // hand the selection up instead of storing it here.
    onSelect({
      text,
      pageNumber: Number(pageEl.id.replace('pdf-page-', '')),
      rects: rectsInPage(selection.getRangeAt(0), pageEl),
    });
  };

  // ---------- Finding notes that have no rects ----------

  // react-pdf draws each page's text layer a moment after the page itself.
  // When that happens, this number goes up, which re-runs the finder below.
  const [textLayerVersion, setTextLayerVersion] = useState(0);

  // FIXED: we used to bump the number from react-pdf's onRenderTextLayerSuccess.
  // That made a loop: our state change re-rendered the pages, react-pdf drew
  // the text layers AGAIN, which called onRenderTextLayerSuccess again...
  // The text layer was being torn down and rebuilt nonstop, so selections
  // didn't stick and the finder kept seeing half-built pages.
  //
  // Now a MutationObserver watches the page instead. It's a browser tool that
  // calls you back when elements are added or removed, and it can't
  // re-trigger react-pdf, because it only watches; it never changes anything.
  useEffect(() => {
    const root = scrollAreaRef.current;
    if (!root) return;

    // ReturnType<typeof setTimeout> = "whatever setTimeout returns"
    // (a number in browsers), so TypeScript knows what the variable holds.
    let timer: ReturnType<typeof setTimeout> | undefined;

    const observer = new MutationObserver((mutations) => {
      // Only text-layer changes matter. Our own highlight overlay also changes
      // the page, and reacting to it would make a new loop.
      const inTextLayer = mutations.some((m) => {
        const el = m.target instanceof Element ? m.target : m.target.parentElement;
        return !!el?.closest('.react-pdf__Page__textContent');
      });
      if (!inTextLayer) return;

      // A page's text layer arrives as many small changes. Wait until they
      // stop for 200 ms, then run the finder once ("debouncing").
      clearTimeout(timer);
      timer = setTimeout(() => setTextLayerVersion((v) => v + 1), 200);
    });

    // subtree: watch everything inside root; childList: elements added/removed.
    observer.observe(root, { childList: true, subtree: true });

    // Cleanup when the view goes away: stop watching, cancel a waiting timer.
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, []); // [] = set up once, when the view first appears

  // note id → where it was found. Not saved anywhere (see the top of the file).
  const [found, setFound] = useState<Record<string, PdfSpot>>({});

  // FIXED: the last result as text, so we only update state when something
  // actually changed. useRef keeps a value between renders WITHOUT causing one.
  const lastFound = useRef('');

  useEffect(() => {
    // Rects come from where text sits on screen, and a hidden view has no
    // positions (everything measures 0), so wait until the PDF view is shown.
    const root = scrollAreaRef.current;
    if (!active || !root) return;

    const missing = highlights.filter((h) => !h.rects || h.rects.length === 0);
    if (missing.length === 0) return;

    // 1. Every text node in every page's text layer, in reading order.
    //    A TreeWalker visits all the nodes of one kind (here: text) inside an element.
    const nodes: Text[] = [];
    const pageOfNode: number[] = []; // in step with nodes: which page each is on
    for (let p = 1; p <= numPages; p++) {
      const layer = root.querySelector(`#pdf-page-${p} .react-pdf__Page__textContent`);
      if (!layer) continue; // this page's text layer isn't drawn yet
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        nodes.push(walker.currentNode as Text);
        pageOfNode.push(p);
      }
    }
    if (nodes.length === 0) return;

    // 2. One searchable index over all of them (see textMatch.ts).
    const index = buildTextIndex(nodes.map((n) => n.data));

    // 3. Look for each note.
    const next: Record<string, PdfSpot> = {};
    for (const h of missing) {
      // If we know the page, start looking there.
      const firstNodeOnPage =
        h.pageNumber !== undefined ? pageOfNode.findIndex((p) => p >= h.pageNumber!) : -1;
      const hint = firstNodeOnPage === -1 ? undefined : startOfPiece(index, firstNodeOnPage);

      const match = findText(index.text, h.text, hint);
      if (!match) continue;

      // A note has ONE page, so a match running onto the next page is cut short.
      const pageNumber = pageOfNode[index.piece[match.start]];
      let last = match.end - 1;
      while (last > match.start && pageOfNode[index.piece[last]] !== pageNumber) last--;

      // Turn compact positions back into real DOM positions, and measure them.
      const range = document.createRange();
      range.setStart(nodes[index.piece[match.start]], index.from[match.start]);
      range.setEnd(nodes[index.piece[last]], index.to[last]);

      const pageEl = root.querySelector(`#pdf-page-${pageNumber}`);
      if (!pageEl) continue;
      const rects = rectsInPage(range, pageEl);
      if (rects.length > 0) next[h.id] = { pageNumber, rects };
    }

    // A temporary check, visible in the browser console (F12 → Console).
    // Delete this line once notes show up as expected.
    console.debug(
      `[notes] PDF search: ${Object.keys(next).length} of ${missing.length} reading-view notes found in ${nodes.length} text pieces`
    );

    // FIXED: only update when the result changed (JSON.stringify turns it into
    // text, so two results can be compared with ===).
    const signature = JSON.stringify(next);
    if (signature === lastFound.current) return;
    lastFound.current = signature;

    setFound(next);
    // Tell PdfReader the pages, so the notes list can show "Page 4".
    onLocate(Object.fromEntries(Object.entries(next).map(([id, spot]) => [id, spot.pageNumber])));
  }, [active, textLayerVersion, highlights, numPages, onLocate]);

  // ---------- Every note that can be drawn, with its page and rects ----------
  // flatMap: return [] to skip a note, or [x] to keep one.
  const drawn = highlights.flatMap((h) => {
    if (h.rects && h.rects.length > 0 && h.pageNumber !== undefined) {
      return [{ h, pageNumber: h.pageNumber, rects: h.rects }]; // made in the PDF view
    }
    const spot = found[h.id];
    return spot ? [{ h, ...spot }] : []; // made in the reading view, and found
  });

  return (
    <div
      ref={scrollAreaRef}
      // CHANGED: a pale slate "desk" behind the pages,
      // so the white pages stand out like paper.
      className="h-full overflow-auto bg-neutral-100"
      onMouseUp={handleTextSelection}
    >
      {/* Zoom bar: belongs to the PDF view only, so it lives here, not in PdfReader's top bar.
          CHANGED: barSecondary (h-10), like every other toolbar under a main bar.
          sticky + bg-white/90 + backdrop-blur: it stays on top while the
          pages scroll underneath, slightly see-through. */}
      <div
        className={`${barSecondary} sticky left-0 top-0 z-10 justify-end gap-1 bg-white/90 backdrop-blur`}
      >
        <button
          type="button"
          onClick={() => changeZoom(-ZOOM_STEP)}
          disabled={zoom <= MIN_ZOOM}
          title="Zoom out"
          className={iconButton('sm')}
        >
          <ZoomOut className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          title="Reset to 100%"
          // w-14: wide enough for "300%", so the buttons beside it never shift.
          className="h-6 w-14 rounded-md text-center text-xs font-medium tabular-nums text-neutral-700 transition-colors hover:bg-neutral-100"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => changeZoom(ZOOM_STEP)}
          disabled={zoom >= MAX_ZOOM}
          title="Zoom in"
          className={iconButton('sm')}
        >
          <ZoomIn className="h-4 w-4" />
        </button>
      </div>

      <Document
        file={fileUrl}
        onLoadSuccess={({ numPages }) => setNumPages(numPages)}
        className="flex flex-col gap-6 py-6"
      >
        {Array.from({ length: numPages }, (_, i) => {
          const pageNumber = i + 1;
          return (
            <div
              key={pageNumber}
              id={`pdf-page-${pageNumber}`}
              // CHANGED: a hairline slate frame + soft shadow (was a plain grey
              // shadow), the same edge as cards elsewhere in the app.
              className="relative mx-auto bg-white shadow-sm ring-1 ring-neutral-200"
            >
              <Page
                pageNumber={pageNumber}
                width={BASE_PAGE_WIDTH * zoom}
                renderTextLayer
                renderAnnotationLayer={false}
              />

              {/* Highlight overlay: sits on top of the page, ignores the mouse */}
              <div className="pointer-events-none absolute inset-0">
                {drawn
                  .filter((d) => d.pageNumber === pageNumber)
                  .flatMap((d) =>
                    d.rects.map((r, idx) => (
                      <div
                        key={`${d.h.id}-${idx}`}
                        // The first rect carries the note's id, so PdfReader
                        // can scroll to it with [data-pdf-note="<id>"].
                        data-pdf-note={idx === 0 ? d.h.id : undefined}
                        className={`absolute mix-blend-multiply ${
                          HIGHLIGHT_BG[d.h.color]
                        }`}
                        style={{
                          left: `${r.x * 100}%`,
                          top: `${r.y * 100}%`,
                          width: `${r.width * 100}%`,
                          height: `${r.height * 100}%`,
                        }}
                      />
                    ))
                  )}
              </div>
            </div>
          );
        })}
      </Document>
    </div>
  );
}
