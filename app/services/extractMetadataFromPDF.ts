// src/services/metadata/metadataPipeline.ts

import { pdfjs } from 'react-pdf';
import { normalizeDoi } from './doi';

// Step 1: Configure the PDF.js worker.
// PDF parsing is heavy work. Browsers run heavy tasks in a background "worker" thread
// so your main UI doesn't freeze. We point it to the unpkg CDN version matching your react-pdf.
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

// Define the exact shape of metadata returned by this service using TypeScript interfaces.
export interface ExtractedMetadata {
  title?: string;
  authors?: string[];
  doi?: string;
  year?: number;
  publishedDate?: string; // NEW: "2024-03-12", "2024-03" or "2024"
  abstract?: string;
  journal?: string;
  citationCount?: number;
  references?: string[]; // DOIs of papers this paper cites
  vol?: string;
  no?: string;
  page?: string;
}

// Regular Expression to find Digital Object Identifiers (DOIs) like 10.1038/s41586-020-2649-2
// CHANGED: added the "g" (global) flag so matchAll can find EVERY DOI on the page,
// not just the first one. (Page 1 can also hold dataset DOIs, cited-paper DOIs, etc.)
const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/gi;

// NEW: text that comes right before a paper's OWN DOI, e.g. "doi:" or "https://doi.org/".
// The `$` means "at the very end of the text we test", i.e. directly before the DOI.
const DOI_LABEL_REGEX = /(doi\s*:?\s*|doi\.org\/)$/i;

// NEW: never look up more than this many DOIs per PDF (each one is a network request).
const MAX_DOI_CANDIDATES = 5;

// Helper Function: Crossref date-parts → text.  [2024, 3, 12] → "2024-03-12"
// Crossref may give only [2024, 3] or [2024], so the text is only as long as what's known.
function datePartsToString(parts?: (number | string)[]): string | undefined {
  if (!parts?.[0]) return undefined; // no year = no date at all
  const [year, month, day] = parts.map(Number); // occasionally sent as strings
  const pad = (n: number) => String(n).padStart(2, '0'); // 3 → "03"
  if (!month) return String(year);
  if (!day) return `${year}-${pad(month)}`;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Helper function: Turn a Crossref record into your metadata shape.
 * CHANGED: now "export"ed, so the new title/DOI search (services/paperSearch.ts)
 * turns its Crossref results into exactly the same shape as PDF uploads do.
 */
export function crossrefItemToMetadata(item: any): ExtractedMetadata {
  const title = item.title?.[0] || undefined;

  const authors = item.author
    ? item.author.map((a: { given?: string; family?: string }) =>
        [a.given, a.family].filter(Boolean).join(' ')
      )
    : undefined;

  const dateParts =
    item['published-print']?.['date-parts']?.[0] ||
    item['published-online']?.['date-parts']?.[0] ||
    item['issued']?.['date-parts']?.[0];
  const year = dateParts?.[0] ? Number(dateParts[0]) : undefined;

  const publishedDate = datePartsToString(dateParts); // NEW

  const journal = item['container-title']?.[0] || item.journal || undefined;
  const citationCount =
    typeof item['is-referenced-by-count'] === 'number'
      ? item['is-referenced-by-count']
      : undefined;

  // Crossref puts the bibliography in item.reference. Each entry may have a DOI.
  // .map turns every entry into a cleaned DOI (or undefined if it has none),
  // .filter keeps only real DOIs. The `doi is string` part tells TypeScript the
  // result is now string[] with no undefined left in it.
  const references = (item.reference ?? [])
    .map((ref: { DOI?: string }) => normalizeDoi(ref.DOI))
    .filter((doi: string | undefined): doi is string => Boolean(doi));

  return {
    title,
    authors,
    doi: item.DOI ? `https://doi.org/${item.DOI}` : undefined,
    year,
    publishedDate,
    journal,
    citationCount,
    references,
    vol: item.volume || undefined,
    no: item.issue || undefined,
    page: item.page || undefined,
  };
}

// NEW: Find every DOI on the page, best guesses first.
// A DOI labelled "doi:" / "doi.org/" is very likely the paper's own, so those go first;
// unlabelled ones (datasets, cited papers...) go after them as backups.
function findDoiCandidates(pageText: string): string[] {
  const labelled: string[] = [];
  const unlabelled: string[] = [];

  // matchAll gives every match. Array.from turns the result into a normal array,
  // which our tsconfig ("target": "es5") lets us loop over with for...of.
  for (const match of Array.from(pageText.matchAll(DOI_REGEX))) {
    const doi = match[1].replace(/[.)]+$/, '').toLowerCase(); // drop trailing "." or ")"
    const start = match.index ?? 0; // where in pageText this DOI begins
    const textBefore = pageText.slice(Math.max(0, start - 10), start); // 10 characters before it

    if (DOI_LABEL_REGEX.test(textBefore)) labelled.push(doi);
    else unlabelled.push(doi);
  }

  // new Set(...) removes duplicates (the same DOI can appear twice) but keeps the order.
  return Array.from(new Set([...labelled, ...unlabelled])).slice(
    0,
    MAX_DOI_CANDIDATES
  );
}

// Search crossRef by DOI

async function searchCrossrefByDOI(
  doi: string
): Promise<ExtractedMetadata | null> {
  try {
    const response = await fetch(
      `https://api.crossref.org/works/${encodeURIComponent(doi)}`
    );
    if (!response.ok) return null;
    const data = await response.json();
    return crossrefItemToMetadata(data.message);
  } catch (error) {
    console.error('Crossref API fetch error:', error);
    return null;
  }
}

// Guesses Title From Page
// CHANGED: only takes the FIRST run of biggest-font text, not all of it.
// Before, any other text in the same big font (e.g. the "Europe PMC Funders Group"
// banner on author manuscripts) got glued onto the end of the title.

async function guessTitleFromPage(page: any): Promise<string | null> {
  const textContent = await page.getTextContent();

  const items = textContent.items.filter(
    (item: any) => typeof item.str === 'string' && item.str.trim() !== ''
  );
  if (items.length === 0) return null;

  const maxHeight = Math.max(...items.map((item: any) => item.height));
  const isTitleSized = (item: any) => item.height >= maxHeight * 0.95;

  // findIndex: position of the first biggest-font piece of text.
  const start = items.findIndex(isTitleSized);

  // Walk forward from there, collecting pieces until the font gets smaller.
  // A title broken over two lines stays together because its lines come one after another.
  const titleItems: any[] = [];
  for (let i = start; i < items.length && isTitleSized(items[i]); i++) {
    titleItems.push(items[i]);
  }

  const title = titleItems
    .map((item: any) => item.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return title.length >= 10 ? title : null;
}

// Filters paper by similarity

const MIN_TITLE_SIMILARITY = 0.8;

function titleToWords(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function titleSimilarity(a: string, b: string): number {
  const wordsA = Array.from(new Set(titleToWords(a)));
  const wordsB = Array.from(new Set(titleToWords(b)));
  if (wordsA.length === 0 || wordsB.length === 0) return 0;

  const shared = wordsA.filter((word) => wordsB.includes(word)).length;
  return shared / (wordsA.length + wordsB.length - shared);
}

// NEW: Is a Crossref title really this PDF's title?
// The real paper's title is printed on its own first page; a dataset's or cited paper's isn't.
// Two ways to pass:
//   1. it closely matches the big-font title we guessed from the page, or
//   2. the whole title appears on page 1 as one phrase, words in the same order.
// (Just checking that the words appear *somewhere* isn't enough: "ProteomeXchange dataset"
//  passed that, because both words are scattered through this paper's first page.)
function titleMatchesPage(
  title: string | undefined,
  pageText: string,
  titleGuess: string | null
): boolean {
  if (!title) return false;

  // Check 1: compare with the guessed title (same similarity score as the title search)
  if (titleGuess && titleSimilarity(title, titleGuess) >= MIN_TITLE_SIMILARITY)
    return true;

  // Check 2: look for the title as a phrase. Both texts become lowercase words joined by
  // single spaces, so punctuation, dashes and line breaks don't matter.
  const titleWords = titleToWords(title);
  if (titleWords.length < 3) return false; // a 1–2 word "title" could match by accident
  const pagePhrase = ` ${titleToWords(pageText).join(' ')} `; // spaces at the ends so
  return pagePhrase.includes(` ${titleWords.join(' ')} `); // we only match whole words
}

// Searches Crossref by title

async function searchCrossrefByTitle(
  title: string
): Promise<ExtractedMetadata | null> {
  try {
    const response = await fetch(
      `https://api.crossref.org/works?query.title=${encodeURIComponent(
        title
      )}&rows=5`
    );
    if (!response.ok) return null;

    const data = await response.json();
    const items: any[] = data.message?.items ?? [];

    let bestItem: any = null;
    let bestScore = 0;
    for (const item of items) {
      const candidateTitle = item.title?.[0];
      if (!candidateTitle) continue;

      const score = titleSimilarity(title, candidateTitle);
      if (score > bestScore) {
        bestScore = score;
        bestItem = item;
      }
    }

    if (!bestItem || bestScore < MIN_TITLE_SIMILARITY) return null;
    return crossrefItemToMetadata(bestItem);
  } catch (error) {
    console.error('Crossref title search error:', error);
    return null;
  }
}

// Extracts Metadata, first by trying DOI, then by title if this doesn't work.
export async function extractPdfMetadata(
  file: File
): Promise<ExtractedMetadata> {
  const fallback: ExtractedMetadata = {
    title: file.name.replace(/\.pdf$/i, ''),
  };

  try {
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
    const pdf = await loadingTask.promise;

    const page1 = await pdf.getPage(1);
    const textContent = await page1.getTextContent();
    const pageText = textContent.items.map((item: any) => item.str).join(' ');

    // CHANGED: guess the title up front — Attempt 1 now uses it to check DOI matches.
    const titleGuess = await guessTitleFromPage(page1);

    // Attempt 1: DOIs on page 1 (CHANGED: tries each candidate, not just the first)
    // A record only counts if its title matches this PDF's title, so a dataset DOI
    // (like 10.6019/PXD009118) can no longer stand in for the paper itself.
    let unconfirmedDoiHit: ExtractedMetadata | null = null;
    for (const doi of findDoiCandidates(pageText)) {
      const byDoi = await searchCrossrefByDOI(doi);
      if (!byDoi) continue; // Crossref doesn't know this DOI → try the next one

      if (titleMatchesPage(byDoi.title, pageText, titleGuess)) return byDoi; // confirmed

      // Keep the first real-looking article (it has authors) as a last resort,
      // in case the page text is too garbled for the title check.
      if (!unconfirmedDoiHit && byDoi.authors?.length)
        unconfirmedDoiHit = byDoi;
    }

    // Attempt 2: title search
    if (titleGuess) {
      const byTitle = await searchCrossrefByTitle(titleGuess);
      if (byTitle) return byTitle;
    }

    // Attempt 3 (NEW): a DOI match we couldn't confirm is still better than the filename
    if (unconfirmedDoiHit) return unconfirmedDoiHit;

    // Attempt 4: filename
    return fallback;
  } catch (err) {
    console.error('Metadata extraction error:', err);
    return fallback;
  }
}
