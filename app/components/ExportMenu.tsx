// app/components/ExportMenu.tsx
// The "Export Citations" button plus the small menu that drops down
// under it (BibTeX / RIS). It's its own component so MainHeader stays simple:
// MainHeader just places <ExportMenu />, and this file handles opening/closing.

'use client';

import { useEffect, useRef, useState } from 'react';
import { FileDown, ChevronDown } from 'lucide-react';
import { CitationFormat } from '../services/exportReferencesInCollection';
// NEW: shared looks
import { button, popover, sectionLabel } from '../styles/ui';

export interface ExportMenuProps {
  // Called with the format the user picked. The parent decides what "export" means.
  onExport: (format: CitationFormat) => void;
  // How many papers would be exported (the papers currently in view).
  // 0 → the button is greyed out, because an empty file isn't useful.
  paperCount: number;
}

// The menu's choices. "as const" tells TypeScript these exact strings never change,
// so each "format" counts as a CitationFormat, not just any string.
const OPTIONS = [
  { format: 'bibtex', label: 'BibTeX (.bib)', hint: 'LaTeX, Overleaf, Zotero' },
  { format: 'ris', label: 'RIS (.ris)', hint: 'EndNote, Mendeley, Zotero' },
] as const;

export default function ExportMenu({ onExport, paperCount }: ExportMenuProps) {
  // Whether the dropdown is showing. Starts closed.
  const [isOpen, setIsOpen] = useState(false);

  // A reference to the wrapper <div> around the button AND the menu,
  // used below to tell "clicked inside" from "clicked somewhere else".
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Close the menu when the user clicks anywhere outside it, or presses Escape.
  // useEffect runs after React has drawn the component. The [isOpen] at the end
  // means "run this again whenever isOpen changes".
  useEffect(() => {
    if (!isOpen) return; // nothing to listen for while closed

    const handleMouseDown = (e: MouseEvent) => {
      // e.target is the element that was clicked. "as Node" tells TypeScript it's a page element.
      // .contains() is true if it's the wrapper itself or anything inside it.
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };

    // Start listening on the whole page...
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);

    // ...and the function returned here is React's "clean-up": it runs when the
    // menu closes (or the component disappears), so listeners don't pile up.
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  // Runs when one of the menu items is clicked.
  const handlePick = (format: CitationFormat) => {
    setIsOpen(false); // close first, so the menu doesn't hang around during the download
    onExport(format); // hand the choice up to the parent
  };

  const isDisabled = paperCount === 0;

  return (
    // "relative" lets the menu below be positioned relative to this box.
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        // "(open) => !open" flips the current value: closed → open, open → closed.
        onClick={() => setIsOpen((open) => !open)}
        disabled={isDisabled}
        title={isDisabled ? 'No papers to export in this view' : undefined}
        // These two "aria-" attributes tell screen readers this button opens a menu.
        aria-haspopup="menu"
        aria-expanded={isOpen}
        // CHANGED: secondary (white, outlined), not solid green. New Paper is
        // the header's one primary action; two solid buttons side by side
        // competed for attention.
        className={button('secondary')}
      >
        <FileDown className="h-4 w-4 text-neutral-500" />
        Export
        <ChevronDown
          // Rotate the arrow upside-down while the menu is open.
          className={`h-3.5 w-3.5 text-neutral-500 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {/* "isOpen && (...)" = only draw the menu when isOpen is true. */}
      {isOpen && (
        <div
          role="menu"
          // CHANGED: the shared popover look. mt-1.5 = the same gap under every dropdown.
          className={`${popover} absolute right-0 z-50 mt-1.5 w-60 py-1`}
        >
          <p className={`${sectionLabel} px-3 pb-1 pt-1.5`}>
            Export {paperCount} {paperCount === 1 ? 'paper' : 'papers'} as
          </p>

          {/* .map() turns each option into a button. "key" lets React track each one. */}
          {OPTIONS.map((option) => (
            <button
              key={option.format}
              type="button"
              role="menuitem"
              onClick={() => handlePick(option.format)}
              // Two-line items, so they're taller than a plain menu row (py-2, not h-8).
              className="flex w-full flex-col items-start px-3 py-2 text-left transition-colors hover:bg-neutral-50"
            >
              <span className="text-sm text-neutral-900">{option.label}</span>
              <span className="text-xs text-neutral-600">{option.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
