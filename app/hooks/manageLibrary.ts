// src/hooks/useLibrary.ts

// CHANGED (step 3): + useRef (for the abstract lookup, step 4)
import { useState, useMemo, useCallback, useRef } from 'react';

// --- FEATURE HOOK IMPORTS ---
import { useManagePapers } from './managePapers';
import { useManageCollections } from './manageCollections';

// --- SERVICE IMPORTS ---
// "as downloadCitations" renames the import inside this file only,
// so it doesn't clash with the exportCitations function we define below.
import {
  exportCitations as downloadCitations,
  CitationFormat,
} from '../services/exportReferencesInCollection';
// NEW: the title/DOI search and the free-PDF finder.
import {
  searchPapers,
  findOpenAccessPdf,
  pdfFileNameFor,
} from '../services/paperSearch';
import { normalizeDoi } from '../services/doi';
// NEW (step 4): replaces step 3's openAlex import.
import { fetchAbstractsByDoi } from '../services/abstracts';

// --- TYPE IMPORTS ---
import { Paper } from '../types/paper';
import { ExtractedMetadata } from '../services/extractMetadataFromPDF';

// NEW: what happened when the user clicked "Add" on a search result.
//   'added'  → a free PDF was found and the paper is now in the library
//   'no-pdf' → the paper exists, but there's no free PDF to download
// Exported so NewPaperMenu can use the same type.
export type AddFromSearchOutcome = 'added' | 'no-pdf';

/**
 * MASTER HOOK: useLibrary
 *
 * Unifies paper management, nested folder hierarchies, search filtering,
 * and cross-hook state synchronization into one easy-to-use interface.
 */
export function useLibrary() {
  // 1. Initialize core feature hooks
  const paperManager = useManagePapers();

  // Pass allPapers into collection manager so paper counts per collection stay live
  const collectionManager = useManageCollections(paperManager.allPapers);

  // Which paper is open in the PDF reader (null = reader closed).
  // We store only the id so the reader always gets the latest version of the paper.
  const [openPaperId, setOpenPaperId] = useState<string | null>(null);

  // Holds the message when an upload fails (null = no upload error).
  const [uploadError, setUploadError] = useState<string | null>(null);

  // NEW (step 4): Europe PMC abstract lookups, for the connections graph's
  // "similar wording" links. (Replaces step 3's topic lookups.)
  //   isFetchingAbstracts - true while a lookup is running (the graph says so)
  //   abstractsError      - the message if the last lookup failed, else null
  const [isFetchingAbstracts, setIsFetchingAbstracts] = useState(false);
  const [abstractsError, setAbstractsError] = useState<string | null>(null);
  // A ref (not state) to stop two lookups running at once: it changes
  // instantly, without waiting for a re-render like state would.
  const abstractsInFlight = useRef(false);

  // ==========================================================================
  // 2. CROSS-HOOK LOGIC: Branch Paper Filtering
  // ==========================================================================
  /**
   * Computes which papers to show in the table.
   * If a collection is selected, shows papers in that folder AND all its sub-folders.
   * If no collection is selected (null), shows all papers in the library.
   */
  const visiblePapers = useMemo<Paper[]>(() => {
    const activeId = collectionManager.activeCollectionId;

    // View: "All Papers" -> return search-filtered list from paperManager
    if (!activeId) {
      return paperManager.papers;
    }

    // Get active collection ID + all nested child/grandchild folder IDs
    const folderIdsInBranch =
      collectionManager.getCollectionAndDescendantIds(activeId);

    // Filter papers to those belonging to any folder in this branch
    return paperManager.papers.filter(
      (paper) =>
        paper.collectionId !== null &&
        folderIdsInBranch.includes(paper.collectionId)
    );
  }, [
    paperManager.papers,
    collectionManager.activeCollectionId,
    collectionManager.getCollectionAndDescendantIds,
  ]);

  /**
   * The full Paper object for the open reader, found by id from the complete library.
   * Recomputed whenever papers change, so new highlights show up immediately.
   */
  const openPaper = useMemo<Paper | null>(
    () => paperManager.allPapers.find((p) => p.id === openPaperId) ?? null,
    [paperManager.allPapers, openPaperId]
  );

  /**
   * NEW: every DOI already in the library, cleaned with normalizeDoi so that
   * "https://doi.org/10.1/X" and "10.1/x" count as the same paper.
   * The search results use this to mark papers you already have.
   * A Set is used because "set.has(x)" is an instant lookup.
   */
  const libraryDois = useMemo<Set<string>>(() => {
    const dois = new Set<string>();
    for (const paper of paperManager.allPapers) {
      const doi = normalizeDoi(paper.doi);
      if (doi) dois.add(doi);
    }
    return dois;
  }, [paperManager.allPapers]);

  // ==========================================================================
  // 3. CONVENIENCE HELPERS
  // ==========================================================================
  /**
   * Uploads a paper directly into the currently active collection folder.
   */
  const uploadToActiveCollection = useCallback(
    async (file: File): Promise<Paper> => {
      return await paperManager.uploadPaper(
        file,
        collectionManager.activeCollectionId
      );
    },
    [collectionManager.activeCollectionId, paperManager]
  );

  /**
   * Uploads several files, one after another, into the active collection.
   * Errors are caught here and stored in uploadError, so the UI can display them.
   */
  const uploadFiles = useCallback(
    async (files: File[]): Promise<void> => {
      setUploadError(null);

      try {
        for (const file of files) {
          await uploadToActiveCollection(file);
        }
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Upload failed.');
      }
    },
    [uploadToActiveCollection]
  );

  /**
   * NEW: Adds a paper picked from the title/DOI search.
   * 1. Asks the server for a free PDF of it.
   * 2. If there is one, uploads it into the open collection, reusing the
   *    metadata the search already found (so the PDF isn't read again).
   * Errors (network down, Supabase refuses…) are thrown, so the menu can
   * show them next to the result that was clicked.
   */
  const addPaperFromSearch = useCallback(
    async (result: ExtractedMetadata): Promise<AddFromSearchOutcome> => {
      if (!result.doi) return 'no-pdf'; // without a DOI we can't look for a PDF

      const file = await findOpenAccessPdf(result.doi, pdfFileNameFor(result));
      if (!file) return 'no-pdf';

      await paperManager.uploadPaper(
        file,
        collectionManager.activeCollectionId,
        result // the known metadata: uploadPaper's new optional third argument
      );
      return 'added';
    },
    [collectionManager.activeCollectionId, paperManager]
  );

  /**
   * NEW (step 4): look up Europe PMC abstracts for any of these papers that
   * have a DOI but have never been looked up (abstract === undefined), and
   * save them. The connections graph calls this with the papers it's showing.
   * (Replaces step 3's fetchMissingTopics; same shape, different data.)
   *
   * A paper Europe PMC has no abstract for gets '' ("looked up, none found"),
   * so it isn't asked about again every time the graph opens.
   * Errors are caught and stored in abstractsError, not thrown: the graph
   * still works, it just compares those papers by title alone.
   */
  const fetchMissingAbstracts = useCallback(
    async (papersToCheck: Paper[]): Promise<void> => {
      // Only papers we CAN look up (a DOI) and HAVEN'T yet.
      const missing = papersToCheck.filter(
        (paper) => paper.abstract === undefined && normalizeDoi(paper.doi)
      );
      // Nothing to do, or a lookup is already running: stop.
      if (missing.length === 0 || abstractsInFlight.current) return;

      abstractsInFlight.current = true;
      setIsFetchingAbstracts(true);
      setAbstractsError(null);

      try {
        // `as string`: the filter above already kept only papers with a DOI.
        const abstractsByDoi = await fetchAbstractsByDoi(
          missing.map((paper) => paper.doi as string)
        );

        // Turn "DOI -> abstract" into "paper id -> abstract", which is what
        // saveAbstracts wants. None on Europe PMC -> ''.
        const abstractsByPaperId = new Map<string, string>();
        for (const paper of missing) {
          const doi = normalizeDoi(paper.doi) as string;
          abstractsByPaperId.set(paper.id, abstractsByDoi.get(doi) ?? '');
        }

        await paperManager.saveAbstracts(abstractsByPaperId);
      } catch (err) {
        console.error('Europe PMC abstract lookup failed:', err);
        setAbstractsError(
          err instanceof Error ? err.message : 'Could not reach Europe PMC.'
        );
      } finally {
        abstractsInFlight.current = false;
        setIsFetchingAbstracts(false);
      }
    },
    [paperManager.saveAbstracts]
  );

  /**
   * Exports the papers currently in view as a citation file.
   * "In view" = visiblePapers, i.e. exactly what the paper list is showing:
   * the open collection plus its sub-collections, or everything in All Papers.
   */
  const exportCitations = useCallback(
    (format: CitationFormat): void => {
      if (visiblePapers.length === 0) return; // nothing to export

      // Name the file after the open collection. breadcrumbs is the path from the
      // top folder down to the open one, so its LAST item is the open collection.
      // "length - 1" is the index of the last item. In All Papers the list is empty,
      // so this reads index -1, which gives undefined (no crash).
      const crumbs = collectionManager.breadcrumbs;
      const activeCollection = crumbs[crumbs.length - 1];
      const baseName = activeCollection?.name ?? 'All-Papers';

      downloadCitations(visiblePapers, format, baseName);
    },
    [visiblePapers, collectionManager.breadcrumbs]
  );

  // ==========================================================================
  // 4. UNIFIED PUBLIC API
  // ==========================================================================
  return {
    // --- Data Streams ---
    papers: visiblePapers, // Filtered papers ready for Table display
    allPapers: paperManager.allPapers, // Complete unfiltered paper library
    totalPaperCount: paperManager.allPapers.length,
    libraryDois, // NEW: DOIs already in the library

    // --- Collection State ---
    collections: collectionManager.collections,
    activeCollectionId: collectionManager.activeCollectionId,
    breadcrumbs: collectionManager.breadcrumbs,
    paperCounts: collectionManager.paperCounts,

    // --- Reader State ---
    openPaper,

    // --- Search State ---
    searchQuery: paperManager.searchQuery,

    // --- Status Flags ---
    isLoading: paperManager.isLoading || collectionManager.isLoading,
    isUploading: paperManager.isUploading,
    isFetchingAbstracts, // NEW (step 4)
    abstractsError, // NEW (step 4)
    error: uploadError || paperManager.error || collectionManager.error,

    // --- Setters ---
    setActiveCollectionId: collectionManager.setActiveCollectionId,
    setSearchQuery: paperManager.setSearchQuery,
    setOpenPaperId,

    // --- Paper Actions ---
    uploadPaper: paperManager.uploadPaper,
    uploadToActiveCollection,
    uploadFiles,
    searchPapers, // NEW: passed straight through from the service (it keeps no state)
    addPaperFromSearch, // NEW
    updatePaperHighlights: paperManager.updatePaperHighlights,
    deletePaper: paperManager.deletePaper,
    movePaper: paperManager.movePaper,
    fetchMissingAbstracts, // NEW (step 4)
    exportCitations,

    // --- Collection Actions ---
    createCollection: collectionManager.createCollection,
    updateCollection: collectionManager.updateCollection,
    deleteCollection: collectionManager.deleteCollection,
  };
}
