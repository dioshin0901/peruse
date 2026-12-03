// app/services/paperRepository.ts
// Storage layer for papers, using Supabase.
// A paper is stored in TWO places:
//   1. A row in the "papers" table  → title, authors, highlights, etc.
//   2. A PDF file in the "papers" Storage bucket → the actual document.
// NEW: the row also has a reading_doc column (the paper's reading-mode text).
// It is large, so it is NEVER loaded with the rest of the row; it has its own
// two functions, getReadingDoc and saveReadingDoc, at the bottom of this file.
//
// (Step 3's `topics` column is no longer used; see step 4 in the chat for
// the optional line that removes it from Supabase.)

import { Paper, Highlight } from '../types/paper';
// NEW: "import type" brings in only the type, no running code.
import type { ReadingDocument } from '../types/readingDocument';
import { supabase } from './supabaseClient';
import { deleteFigureImages } from './figureStorage'; // NEW (Step 4)

const PAPERS_TABLE = 'papers';
const PDF_BUCKET = 'papers'; // the bucket created in supabase-schema.sql

// How long a temporary PDF link stays valid, in seconds (1 hour).
const SIGNED_URL_SECONDS = 60 * 60;

// NEW: the exact columns a Paper needs, written once.
// Before, we used select('*') = "every column". Now that reading_doc exists,
// '*' would download every paper's full text just to draw the paper list.
// Naming the columns leaves reading_doc out. These names must match the
// columns in Supabase exactly (and the fields of PaperRow below).
const PAPER_COLUMNS =
  'id, collection_id, title, abstract, authors, doi, year, published_date, journal, ' +
  'citation_count, volume, issue, pages, file_name, file_path, ' +
  'highlights, cited_dois, added_at';

/**
 * One row of the "papers" table, in Postgres's snake_case naming.
 * user_id is left out because Supabase fills it in automatically.
 * reading_doc is left out on purpose too: savePaper sends this shape,
 * so leaving the column out means savePaper can never overwrite it.
 */
interface PaperRow {
  id: string;
  collection_id: string | null;
  title: string | null;
  abstract: string | null;
  authors: string[] | null;
  doi: string | null;
  year: string | null;
  published_date: string | null; // NEW
  journal: string | null;
  citation_count: number | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  file_name: string;
  file_path: string;
  highlights: Highlight[]; // jsonb arrives already turned back into objects
  cited_dois: string[] | null;
  added_at: number;
}

// ---------- Translators ----------

// Row → Paper. "?? undefined" converts database nulls to TypeScript's "missing".
function rowToPaper(row: PaperRow): Paper {
  return {
    id: row.id,
    collectionId: row.collection_id,
    title: row.title ?? undefined,
    // `??` only replaces null/undefined, so an '' abstract ("looked up, none
    // found", step 4) survives the trip as '' and isn't looked up again.
    abstract: row.abstract ?? undefined,
    authors: row.authors ?? undefined,
    doi: row.doi ?? undefined,
    year: row.year ?? undefined,
    publishedDate: row.published_date ?? undefined, // NEW
    journal: row.journal ?? undefined,
    citationCount: row.citation_count ?? undefined,
    vol: row.volume ?? undefined,
    no: row.issue ?? undefined,
    page: row.pages ?? undefined,
    fileName: row.file_name,
    filePath: row.file_path,
    highlights: row.highlights ?? [],
    // Keeps your distinction: undefined = never looked up, [] = none found.
    references: row.cited_dois ?? undefined,
    addedAt: row.added_at,
  };
}

// Paper → Row. "?? null" converts "missing" into a database null.
function paperToRow(paper: Paper): PaperRow {
  return {
    id: paper.id,
    collection_id: paper.collectionId,
    title: paper.title ?? null,
    abstract: paper.abstract ?? null,
    authors: paper.authors ?? null,
    doi: paper.doi ?? null,
    year: paper.year ?? null,
    published_date: paper.publishedDate ?? null, // NEW
    journal: paper.journal ?? null,
    citation_count: paper.citationCount ?? null,
    volume: paper.vol ?? null,
    issue: paper.no ?? null,
    pages: paper.page ?? null,
    file_name: paper.fileName,
    file_path: paper.filePath,
    highlights: paper.highlights,
    cited_dois: paper.references ?? null,
    added_at: paper.addedAt,
  };
}

// ==========================================================================
// TABLE FUNCTIONS
// ==========================================================================

/**
 * Save or update a paper's details (not the PDF, not the reading document).
 * Used for new papers, moved papers and changed highlights.
 * An upsert only writes the columns it is given, so reading_doc is untouched.
 */
export async function savePaper(paper: Paper): Promise<void> {
  const { error } = await supabase.from(PAPERS_TABLE).upsert(paperToRow(paper));
  if (error) throw error; // turn Supabase's returned error into a real throw
}

/**
 * NEW (step 4): save just the abstracts of several papers at once.
 * update() changes ONLY the abstract column (like saveReadingDoc below), so
 * this can't undo a highlight or a move saved at nearly the same moment.
 * One request per paper; Promise.all sends them all together and waits
 * until every one has finished (or throws the first error).
 * (REPLACES step 3's savePaperTopics.)
 *
 * @param abstractsByPaperId - paper id -> abstract ('' = Europe PMC has none)
 */
export async function savePaperAbstracts(
  abstractsByPaperId: Map<string, string>
): Promise<void> {
  const requests: Promise<void>[] = [];
  // Map.forEach gives (value, key): here (abstract, paperId).
  abstractsByPaperId.forEach((abstract, paperId) => {
    requests.push(
      // An "async arrow function" called straight away, (async () => {...})(),
      // so each request is a Promise we can collect in the list.
      (async () => {
        const { error } = await supabase
          .from(PAPERS_TABLE)
          .update({ abstract })
          .eq('id', paperId); // WHERE id = paperId
        if (error) throw error;
      })()
    );
  });
  await Promise.all(requests);
}

/**
 * Fetch all of the logged-in user's papers, newest first.
 * RLS makes sure only your own rows come back.
 */
export async function getAllPapers(): Promise<Paper[]> {
  const { data, error } = await supabase
    .from(PAPERS_TABLE)
    .select(PAPER_COLUMNS) // CHANGED: was '*'; now every column except reading_doc
    .order('added_at', { ascending: false });

  if (error) throw error;
  return ((data ?? []) as unknown as PaperRow[]).map(rowToPaper);
}

/**
 * Find one paper by id, or null if it doesn't exist.
 */
export async function getPaperById(id: string): Promise<Paper | null> {
  const { data, error } = await supabase
    .from(PAPERS_TABLE)
    .select(PAPER_COLUMNS) // CHANGED: same reason as getAllPapers
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return data ? rowToPaper(data as unknown as PaperRow) : null;
}

/**
 * Permanently delete a paper: its row, its PDF, and (NEW) its cropped figures.
 * The row's reading_doc disappears with the row.
 */
export async function deletePaperFromDB(id: string): Promise<void> {
  // Step A: look up where the PDF is stored, before the row disappears.
  const { data, error: findError } = await supabase
    .from(PAPERS_TABLE)
    .select('file_path')
    .eq('id', id)
    .maybeSingle();
  if (findError) throw findError;

  // Step B: delete the row.
  const { error: deleteError } = await supabase
    .from(PAPERS_TABLE)
    .delete()
    .eq('id', id);
  if (deleteError) throw deleteError;

  // Step C: delete the PDF. If this fails, only a leftover file remains,
  // so we log rather than throw.
  if (data?.file_path) {
    await deletePaperFile(data.file_path).catch((err) =>
      console.warn('Paper deleted, but its PDF could not be removed:', err)
    );
  }

  // NEW Step D: delete its cropped figure images (same reasoning: log, don't throw).
  await deleteFigureImages(id).catch((err) =>
    console.warn(
      'Paper deleted, but its figure images could not be removed:',
      err
    )
  );
}

// ==========================================================================
// READING DOCUMENT FUNCTIONS (NEW)
// ==========================================================================

/**
 * Load one paper's reading document.
 * Returns null when the paper hasn't been converted yet
 * (the column is empty) or when the paper doesn't exist.
 */
export async function getReadingDoc(
  paperId: string
): Promise<ReadingDocument | null> {
  const { data, error } = await supabase
    .from(PAPERS_TABLE)
    .select('reading_doc') // ONLY this one column: the reverse of getAllPapers
    .eq('id', paperId)
    .maybeSingle(); // one row or null

  if (error) throw error;

  // "data?.reading_doc": if data is null (no such paper), stop and give undefined.
  // "as ReadingDocument | null": Supabase doesn't know what's inside a jsonb
  // column, so we tell TypeScript the shape we saved there ourselves.
  // "?? null": turn undefined into null, so callers only ever see one "empty" value.
  return (data?.reading_doc as ReadingDocument | null) ?? null;
}

/**
 * Save (or clear) one paper's reading document.
 * Pass null to clear it, which is what "Rebuild reading view" will do later.
 * update() changes ONLY the reading_doc column, so it can't undo a
 * savePaper that happened at nearly the same moment (e.g. a new highlight).
 */
export async function saveReadingDoc(
  paperId: string,
  doc: ReadingDocument | null
): Promise<void> {
  const { error } = await supabase
    .from(PAPERS_TABLE)
    .update({ reading_doc: doc }) // the object is turned into JSON automatically
    .eq('id', paperId); // WHERE id = paperId

  if (error) throw error;
}

// ==========================================================================
// PDF FILE FUNCTIONS (unchanged)
// ==========================================================================

/**
 * Upload a PDF to Storage and return the path it was saved at.
 * The path starts with the user's id, because the Storage security rule
 * only allows files inside your own folder.
 */
export async function uploadPaperFile(
  paperId: string,
  file: File
): Promise<string> {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user.id;
  if (!userId) throw new Error('You need to be signed in to upload papers.');

  const path = `${userId}/${paperId}.pdf`;

  const { error } = await supabase.storage.from(PDF_BUCKET).upload(path, file, {
    contentType: 'application/pdf',
    upsert: false, // never silently overwrite an existing file
  });
  if (error) throw error;

  return path;
}

/**
 * Delete a PDF from Storage.
 */
export async function deletePaperFile(path: string): Promise<void> {
  const { error } = await supabase.storage.from(PDF_BUCKET).remove([path]);
  if (error) throw error;
}

/**
 * Get a temporary link (a "signed URL") for viewing a PDF.
 */
export async function getPaperFileUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from(PDF_BUCKET)
    .createSignedUrl(path, SIGNED_URL_SECONDS);

  if (error) throw error;
  return data.signedUrl;
}
