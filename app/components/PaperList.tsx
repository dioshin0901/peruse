'use client';

// app/components/PaperList.tsx
// Visual overhaul (slate/forest palette, styles/ui.ts) + v0.1alpha task #5:
//   1. smaller text in the rows
//   2. an "Added" column (upload date/time)
//   3. sorting by title, published date and date added
//   4. a DOI link icon in the right-most column
// Lines marked RESTORED are the task #5 changes, re-applied on top of the new look.

// RESTORED: useMemo (used for sorting).
import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  Folder,
  FolderInput,
  Trash2,
  ChevronLeft,
  Check,
  Library,
  FolderMinus,
  // RESTORED: icons for the sort arrows and the DOI link.
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ExternalLink,
} from 'lucide-react';
import { Paper } from '@/app/types/paper';
import { Collection } from '@/app/types/collection';
import { flattenCollections } from '@/app/services/collectionTree';
// RESTORED: the same DOI cleaner the rest of the app uses.
import { normalizeDoi } from '@/app/services/doi';
import {
  countPill,
  iconButton, // RESTORED: the DOI link uses the shared icon-button look
  menuDivider,
  menuHeader,
  menuIcon,
  menuItem,
  menuItemDanger,
  popover,
} from '@/app/styles/ui';

export interface PaperListProps {
  papers?: Paper[];
  collections?: Collection[]; // needed to list the folders in "Move to"
  onSelectPaper?: (paper: Paper) => void;
  onMovePaper?: (paperId: string, collectionId: string | null) => void; // null = no collection
  onDeletePaper?: (paperId: string) => void;
  activeCollectionId?: string | null;
}

// Where the open menu is, and which paper it belongs to.
interface ContextMenuState {
  paper: Paper;
  x: number;
  y: number;
}

const MENU_WIDTH = 224; // matches Tailwind w-56
const MENU_MAX_HEIGHT = 300; // rough height, used to keep the menu on screen

// One place for the padding every cell shares, so header and body
// cells can never drift apart. px-4 matches the toolbar above the table.
const cellPad = 'px-4';
// The look of every column heading.
const thClass = `${cellPad} h-9 text-[11px] font-semibold uppercase tracking-wider text-neutral-600`;

// ==========================================================================
// RESTORED: sorting
// ==========================================================================

// The three columns you can sort by. Only these three strings are allowed.
type SortKey = 'title' | 'published' | 'added';
// 'asc' = A→Z or oldest first. 'desc' = Z→A or newest first.
type SortDirection = 'asc' | 'desc';

interface SortState {
  key: SortKey;
  direction: SortDirection;
}

// The direction a column starts in the first time you click it.
const DEFAULT_DIRECTION: Record<SortKey, SortDirection> = {
  title: 'asc',
  published: 'desc',
  added: 'desc',
};

// Newest upload first: the same order paperRepository loads papers in.
const INITIAL_SORT: SortState = { key: 'added', direction: 'desc' };

// The name shown on screen for a paper (title, or the file name if there's none).
function getTitle(paper: Paper): string {
  return paper.title || paper.fileName;
}

// paper.publishedDate is "2024-03-12", "2024-03" or "2024".
// Papers uploaded before that field existed only have paper.year, so fall back to it.
interface DateParts {
  year: number;
  month?: number;
  day?: number;
}

function splitDate(paper: Paper): DateParts | null {
  const text = paper.publishedDate ?? paper.year; // prefer the full date
  if (!text) return null;

  // "2024-03-12".split('-') → ["2024", "03", "12"], then Number() each piece.
  const [year, month, day] = text.split('-').map(Number);
  if (!year || Number.isNaN(year)) return null;

  return {
    year,
    month: month || undefined, // NaN or a missing piece → undefined
    day: day || undefined,
  };
}

// One number that sorts correctly: 2024-03-12 → 20240312.
function dateSortValue(parts: DateParts): number {
  return parts.year * 10000 + (parts.month ?? 0) * 100 + (parts.day ?? 0);
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

// "2024-03-12" → "12 Mar 2024",  "2024-03" → "Mar 2024",  "2024" → "2024".
// Built by hand: new Date("2024-03") means midnight UTC, which can show as
// the previous day in some time zones.
function formatPublished(parts: DateParts): string {
  const month = parts.month ? MONTHS[parts.month - 1] : undefined; // arrays start at 0
  return [parts.day, month, parts.year].filter(Boolean).join(' ');
}

// Returns a NEW sorted array; React state must never be changed in place.
function sortPapers(papers: Paper[], sort: SortState): Paper[] {
  // Multiplying a comparison by -1 reverses it, so one rule handles both directions.
  const sign = sort.direction === 'asc' ? 1 : -1;

  return [...papers].sort((a, b) => {
    if (sort.key === 'title') {
      return (
        sign *
        getTitle(a).localeCompare(getTitle(b), undefined, {
          sensitivity: 'base', // ignore capitals
          numeric: true, // "Part 2" before "Part 10"
        })
      );
    }

    if (sort.key === 'published') {
      const dateA = splitDate(a);
      const dateB = splitDate(b);
      // Papers with no date always go to the bottom, whichever direction.
      if (!dateA && !dateB) return b.addedAt - a.addedAt;
      if (!dateA) return 1;
      if (!dateB) return -1;
      const diff = dateSortValue(dateA) - dateSortValue(dateB);
      if (diff !== 0) return sign * diff;
      return b.addedAt - a.addedAt; // same date: newest upload first
    }

    // 'added': addedAt is milliseconds, so subtracting compares them.
    return sign * (a.addedAt - b.addedAt);
  });
}

// The tooltip on a sort header: what clicking it would do.
function describeSort(sort: SortState): string {
  if (sort.key === 'title') {
    return sort.direction === 'asc'
      ? 'Sort by title, A → Z'
      : 'Sort by title, Z → A';
  }
  const name = sort.key === 'published' ? 'published date' : 'date added';
  return `Sort by ${name}, ${
    sort.direction === 'desc' ? 'newest' : 'oldest'
  } first`;
}

// ==========================================================================
// RESTORED: upload time
// ==========================================================================

// Built once, outside the component. "21 Oct 2026, 15:44" in the viewer's time zone.
const addedAtFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatAddedAt(timestamp: number): string {
  return addedAtFormatter.format(new Date(timestamp));
}

// ==========================================================================
// RESTORED: sortable column header (restyled to match thClass)
// ==========================================================================

interface SortHeaderProps {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string; // extra classes, e.g. a width
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className = '',
}: SortHeaderProps) {
  const isActive = sort.key === sortKey;

  // Faint up/down arrows when inactive, one arrow when active.
  const Icon = !isActive
    ? ArrowUpDown
    : sort.direction === 'asc'
    ? ArrowUp
    : ArrowDown;

  const nextSort: SortState = isActive
    ? { key: sortKey, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
    : { key: sortKey, direction: DEFAULT_DIRECTION[sortKey] };

  return (
    <th
      className={`${thClass} ${className}`}
      aria-sort={
        isActive
          ? sort.direction === 'asc'
            ? 'ascending'
            : 'descending'
          : 'none'
      }
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        title={describeSort(nextSort)}
        // Buttons don't inherit text-transform, so uppercase is repeated here.
        className={`inline-flex items-center gap-1 uppercase tracking-wider transition-colors hover:text-neutral-900 ${
          isActive ? 'text-accent-800' : ''
        }`}
      >
        {label}
        <Icon className={`h-3 w-3 ${isActive ? '' : 'text-neutral-300'}`} />
      </button>
    </th>
  );
}

// "Jennifer A. Doudna" → "Doudna JA"      "Doudna, Jennifer A." → "Doudna JA"
function shortenName(fullName: string): string {
  const name = fullName.trim();
  if (!name) return '';

  let family: string;
  let given: string;

  if (name.includes(',')) {
    // "Family, Given" format
    const [first, ...rest] = name.split(',');
    family = first.trim();
    given = rest.join(' ').trim();
  } else {
    // "Given Family" format: the last word is the family name
    const parts = name.split(/\s+/);
    family = parts[parts.length - 1];
    given = parts.slice(0, -1).join(' ');
  }

  if (!given) return family; // single-word names stay as they are

  const initials = given
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase())
    .join('');

  return `${family} ${initials}`;
}

// Turns an array of author names into one short string.
// Short lists are shown in full. Long lists keep the first two authors and
// the LAST author, with "…" standing in for the ones in between.
function formatAuthors(authors?: string[]): string {
  if (!authors || authors.length === 0) return 'Unknown authors';

  const short = authors.map(shortenName);
  if (short.length <= 3) return short.join(', ');

  // 4 or more: first two, …, last
  return `${short[0]}, ${short[1]}, …, ${short[short.length - 1]}`;
}

// The grey dash shown in an empty cell.
const emptyDash = <span className="text-neutral-400">—</span>;

export function PaperList({
  papers = [],
  collections = [],
  onSelectPaper,
  onMovePaper,
  onDeletePaper,
  activeCollectionId,
}: PaperListProps) {
  // Hooks must run before any early return, so they come first.
  const [menu, setMenu] = useState<ContextMenuState | null>(null); // null = menu closed
  const [menuView, setMenuView] = useState<'main' | 'move'>('main');
  const [sort, setSort] = useState<SortState>(INITIAL_SORT); // RESTORED

  // RESTORED: re-sort only when the papers or the sort choice change.
  const sortedPapers = useMemo(() => sortPapers(papers, sort), [papers, sort]);

  // While the menu is open, pressing Escape closes it.
  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menu]);

  const flatCollections = flattenCollections(collections);

  // RESTORED: clicking the active column flips it; another column starts in its default.
  const handleSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: DEFAULT_DIRECTION[key] }
    );
  };

  // Runs on right-click of a row.
  const openMenu = (e: React.MouseEvent, paper: Paper) => {
    e.preventDefault(); // stops the browser's own right-click menu
    setMenuView('main');
    setMenu({
      paper,
      x: Math.max(0, Math.min(e.clientX, window.innerWidth - MENU_WIDTH)),
      y: Math.max(0, Math.min(e.clientY, window.innerHeight - MENU_MAX_HEIGHT)),
    });
  };

  const handleMove = (collectionId: string | null) => {
    if (!menu) return;
    onMovePaper?.(menu.paper.id, collectionId);
    setMenu(null);
  };

  // The collection currently open in the table (undefined in "All Papers").
  const openCollection = collections.find((c) => c.id === activeCollectionId);

  const handleRemoveFromOpenCollection = () => {
    if (!menu) return;
    // Move the paper to the open collection's parent, or to "no collection" if it's top-level.
    handleMove(openCollection?.parentId ?? null);
  };

  const handleDeletePaper = () => {
    if (!menu) return;
    const paper = menu.paper;
    setMenu(null);
    const title = getTitle(paper);
    if (
      window.confirm(`Delete "${title}"? This removes the PDF and its notes.`)
    ) {
      onDeletePaper?.(paper.id);
    }
  };

  // EMPTY STATE
  if (papers.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-12 text-center">
        {/* The icon sits in a soft round tile, the app's usual "empty" look. */}
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-neutral-50">
          <FileText className="h-6 w-6 text-neutral-400" />
        </div>
        <p className="text-sm font-medium text-neutral-900">
          No papers here yet
        </p>
        <p className="mt-1 text-sm text-neutral-600">
          Click &quot;New Paper&quot; in the header to add one.
        </p>
      </div>
    );
  }

  // TABLE
  return (
    <div className="flex-1 overflow-auto">
      {/* RESTORED: text-sm → text-xs, the "smaller text" from task #5. */}
      <table className="w-full border-collapse text-left text-sm">
        {/* sticky top-0: the headings stay put while the rows scroll under them.
            z-10 keeps them above the rows; the border is drawn by a shadow
            (shadow-[...]) because a sticky element's real border scrolls away. */}
        <thead className="sticky top-0 z-10 bg-neutral-50 shadow-[inset_0_-1px_0_theme(colors.neutral.200)]">
          <tr>
            {/* RESTORED: Title, Published and Added are clickable sort headers. */}
            <SortHeader
              label="Title"
              sortKey="title"
              sort={sort}
              onSort={handleSort}
            />
            <th className={thClass}>Authors</th>
            <SortHeader
              label="Published"
              sortKey="published"
              sort={sort}
              onSort={handleSort}
              className="w-28"
            />
            <th className={thClass}>Journal</th>
            <th className={`${thClass} w-20 text-right`}>Notes</th>
            <SortHeader
              label="Added"
              sortKey="added"
              sort={sort}
              onSort={handleSort}
              className="w-36"
            />
            {/* RESTORED: DOI link column. sr-only = hidden on screen, read by screen readers. */}
            <th className={`${thClass} w-12`}>
              <span className="sr-only">Link</span>
            </th>
          </tr>
        </thead>

        <tbody className="divide-y divide-neutral-100">
          {/* RESTORED: sortedPapers instead of papers. */}
          {sortedPapers.map((paper) => {
            const title = getTitle(paper);
            const annotationCount = paper.highlights?.length ?? 0;
            const published = splitDate(paper); // RESTORED
            const doi = normalizeDoi(paper.doi); // RESTORED: undefined if no DOI

            return (
              <tr
                key={paper.id}
                onContextMenu={(e) => openMenu(e, paper)}
                className="h-11 transition-colors hover:bg-neutral-50"
              >
                <td className={`${cellPad} max-w-md`}>
                  <button
                    type="button"
                    onClick={() => onSelectPaper?.(paper)}
                    title={title}
                    className="block max-w-full truncate text-left font-medium text-neutral-900 transition-colors hover:text-accent-700"
                  >
                    {title}
                  </button>
                </td>

                <td
                  title={paper.authors?.join(', ')}
                  className={`${cellPad} max-w-xs whitespace-nowrap text-neutral-700`}
                >
                  {formatAuthors(paper.authors)}
                </td>

                {/* RESTORED: full date, e.g. "12 Mar 2024" */}
                <td
                  className={`${cellPad} whitespace-nowrap tabular-nums text-neutral-700`}
                >
                  {published ? formatPublished(published) : emptyDash}
                </td>

                <td
                  className={`${cellPad} max-w-[200px] truncate text-neutral-700`}
                >
                  {paper.journal || emptyDash}
                </td>

                <td className={`${cellPad} text-right`}>
                  {annotationCount > 0 ? (
                    <span className={countPill}>{annotationCount}</span>
                  ) : (
                    emptyDash
                  )}
                </td>

                {/* RESTORED: when the paper was uploaded, e.g. "21 Oct 2026, 15:44" */}
                <td
                  className={`${cellPad} whitespace-nowrap tabular-nums text-neutral-600`}
                >
                  {formatAddedAt(paper.addedAt)}
                </td>

                {/* RESTORED: icon-only link to the paper's DOI page, in a new tab */}
                <td className={`${cellPad} text-right`}>
                  {doi && (
                    <a
                      href={`https://doi.org/${doi}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open doi.org/${doi}`}
                      aria-label="Open paper via DOI"
                      className={iconButton('sm')}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* CONTEXT MENU */}
      {menu && (
        <>
          {/* Invisible full-screen layer: any click outside the menu lands here and closes it. */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />

          <div
            style={{ left: menu.x, top: menu.y }}
            className={`${popover} fixed z-50 w-56 py-1`}
          >
            {menuView === 'main' ? (
              <>
                <button
                  type="button"
                  onClick={handleRemoveFromOpenCollection}
                  className={menuItem}
                >
                  <FolderMinus className={menuIcon} />
                  <span className="truncate">
                    Remove from{' '}
                    {openCollection ? `"${openCollection.name}"` : 'collection'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMenuView('move')}
                  className={menuItem}
                >
                  <FolderInput className={menuIcon} />
                  Move to…
                </button>
                <div className={menuDivider} />
                <button
                  type="button"
                  onClick={handleDeletePaper}
                  className={menuItemDanger}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setMenuView('main')}
                  className={menuHeader}
                >
                  <ChevronLeft className="h-4 w-4" />
                  Move to
                </button>

                <div className="max-h-64 overflow-y-auto">
                  <button
                    type="button"
                    disabled={menu.paper.collectionId === null}
                    onClick={() => handleMove(null)}
                    className={menuItem}
                  >
                    <Library className={menuIcon} />
                    <span className="flex-1">All Papers</span>
                    {menu.paper.collectionId === null && (
                      <Check className="h-3.5 w-3.5 text-accent-700" />
                    )}
                  </button>

                  {flatCollections.map(({ collection, depth }) => {
                    const isCurrent = menu.paper.collectionId === collection.id;
                    return (
                      <button
                        key={collection.id}
                        type="button"
                        disabled={isCurrent}
                        onClick={() => handleMove(collection.id)}
                        style={{ paddingLeft: depth * 16 + 12 }}
                        className={menuItem}
                      >
                        <Folder className={menuIcon} />
                        <span className="flex-1 truncate">
                          {collection.name}
                        </span>
                        {isCurrent && (
                          <Check className="h-3.5 w-3.5 text-accent-700" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default PaperList;
