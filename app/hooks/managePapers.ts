// src/hooks/useManagePapers.ts

import { useState, useEffect, useCallback, useMemo } from 'react';

// --- TYPE IMPORTS ---
// Paper: Matches your precise Paper interface (includes collectionId, filePath, highlights, etc.)
// Highlight: The interface for individual highlights saved on a PDF
import { Paper, Highlight } from '../types/paper';

// --- DATABASE SERVICES ---
// CHANGED: two new imports for handling the PDF file in Supabase Storage.
import {
  getAllPapers,
  savePaper,
  savePaperAbstracts, // NEW (step 4)
  deletePaperFromDB,
  uploadPaperFile,
  deletePaperFile,
} from '../services/paperRepository';

// --- METADATA EXTRACTION SERVICE ---
// CHANGED: also imports the ExtractedMetadata type, for uploadPaper's new third argument.
import {
  extractPdfMetadata,
  ExtractedMetadata,
} from '../services/extractMetadataFromPDF';

/**
 * CUSTOM HOOK: useManagePapers
 *
 * Central manager for uploading papers to collections, running PDF metadata extraction,
 * managing PDF highlight annotations, and deleting papers from Supabase.
 */
export function useManagePapers() {
  // ==========================================================================
  // 1. REACTIVE STATE
  // ==========================================================================
  const [papers, setPapers] = useState<Paper[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // ==========================================================================
  // 2. INITIAL LIBRARY HYDRATION
  // Loads all stored papers from Supabase when the app first starts up.
  // ==========================================================================
  useEffect(() => {
    async function loadLibrary(): Promise<void> {
      try {
        setIsLoading(true);
        setError(null);

        const storedPapers = await getAllPapers();
        setPapers(storedPapers);
      } catch (err) {
        console.error('Failed to load papers from Supabase:', err);
        setError('Unable to retrieve your paper library.');
      } finally {
        setIsLoading(false);
      }
    }

    loadLibrary();
  }, []);

  // ==========================================================================
  // 3. MEMOIZED SEARCH FILTER
  // Filters papers in memory by title, authors, DOI, or filename.
  // ==========================================================================
  const filteredPapers = useMemo<Paper[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return papers;

    return papers.filter((paper) => {
      const titleMatch = paper.title?.toLowerCase().includes(query) ?? false;
      const authorMatch =
        paper.authors?.some((author: string) =>
          author.toLowerCase().includes(query)
        ) ?? false;
      const doiMatch = paper.doi?.toLowerCase().includes(query) ?? false;
      const fileNameMatch = paper.fileName.toLowerCase().includes(query);

      return titleMatch || authorMatch || doiMatch || fileNameMatch;
    });
  }, [papers, searchQuery]);

  // ==========================================================================
  // 4. ACTION HANDLERS
  // ==========================================================================

  /**
   * ACTION 1: UPLOAD PAPER & EXTRACT METADATA
   * Reads metadata from the PDF, uploads the PDF to Supabase Storage,
   * then saves the paper's details as a row in the papers table.
   *
   * @param file - Native browser File object selected by user
   * @param collectionId - ID of the collection folder this paper belongs to (null = none)
   * @param knownMetadata - NEW, optional: metadata we already have (from the
   *        title/DOI search). When given, the slow read-the-PDF step is skipped.
   * @returns Promise<Paper> - The newly created and saved paper record
   */
  const uploadPaper = useCallback(
    async (
      file: File,
      collectionId: string | null,
      knownMetadata?: ExtractedMetadata // NEW: "?" = callers may leave it out
    ): Promise<Paper> => {
      // Guard clause: ensure valid PDF file type.
      // CHANGED: also accept a ".pdf" name. Files dragged in from some folders
      // arrive with an empty type ("") even when they are PDFs.
      const looksLikePdf =
        file.type === 'application/pdf' ||
        file.name.toLowerCase().endsWith('.pdf');
      if (!looksLikePdf) {
        const msg = 'Selected file must be a valid PDF document.';
        setError(msg);
        throw new Error(msg);
      }

      setIsUploading(true);
      setError(null);

      try {
        // CHANGED: make the id first, because the PDF's storage path uses it.
        const paperId = `paper_${crypto.randomUUID()}`;

        // Step A: Get the metadata.
        // CHANGED: "??" means "use the left side unless it's missing". So a
        // searched paper uses what Crossref already told us, and a normal upload
        // still reads it from the PDF exactly as before.
        const extracted = knownMetadata ?? (await extractPdfMetadata(file));

        // Step B: Upload the PDF itself to Supabase Storage.
        // We get back the path it was saved at, e.g. "<user id>/paper_1234.pdf".
        const filePath = await uploadPaperFile(paperId, file);

        // Step C: Construct new Paper matching your exact interface
        const newPaper: Paper = {
          id: paperId,
          collectionId, // Directly assigns paper to collection
          fileName: file.name, // Display title e.g. "CRISPR_cas9_study.pdf"
          filePath, // where the PDF lives, instead of the File itself
          highlights: [], // Initializes with empty highlights array

          // Extracted optional metadata
          title: extracted.title || file.name.replace(/\.pdf$/i, ''),
          abstract: extracted.abstract || undefined,
          authors: extracted.authors || undefined,
          doi: extracted.doi || undefined,
          year: extracted.year ? String(extracted.year) : undefined,
          publishedDate: extracted.publishedDate, // NEW
          journal: extracted.journal || undefined,
          citationCount: extracted.citationCount || 0,
          references: extracted.references,
          vol: extracted.vol || undefined,
          no: extracted.no || undefined,
          page: extracted.page || undefined,
          // (A missing abstract stays undefined = "never looked up". The graph
          // view fetches it from Europe PMC the first time it shows this paper.)

          addedAt: Date.now(), // Sorting timestamp
        };

        // Step D: Save the paper's details as a row.
        try {
          await savePaper(newPaper);
        } catch (saveErr) {
          // If the row fails, the uploaded PDF would be left behind with no
          // paper pointing to it, so remove it. ".catch(() => {})" ignores
          // a failure here, because we're already handling the main error.
          await deletePaperFile(filePath).catch(() => {});
          throw saveErr; // pass the original error on to the outer catch
        }

        // Step E: Update React state immutably (prepends new paper to top)
        setPapers((prev) => [newPaper, ...prev]);

        return newPaper;
      } catch (err) {
        console.error('Failed to upload paper:', err);
        setError('Failed to extract metadata or store PDF file.');
        throw err;
      } finally {
        setIsUploading(false);
      }
    },
    []
  );

  /**
   * ACTION 2: UPDATE HIGHLIGHTS
   * Replaces the highlight array for a given paper and saves changes to Supabase.
   * Highlight presence (hasHighlights) and count are derived automatically
   * from paper.highlights.length!
   *
   * @param paperId - Unique ID of paper being edited
   * @param newHighlights - Array of updated Highlight objects
   */
  const updatePaperHighlights = useCallback(
    async (paperId: string, newHighlights: Highlight[]): Promise<void> => {
      const targetPaper = papers.find((p) => p.id === paperId);
      if (!targetPaper) return;

      const updatedPaper: Paper = {
        ...targetPaper,
        highlights: newHighlights, // Updates the highlights array
      };

      try {
        // Step A: Save updated object to Supabase
        await savePaper(updatedPaper);

        // Step B: Update state using .map() immutably
        setPapers((prev) =>
          prev.map((p) => (p.id === paperId ? updatedPaper : p))
        );
      } catch (err) {
        console.error('Failed to update highlights:', err);
        setError('Could not save highlights to storage.');
        throw err;
      }
    },
    [papers]
  );

  /**
   * NEW (step 4) ACTION: SAVE ABSTRACTS (replaces step 3's saveTopics)
   * Stores abstracts for several papers at once: first in Supabase, then on
   * screen.
   *
   * Unlike updatePaperHighlights, this doesn't need `papers` from the
   * closure: the state update uses the functional form (prev => ...), which
   * always gets the LATEST list. So [] below, and a highlight saved while
   * abstracts were loading is never overwritten by an older copy of the paper.
   *
   * @param abstractsByPaperId - paper id -> abstract ('' = looked up, none found)
   */
  const saveAbstracts = useCallback(
    async (abstractsByPaperId: Map<string, string>): Promise<void> => {
      if (abstractsByPaperId.size === 0) return;

      await savePaperAbstracts(abstractsByPaperId); // throws on failure; the caller reports it

      setPapers((prev) =>
        prev.map((p) => {
          const abstract = abstractsByPaperId.get(p.id);
          // Only papers in the Map change; `...p` copies everything else.
          // `!== undefined`, not just `abstract ?`, because '' is a real
          // answer here ("none found") but is falsy.
          return abstract !== undefined ? { ...p, abstract } : p;
        })
      );
    },
    []
  );

  // Function for moving a paper to a different collection
  const movePaper = useCallback(
    async (paperId: string, collectionId: string | null): Promise<void> => {
      const targetPaper = papers.find((p) => p.id === paperId); // assigns paper to be moved
      if (!targetPaper) return; // type narrowing - if no paper is matched, stop here.

      const movedPaper: Paper = { ...targetPaper, collectionId }; // copies the paper with its new collection

      try {
        await savePaper(movedPaper); // saves the change to Supabase
        setPapers((prev) =>
          prev.map((p) => (p.id === paperId ? movedPaper : p))
        ); // updates screen
      } catch (err) {
        console.error('Failed to move paper:', err);
        setError('Could not move the paper.');
      }
    },
    [papers]
  );

  /**
   * ACTION 3: DELETE PAPER
   * Permanently deletes the paper's row and PDF from Supabase, then from React state.
   * Because collectionId lives directly inside the Paper object, removing it here
   * automatically drops it from its collection view!
   *
   * @param paperId - ID of paper to delete
   */
  const deletePaper = useCallback(async (paperId: string): Promise<void> => {
    try {
      setError(null);

      // Step A: Delete paper (row + PDF) from Supabase
      await deletePaperFromDB(paperId);

      // Step B: Remove paper from state using .filter()
      setPapers((prev) => prev.filter((p) => p.id !== paperId));
    } catch (err) {
      console.error('Failed to delete paper:', err);
      setError('Failed to delete paper from storage.');
      throw err;
    }
  }, []);

  // ==========================================================================
  // 5. EXPOSED PUBLIC API
  // ==========================================================================
  return {
    // State Values
    papers: filteredPapers, // Filtered paper list for active UI display
    allPapers: papers, // Complete raw library list
    searchQuery,
    isLoading,
    isUploading,
    error,

    // Setters
    setSearchQuery,

    // Operations
    uploadPaper,
    movePaper,
    updatePaperHighlights,
    saveAbstracts, // NEW (step 4)
    deletePaper,
  };
}
