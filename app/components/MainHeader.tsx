// app/components/MainHeader.tsx

// This line opts into browser, rather than in server rendering.
'use client';

import React from 'react';
// CHANGED: ChevronRight replaces the "/" text between breadcrumbs.
import { ChevronRight, LogOut } from 'lucide-react';
import { Collection } from '@/app/types/collection';
import ExportMenu from './ExportMenu';
import NewPaperMenu from './NewPaperMenu';
import { CitationFormat } from '../services/exportReferencesInCollection';
import { ExtractedMetadata } from '../services/extractMetadataFromPDF';
import { AddFromSearchOutcome } from '../hooks/manageLibrary';
// NEW: shared looks (see app/styles/ui.ts)
import { barPrimary, iconButton } from '@/app/styles/ui';

// Interface is a TypeScript feature used to name and enforce the exact structure, names, and data of the props (properties)
export interface MainHeaderProps {
  collections?: Collection[];
  breadcrumbs?: Collection[]; // list of collections
  activeCollectionId?: string | null; // null = "All Papers"
  isUploading?: boolean;
  onSelectCollection?: (collectionId: string | null) => void;
  onUploadFiles?: (files: File[]) => void;
  onSearchPapers?: (query: string) => Promise<ExtractedMetadata[]>;
  onAddFromSearch?: (
    result: ExtractedMetadata
  ) => Promise<AddFromSearchOutcome>;
  libraryDois?: Set<string>; // DOIs already in the library
  onExportCitations?: (format: CitationFormat) => void;
  exportPaperCount?: number; // how many papers are in view (0 greys out the button)
  userEmail?: string; // shown next to the sign-out button
  onSignOut?: () => void; // runs when "Sign out" is clicked
}

// "new Set()" made once, outside the component, so it's the same object every render.
const NO_DOIS = new Set<string>();

export function MainHeader({
  collections = [],
  breadcrumbs = [],
  activeCollectionId = null,
  isUploading = false,
  onSelectCollection,
  onUploadFiles,
  onSearchPapers,
  onAddFromSearch,
  libraryDois = NO_DOIS,
  onExportCitations,
  exportPaperCount = 0,
  userEmail,
  onSignOut,
}: MainHeaderProps) {
  return (
    // CHANGED: h-14 → barPrimary (h-12), the height shared by every main bar.
    // justify-between pushes the nav to the left and the actions to the right.
    <header className={`${barPrimary} justify-between`}>
      {/* min-w-0 lets a long breadcrumb trail shrink instead of pushing the buttons off screen. */}
      <nav className="flex min-w-0 items-center gap-1.5 text-sm">
        {/* CHANGED: the long title is now a wordmark plus a quieter tagline.
            items-baseline lines the two texts up along the bottom of their letters. */}
        <button
          type="button"
          onClick={() => onSelectCollection?.(null)}
          className="flex shrink-0 items-baseline gap-2 rounded-md px-1 hover:opacity-80"
        >
          <span className="font-serif text-lg font-semibold text-accent-800">
            Peruse
          </span>
          {/* hidden md:inline = not shown on narrow windows, shown from 768px up. */}
          <span className="hidden text-xs text-neutral-600 md:inline">
            One stop for reading science v0.3 alpha
          </span>
        </button>

        {breadcrumbs.map((crumb) => (
          <React.Fragment key={crumb.id}>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            <button
              type="button"
              onClick={() => onSelectCollection?.(crumb.id)}
              // truncate = cut a very long name with "…" rather than wrapping.
              className={`max-w-[12rem] truncate rounded px-1 ${
                crumb.id === activeCollectionId
                  ? 'font-medium text-neutral-900'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              {crumb.name}
            </button>
          </React.Fragment>
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        {/* Only drawn when the parent gave us an export function. */}
        {onExportCitations && (
          <ExportMenu
            onExport={onExportCitations}
            paperCount={exportPaperCount}
          />
        )}

        {/* Drawn only when every function it needs was passed in. */}
        {onUploadFiles && onSearchPapers && onAddFromSearch && (
          <NewPaperMenu
            onUploadFiles={onUploadFiles}
            onSearch={onSearchPapers}
            onAddFromSearch={onAddFromSearch}
            existingDois={libraryDois}
            isUploading={isUploading}
          />
        )}

        {onSignOut && (
          // A thin divider (border-l) separates "your account" from the actions.
          <div className="ml-1 flex items-center gap-1 border-l border-neutral-200 pl-3">
            {userEmail && (
              <span className="hidden max-w-[160px] truncate text-xs text-neutral-600 lg:inline">
                {userEmail}
              </span>
            )}
            <button
              type="button"
              onClick={onSignOut}
              title="Sign out"
              className={iconButton()}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

export default MainHeader;
