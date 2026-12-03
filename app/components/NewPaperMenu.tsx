// app/components/NewPaperMenu.tsx
// Clicking "New Paper" opens a panel with two ways to add a paper:
//   1. Upload a PDF  → click to choose files, or drag and drop them onto the box
//   2. Search        → type a title or DOI, pick a result, and Peruse finds a
//                      free PDF and adds it for you
//
// Like ExportMenu, it does no real work itself. It only reports what the user
// did (onUploadFiles, onSearch, onAddFromSearch); the hook decides what that means.
//
// CHANGED (visual overhaul): only classNames. Every hex code (#2D4233) is now
// an accent-* class, and buttons/inputs/popover come from styles/ui.ts.

'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Upload,
  Search,
  Loader2,
  Check,
  ExternalLink,
  FileWarning,
} from 'lucide-react';
import { ExtractedMetadata } from '../services/extractMetadataFromPDF';
import { normalizeDoi } from '../services/doi';
import { AddFromSearchOutcome } from '../hooks/manageLibrary';
import { button, errorText, input, link, popover, sectionLabel } from '../styles/ui';

export interface NewPaperMenuProps {
  // Upload: the PDFs the user chose or dropped.
  onUploadFiles: (files: File[]) => void;
  // Search: text in, list of matching papers out. "Promise<…>" = the answer arrives later.
  onSearch: (query: string) => Promise<ExtractedMetadata[]>;
  // Add one search result to the library. Reports whether a PDF was found.
  onAddFromSearch: (result: ExtractedMetadata) => Promise<AddFromSearchOutcome>;
  // DOIs already in the library, so results you already have can say so.
  existingDois: Set<string>;
  // True while any PDF is being processed (shows a spinner on the button).
  isUploading: boolean;
}

// ---------- Small types for this component's own state ----------

// What the search area is showing. A "discriminated union", like ReadingDocument:
// the "kind" field says which case it is, and TypeScript only allows "results"
// to be read when kind is 'results'.
type SearchState =
  | { kind: 'idle' } // nothing searched yet
  | { kind: 'searching' } // waiting for Crossref
  | { kind: 'results'; results: ExtractedMetadata[] }
  | { kind: 'error'; message: string };

// What happened to one result after its "Add" button was clicked.
type RowStatus =
  | { kind: 'adding' }
  | { kind: 'added' }
  | { kind: 'no-pdf' }
  | { kind: 'error'; message: string };

// ---------- Helpers (plain functions, no React) ----------

function isPdf(file: File): boolean {
  return (
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  );
}

// A stable name for each result, used as its React "key" and to look up its status.
// The DOI is unique; the title is a fallback for the rare record without one.
function resultKey(result: ExtractedMetadata): string {
  return normalizeDoi(result.doi) ?? result.title ?? 'untitled';
}

// "Jennifer A. Doudna" (+ others) → "Doudna J et al.", matching PaperList's short style.
function shortAuthors(authors?: string[]): string {
  if (!authors || authors.length === 0) return 'Unknown authors';
  const parts = authors[0].trim().split(/\s+/);
  const surname = parts.pop() ?? '';
  const initials = parts.map((p) => p[0]?.toUpperCase()).join('');
  const first = initials ? `${surname} ${initials}` : surname;
  return authors.length > 1 ? `${first} et al.` : first;
}

// ===========================================================================
// THE COMPONENT
// ===========================================================================
export default function NewPaperMenu({
  onUploadFiles,
  onSearch,
  onAddFromSearch,
  existingDois,
  isUploading,
}: NewPaperMenuProps) {
  // ---------- State ----------
  const [isOpen, setIsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false); // a file is being dragged over the box
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState>({ kind: 'idle' });
  // One status per result, looked up by resultKey.
  // "Record<string, RowStatus>" = an object whose keys are strings and values are RowStatus.
  const [rowStatus, setRowStatus] = useState<Record<string, RowStatus>>({});

  // ---------- Refs (handles on real page elements) ----------
  const wrapperRef = useRef<HTMLDivElement>(null); // the button + panel, for outside clicks
  const fileInputRef = useRef<HTMLInputElement>(null); // the hidden file picker
  const searchInputRef = useRef<HTMLInputElement>(null); // to put the cursor in the search box

  // ---------- Close on outside click / Escape (same pattern as ExportMenu) ----------
  useEffect(() => {
    if (!isOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setIsOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  // When the panel opens, put the cursor in the search box so you can type straight away.
  useEffect(() => {
    if (isOpen) searchInputRef.current?.focus();
  }, [isOpen]);

  // ---------- Upload: shared by clicking and dropping ----------
  // Both give us a FileList (the browser's list of files); this keeps only PDFs.
  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;

    const pdfFiles = Array.from(files).filter(isPdf);
    if (pdfFiles.length === 0) {
      setUploadNotice('Only PDF files can be added.');
      return;
    }

    setUploadNotice(null);
    onUploadFiles(pdfFiles);
    setIsOpen(false); // the header button's spinner shows the upload's progress
  };

  // The hidden <input type="file"> changed: files were chosen in the picker.
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleFiles(e.target.files);
    e.target.value = ''; // reset, so choosing the same file again still triggers onChange
  };

  // ---------- Upload: drag and drop ----------
  // A browser's default for a dropped file is to OPEN it, replacing the app.
  // e.preventDefault() in dragover AND drop says "no, let this page handle it".
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    // dragleave also fires when moving onto a CHILD of the box (the icon, the text).
    // Only count it as leaving if the pointer went somewhere outside the box.
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer.files); // dataTransfer = what was being dragged
  };

  // ---------- Search ----------
  // "async" lets us "await" the search. It runs when the form is submitted
  // (Enter in the box, or the Search button).
  const handleSearch = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); // a <form> would otherwise reload the whole page
    if (!query.trim()) return;

    setSearch({ kind: 'searching' });
    try {
      const results = await onSearch(query);
      setSearch({ kind: 'results', results });
    } catch (err) {
      console.error('Paper search failed:', err);
      setSearch({
        kind: 'error',
        message: 'Search failed. Check your connection and try again.',
      });
    }
  };

  // Update one row's status without touching the others.
  // "{ ...prev, [key]: status }" copies every existing entry, then sets this one.
  const setStatus = (key: string, status: RowStatus) =>
    setRowStatus((prev) => ({ ...prev, [key]: status }));

  const handleAdd = async (result: ExtractedMetadata) => {
    const key = resultKey(result);
    setStatus(key, { kind: 'adding' });
    try {
      const outcome = await onAddFromSearch(result);
      setStatus(key, outcome === 'added' ? { kind: 'added' } : { kind: 'no-pdf' });
    } catch (err) {
      setStatus(key, {
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not add this paper.',
      });
    }
  };

  // ---------- Render ----------
  return (
    <div ref={wrapperRef} className="relative">
      {/* The hidden file picker. The upload box "clicks" it for us. */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        onChange={handleFileChange}
        className="hidden"
      />

      {/* The header button: the bar's one primary action. */}
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className={button('primary')}
      >
        {isUploading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Processing…
          </>
        ) : (
          <>
            <Plus className="h-4 w-4" />
            New Paper
          </>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Add a new paper"
          // w-[28rem] = 448px wide. max-w keeps it on screen on a narrow window.
          // max-h + overflow-y-auto: a long results list scrolls inside the panel.
          className={`${popover} absolute right-0 z-50 mt-1.5 max-h-[80vh] w-[28rem] max-w-[calc(100vw-2rem)] overflow-y-auto`}
        >
          {/* ===== Section 1: Upload ===== */}
          <section className="border-b border-neutral-100 p-4">
            <h3 className={`${sectionLabel} mb-2`}>Upload PDF</h3>

            {/* The drop box. It's a <div> that also acts as a button:
                role="button" + tabIndex={0} make it reachable with Tab,
                and onKeyDown lets Enter/Space open the picker too. */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              // CHANGED: rounded-lg (a card, not a control) and a 1px dashed
              // border (was 2px), matching the 1px borders everywhere else.
              // While a file hovers over it, the border and fill turn green.
              className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600/30 ${
                isDragging
                  ? 'border-accent-600 bg-accent-50'
                  : 'border-neutral-300 bg-neutral-50/50 hover:border-neutral-400 hover:bg-neutral-50'
              }`}
            >
              <Upload
                className={`h-5 w-5 ${isDragging ? 'text-accent-700' : 'text-neutral-400'}`}
              />
              <p className="text-sm text-neutral-800">
                {isDragging ? 'Drop to upload' : 'Drag PDFs here, or click to choose'}
              </p>
              <p className="text-xs text-neutral-600">
                Details are read from the PDF automatically
              </p>
            </div>

            {uploadNotice && <p className={`${errorText} mt-2`}>{uploadNotice}</p>}
          </section>

          {/* ===== Section 2: Search ===== */}
          <section className="p-4">
            <h3 className={`${sectionLabel} mb-2`}>Find by title or DOI</h3>

            {/* A <form> so pressing Enter in the box runs the search. */}
            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. 10.1126/science.1258096 or a paper title"
                // min-w-0 flex-1: the box takes the spare width; the button keeps its own.
                className={`${input} min-w-0 flex-1`}
              />
              <button
                type="submit"
                disabled={!query.trim() || search.kind === 'searching'}
                className={button('secondary')}
              >
                {search.kind === 'searching' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4 text-neutral-500" />
                )}
                Search
              </button>
            </form>

            {/* What's under the box depends on search.kind. */}
            {search.kind === 'error' && (
              <p className={`${errorText} mt-3`}>{search.message}</p>
            )}

            {search.kind === 'results' && search.results.length === 0 && (
              <p className="mt-3 text-xs text-neutral-600">
                No papers found. Try fewer words, or paste the DOI.
              </p>
            )}

            {search.kind === 'results' && search.results.length > 0 && (
              <ul className="mt-3 divide-y divide-neutral-100">
                {search.results.map((result) => {
                  const key = resultKey(result);
                  const status = rowStatus[key]; // undefined = not clicked yet
                  const doi = normalizeDoi(result.doi);
                  const inLibrary = !!doi && existingDois.has(doi);

                  return (
                    <li key={key} className="py-2.5">
                      {/* items-center: the Add button lines up with the middle
                          of the text, not the top edge. */}
                      <div className="flex items-center gap-3">
                        {/* Left: the paper's details. min-w-0 lets long titles wrap. */}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium leading-snug text-neutral-900">
                            {result.title}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-neutral-600">
                            {shortAuthors(result.authors)}
                            {result.journal && ` · ${result.journal}`}
                            {result.year && ` · ${result.year}`}
                          </p>
                        </div>

                        {/* Right: the Add button, or what happened after clicking it. */}
                        <div className="shrink-0">
                          {inLibrary || status?.kind === 'added' ? (
                            <span className="inline-flex h-7 items-center gap-1 text-xs font-medium text-accent-700">
                              <Check className="h-3.5 w-3.5" />
                              {status?.kind === 'added' ? 'Added' : 'In library'}
                            </span>
                          ) : status?.kind === 'adding' ? (
                            <span className="inline-flex h-7 items-center gap-1 text-xs text-neutral-600">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Finding PDF…
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleAdd(result)}
                              disabled={!result.doi}
                              title={result.doi ? undefined : 'No DOI, so no PDF can be looked up'}
                              // The small size: this is a button inside a dense list.
                              className={button('primary', 'sm')}
                            >
                              {status ? 'Retry' : 'Add'}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* No free PDF: link to the paper so you can download it,
                          then drop it into the upload box at the top. */}
                      {status?.kind === 'no-pdf' && doi && (
                        <p className="mt-1.5 flex items-start gap-1 text-xs text-amber-800">
                          <FileWarning className="mt-px h-3.5 w-3.5 shrink-0" />
                          <span>
                            No free PDF found.{' '}
                            <a
                              href={`https://doi.org/${doi}`}
                              target="_blank" // open in a new tab
                              rel="noopener noreferrer" // the new tab can't control this one
                              className={`${link} inline-flex items-center gap-0.5`}
                            >
                              Open the paper&apos;s page
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            , download the PDF, then drop it in the box above.
                          </span>
                        </p>
                      )}

                      {status?.kind === 'error' && (
                        <p className={`${errorText} mt-1.5`}>{status.message}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
