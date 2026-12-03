'use client';

// app/components/LibraryWorkspace.tsx
// The logged-in screen: header on top, sidebar on the left, and the paper
// list (or graph) filling the rest. page.tsx only renders this once you're
// logged in, so useLibrary() never loads papers for logged-out visitors.

import { useState } from 'react';
// NEW: icons for the List / Graph switch.
import { List, Network } from 'lucide-react';

import MainHeader from './MainHeader';
import CollectionSidebar from './CollectionSidebar';
import PaperList from './PaperList';
import PdfReader from './PdfReader';
import CollectionGraph from './ConnectionsGraph';

import { useLibrary } from '../hooks/manageLibrary';
// NEW: shared looks
import { barSecondary, segmented, segmentedItem } from '../styles/ui';

export interface LibraryWorkspaceProps {
  userEmail?: string;
  onSignOut: () => void;
}

// NEW (task #2): the two views, as a type of its own so showView can use it.
type View = 'list' | 'graph';

export default function LibraryWorkspace({
  userEmail,
  onSignOut,
}: LibraryWorkspaceProps) {
  const library = useLibrary();
  const [view, setView] = useState<View>('list');

  // NEW (task #2): becomes true the first time you open the graph, and then
  // STAYS true. From that moment the graph is kept on the page even while
  // you look at the list: it's only hidden, never removed. So when you come
  // back, it's the very same graph, with every card where you left it.
  // (Before, switching to List removed the graph completely, and switching
  // back built a new one, which laid itself out again from scratch.)
  // It starts false so the graph isn't built, and doesn't look up
  // abstracts, until you actually ask for it.
  const [graphOpened, setGraphOpened] = useState(false);

  // NEW (task #2): one function for both buttons, so opening the graph
  // always remembers that it has been opened.
  function showView(next: View) {
    setView(next);
    if (next === 'graph') setGraphOpened(true);
  }

  const count = library.papers.length; // NEW: shown at the right of the toolbar

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-white">
      <MainHeader
        breadcrumbs={library.breadcrumbs}
        activeCollectionId={library.activeCollectionId}
        isUploading={library.isUploading}
        onSelectCollection={library.setActiveCollectionId}
        onUploadFiles={library.uploadFiles}
        onSearchPapers={library.searchPapers}
        onAddFromSearch={library.addPaperFromSearch}
        libraryDois={library.libraryDois}
        onExportCitations={library.exportCitations}
        exportPaperCount={count}
        userEmail={userEmail}
        onSignOut={onSignOut}
      />

      <div className="flex flex-1 overflow-hidden">
        <CollectionSidebar
          collections={library.collections}
          activeCollectionId={library.activeCollectionId}
          onSelectCollection={library.setActiveCollectionId}
          onCreateCollection={(name, parentId) =>
            library.createCollection(name, parentId)
          }
          onDeleteCollection={library.deleteCollection}
          // FIXED: this prop was missing. CollectionSidebar requires it (for
          // Move / Colour / Rename), so TypeScript flagged this line, and the
          // right-click actions had nothing to call. useLibrary already returns it.
          onUpdateCollection={library.updateCollection}
        />

        <main className="flex flex-1 flex-col overflow-hidden">
          {/* CHANGED: two bare text buttons became a segmented switch in an
              h-10 toolbar, the same height as the sidebar's "Library" row. */}
          <div className={`${barSecondary} justify-between`}>
            <div className={segmented('sm')}>
              <button
                type="button"
                onClick={() => showView('list')} // CHANGED (task #2): was setView
                className={segmentedItem(view === 'list')}
              >
                <List className="h-3.5 w-3.5" />
                List
              </button>
              <button
                type="button"
                onClick={() => showView('graph')} // CHANGED (task #2): was setView
                className={segmentedItem(view === 'graph')}
              >
                <Network className="h-3.5 w-3.5" />
                Graph
              </button>
            </div>

            {/* tabular-nums = every digit the same width, so the number doesn't wobble. */}
            <span className="text-xs tabular-nums text-neutral-600">
              {count} {count === 1 ? 'paper' : 'papers'}
            </span>
          </div>

          {/* CHANGED (task #2): the list and the graph are no longer an
              either/or (`view === 'list' ? <PaperList/> : <CollectionGraph/>`).
              The list is still only there while it's showing... */}
          {view === 'list' && (
            <PaperList
              papers={library.papers}
              onSelectPaper={(paper) => library.setOpenPaperId(paper.id)}
              collections={library.collections}
              onMovePaper={library.movePaper}
              onDeletePaper={library.deletePaper}
              activeCollectionId={library.activeCollectionId}
            />
          )}

          {/* ...but the graph, once opened, is always there. When the list is
              showing, its wrapper gets Tailwind's `hidden` class
              (display: none): invisible and takes no space, but React keeps
              it, and the simulation, the zoom and the legend's ticks with it.
              min-h-0 lets the wrapper shrink to fit the screen (a flex item
              otherwise refuses to be shorter than its contents). */}
          {graphOpened && (
            <div
              className={
                view === 'graph' ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'
              }
            >
              <CollectionGraph
                papers={library.papers}
                onSelectPaper={(paper) => library.setOpenPaperId(paper.id)}
                onFetchMissingAbstracts={library.fetchMissingAbstracts}
                isFetchingAbstracts={library.isFetchingAbstracts}
                abstractsError={library.abstractsError}
                // NEW (task #2): each collection keeps its own layout.
                // `??` = use 'all' when no collection is open (All Papers).
                layoutKey={library.activeCollectionId ?? 'all'}
              />
            </div>
          )}
        </main>
      </div>

      {library.openPaper && (
        <PdfReader
          paper={library.openPaper}
          onClose={() => library.setOpenPaperId(null)}
          onUpdateHighlights={library.updatePaperHighlights}
        />
      )}
    </div>
  );
}
