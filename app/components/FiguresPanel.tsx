'use client';

// app/components/FiguresPanel.tsx
// The Figures & Tables panel in reading mode, with two tabs:
//   Figures | Tables
// Notes has its own panel (NotesList), which PdfReader places next to this one.
//
// Captions work like paragraphs in the reading view: they show your note
// highlights (MarkedText), and selecting caption text starts a new note.
// Step 5: clicking "Fig. 2B" in the text opens this panel on the right tab,
// scrolls to Figure 2, flashes it, and shows "Panel B" by its label.
//
// CHANGED (visual overhaul): only the look. The tab row is h-12 (level with
// the reader's top bar and the Notes header), the width is w-80 (same as
// Notes), and the blue flash/badge became green.

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { PendingSelection } from '@/app/types/paper';
import { Figure, Table } from '@/app/types/readingDocument';
import { FigureTarget } from '@/app/services/reading/linkFigureRefs';
import {
  NoteMark,
  captionBlockId,
  readReadingSelection,
} from '@/app/services/notes/readingViewNotes';
import { useFigureImages } from '@/app/hooks/useFigureImages';
import { countPill, iconButton } from '@/app/styles/ui';
import MarkedText from './MarkedText';

type PanelTab = 'figures' | 'tables';

const NO_MARKS: NoteMark[] = []; // one shared empty list, as in ReadingView

// A request to show one figure or table: which one, which panel letter, and
// WHEN it was asked for. `extends` copies FigureTarget's fields (kind, id,
// panel) and adds more.
// `at` matters: clicking "Fig. 2" twice in a row asks for the same figure twice.
// Without a new `at`, the second request would look identical to the first,
// and React wouldn't notice anything had changed.
export interface FigureFocus extends FigureTarget {
  at: number; // Date.now() when it was asked for
  // Set when a NOTE card asked (a note in a caption): scroll to the note's
  // highlight instead of the top of the figure, since a tall picture could
  // push the caption off screen.
  noteId?: string;
}

export interface FiguresPanelProps {
  figures: Figure[];
  tables: Table[];
  focus: FigureFocus | null; // the figure to scroll to, if any
  marks: Record<string, NoteMark[]>; // notes, by block id (captions use captionBlockId)
  onSelect: (selection: PendingSelection) => void; // caption text selected
  onClose: () => void;
}

// ---------- One picture, with a fallback ----------

// Tries the online image first (Europe PMC). If that fails to load, it
// switches to the crop from your PDF. If neither exists, it says so.
function FigureImage({
  remote,
  crop,
  alt,
  onEnlarge,
}: {
  remote?: string;
  crop?: string; // already a signed link here
  alt: string;
  onEnlarge: (url: string) => void;
}) {
  const [remoteFailed, setRemoteFailed] = useState(false);
  const src = remote && !remoteFailed ? remote : crop;

  if (!src) {
    return (
      <p className="rounded-md border border-dashed border-neutral-300 p-3 text-center text-xs text-neutral-500">
        Picture not available
      </p>
    );
  }
  return (
    // An <img> from another website or a signed link: plain <img> is simplest here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={() => setRemoteFailed(true)} // a broken online link → try the crop instead
      onClick={() => onEnlarge(src)}
      className="w-full cursor-zoom-in rounded-md border border-neutral-200 bg-white"
    />
  );
}

// ---------- A caption, with note highlights ----------

// data-block-id / data-page: the same attributes as a reading-view paragraph,
// so readReadingSelection treats a caption exactly like a paragraph.
function Caption({
  ownerId,
  text,
  pageNumber,
  marks,
}: {
  ownerId: string; // the figure or table's id
  text: string;
  pageNumber?: number;
  marks: Record<string, NoteMark[]>;
}) {
  const blockId = captionBlockId(ownerId);
  return (
    <p
      data-block-id={blockId}
      data-page={pageNumber}
      // CHANGED: 12px (was 11px): the smallest size used for reading text anywhere.
      className="text-xs leading-relaxed text-neutral-700"
    >
      <MarkedText text={text} offset={0} marks={marks[blockId] ?? NO_MARKS} />
    </p>
  );
}

// ---------- A table drawn from its rows ----------

function TableGrid({ rows }: { rows: string[][] }) {
  const [header, ...body] = rows; // "destructuring": first row, then the rest
  return (
    <div className="overflow-x-auto rounded-md border border-neutral-200">
      <table className="w-full text-left text-[11px]">
        <thead className="bg-neutral-50">
          <tr>
            {header.map((cell, i) => (
              <th
                key={i}
                className="border-b border-neutral-200 px-2 py-1.5 font-semibold text-neutral-800"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100">
          {body.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} className="px-2 py-1.5 align-top text-neutral-800">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- The panel ----------

export default function FiguresPanel({
  figures,
  tables,
  focus,
  marks,
  onSelect,
  onClose,
}: FiguresPanelProps) {
  const [tab, setTab] = useState<PanelTab>('figures');
  const [enlarged, setEnlarged] = useState<string | null>(null); // the picture shown full size
  const [flashId, setFlashId] = useState<string | null>(null); // the item briefly outlined

  // Which request (`at`) we've already scrolled for. useRef holds a value that
  // survives re-renders WITHOUT causing one when it changes, unlike useState.
  const scrolledFor = useRef<number | null>(null);

  // Signed links for the crops (one request, made when the panel opens).
  const cropUrls = useFigureImages([...figures, ...tables], true);

  // Step 5, part 1: a new request → switch to the right tab and flash the
  // item for 1.6 seconds.
  useEffect(() => {
    if (!focus) return;
    setTab(focus.kind === 'table' ? 'tables' : 'figures');
    setFlashId(focus.id);
    const timer = setTimeout(() => setFlashId(null), 1600);
    return () => clearTimeout(timer); // a quicker second click cancels the old timer
  }, [focus]);

  // Step 5, part 2: once the right tab is on screen, scroll to the item.
  // This is a separate effect because switching tabs takes one more render:
  // only after it is the item in the page for scrolling to find.
  useEffect(() => {
    if (!focus || scrolledFor.current === focus.at) return; // nothing new to do
    const wantedTab: PanelTab = focus.kind === 'table' ? 'tables' : 'figures';
    if (tab !== wantedTab) return; // not yet: this effect runs again when `tab` changes
    scrolledFor.current = focus.at; // so switching tabs by hand later doesn't scroll again

    const scroll = () => {
      // A note's highlight if a note card asked (~= "one of the space-separated
      // ids is exactly this"; see MarkedText), otherwise the figure itself.
      const note = focus.noteId
        ? document.querySelector(`[data-note-ids~="${focus.noteId}"]`)
        : null;
      const target = note ?? document.getElementById(`panel-${focus.id}`);
      target?.scrollIntoView({ behavior: 'smooth', block: note ? 'center' : 'start' });
    };
    scroll();
    // Pictures above the item may finish loading a moment later and push it
    // down, so scroll once more after they've had time to appear.
    const again = setTimeout(scroll, 500);
    return () => clearTimeout(again);
  }, [focus, tab]);

  // Escape closes the enlarged picture.
  useEffect(() => {
    if (!enlarged) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEnlarged(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enlarged]);

  // Selecting caption text: the same reader as the main text uses.
  const handleMouseUp = () => {
    const selection = readReadingSelection();
    if (selection) onSelect(selection);
  };

  // CHANGED: h-full + a green underline on the chosen tab. -mb-px pulls the
  // tab's own border over the bar's bottom border, so the underline sits ON
  // the dividing line instead of just above it.
  const tabClass = (active: boolean) =>
    `-mb-px flex h-full flex-1 items-center justify-center gap-1.5 border-b-2 text-sm font-medium transition-colors ${
      active
        ? 'border-accent-700 text-accent-800'
        : 'border-transparent text-neutral-600 hover:text-neutral-900'
    }`;

  // The look of each figure or table's box: outlined while it's flashing.
  // p-2 -m-2 = padding inside, pulled back out by a negative margin, so the
  // outline has breathing room without moving anything.
  // scroll-mt-4 = stop scrolling 1rem below the top edge, not flush against it.
  const itemClass = (id: string) =>
    `-m-2 scroll-mt-4 space-y-2 rounded-lg p-2 transition-colors duration-700 ${
      flashId === id ? 'bg-accent-50 ring-2 ring-accent-600/40' : ''
    }`;

  // "Panel B" next to the label of the figure the last link pointed at.
  const panelBadge = (id: string) =>
    focus?.id === id && focus.panel ? (
      <span className="ml-2 rounded bg-accent-100 px-1.5 py-0.5 text-[10px] font-medium text-accent-800">
        Panel {focus.panel}
      </span>
    ) : null;

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-neutral-200 bg-white">
      {/* Tabs + close. h-12 = barPrimary's height, so it lines up with its neighbours. */}
      <div className="flex h-12 shrink-0 items-stretch gap-1 border-b border-neutral-200 pl-2 pr-2">
        <button type="button" className={tabClass(tab === 'figures')} onClick={() => setTab('figures')}>
          Figures <span className={countPill}>{figures.length}</span>
        </button>
        <button type="button" className={tabClass(tab === 'tables')} onClick={() => setTab('tables')}>
          Tables <span className={countPill}>{tables.length}</span>
        </button>
        {/* self-center: this one button sits in the middle; the tabs stretch full height. */}
        <button type="button" onClick={onClose} title="Close panel" className={`${iconButton()} self-center`}>
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" onMouseUp={handleMouseUp}>
        {tab === 'figures' &&
          (figures.length === 0 ? (
            <p className="p-4 text-xs text-neutral-600">No figures were found in this paper.</p>
          ) : (
            <ul className="space-y-6 p-4">
              {figures.map((f) => (
                // id: what the links scroll to.
                <li key={f.id} id={`panel-${f.id}`} className={itemClass(f.id)}>
                  <p className="text-xs font-semibold text-neutral-900">
                    {f.label}
                    {panelBadge(f.id)}
                  </p>
                  <FigureImage
                    remote={f.image}
                    crop={f.crop ? cropUrls[f.crop] : undefined}
                    alt={f.label}
                    onEnlarge={setEnlarged}
                  />
                  {f.caption && (
                    <Caption ownerId={f.id} text={f.caption} pageNumber={f.pageNumber} marks={marks} />
                  )}
                </li>
              ))}
            </ul>
          ))}

        {tab === 'tables' &&
          (tables.length === 0 ? (
            <p className="p-4 text-xs text-neutral-600">No tables were found in this paper.</p>
          ) : (
            <ul className="space-y-6 p-4">
              {tables.map((t) => (
                <li key={t.id} id={`panel-${t.id}`} className={itemClass(t.id)}>
                  <p className="text-xs font-semibold text-neutral-900">
                    {t.label}
                    {panelBadge(t.id)}
                  </p>
                  {t.caption && (
                    <Caption ownerId={t.id} text={t.caption} pageNumber={t.pageNumber} marks={marks} />
                  )}
                  {/* Real rows (from XML) if we have them; otherwise the crop. */}
                  {t.rows && t.rows.length > 0 ? (
                    <TableGrid rows={t.rows} />
                  ) : (
                    <FigureImage
                      crop={t.crop ? cropUrls[t.crop] : undefined}
                      alt={t.label}
                      onEnlarge={setEnlarged}
                    />
                  )}
                </li>
              ))}
            </ul>
          ))}
      </div>

      {/* The enlarged picture, on top of everything. Click anywhere to close.
          CHANGED: a warm dark backdrop (neutral-900/70) instead of pure black. */}
      {enlarged && (
        <div
          onClick={() => setEnlarged(null)}
          className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-neutral-900/70 p-8"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={enlarged} alt="" className="max-h-full max-w-full rounded-lg bg-white shadow-lg" />
        </div>
      )}
    </aside>
  );
}
