// app/services/paperSearch.ts
// NEW FILE. The two jobs behind "New Paper → Search":
//   1. searchPapers:      text the user typed (a title or a DOI) → matching papers from Crossref
//   2. findOpenAccessPdf: a DOI → the paper's free PDF as a File, or null if there isn't one
//
// Like the other services, there's no React here: just "data in, data out".
// The hook (manageLibrary.ts) calls these; the component never does directly.

import { supabase } from './supabaseClient';
import { normalizeDoi } from './doi';
import {
  crossrefItemToMetadata,
  ExtractedMetadata,
} from './extractMetadataFromPDF';

const CROSSREF = 'https://api.crossref.org';
const MAX_RESULTS = 6; // how many title matches to show

// A cleaned DOI always looks like "10.<digits>/<anything without spaces>".
// "^" and "$" mean the WHOLE string must match, not just part of it.
const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/;

/**
 * If this text is a DOI, return it cleaned; otherwise undefined.
 * Accepts every common spelling: "10.1038/xyz", "doi:10.1038/xyz",
 * "https://doi.org/10.1038/xyz", and "dx.doi.org/10.1038/xyz" (no https, which
 * normalizeDoi alone doesn't strip, so we remove that prefix first).
 */
function doiFromInput(text: string): string | undefined {
  const withoutBareHost = text.trim().replace(/^(dx\.)?doi\.org\//i, '');
  const doi = normalizeDoi(withoutBareHost);
  return doi && DOI_PATTERN.test(doi) ? doi : undefined;
}

/** Is this text a DOI? "!!" turns any value into true/false. */
export function looksLikeDoi(text: string): boolean {
  return !!doiFromInput(text);
}

/**
 * Search Crossref for papers matching what the user typed.
 *   - A DOI → that one paper (or [] if Crossref doesn't know it)
 *   - Anything else → up to MAX_RESULTS papers, best match first
 * Each result has the same shape (ExtractedMetadata) as metadata read from a PDF,
 * so the rest of the app can treat a searched paper and an uploaded one the same way.
 * Throws if Crossref can't be reached, so the menu can show an error.
 */
export async function searchPapers(query: string): Promise<ExtractedMetadata[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  // --- Case 1: a DOI. Ask for exactly that record. ---
  const doi = doiFromInput(trimmed);
  if (doi) {
    const response = await fetch(`${CROSSREF}/works/${encodeURIComponent(doi)}`);
    if (response.status === 404) return []; // Crossref has no such DOI
    if (!response.ok) throw new Error(`Crossref returned ${response.status}`);
    const data = await response.json();
    return [crossrefItemToMetadata(data.message)];
  }

  // --- Case 2: a title (or any words). ---
  // "query.bibliographic" searches titles, authors and journals together, so
  // "Doudna CRISPR 2014" also works, not only exact titles.
  const url =
    `${CROSSREF}/works?query.bibliographic=${encodeURIComponent(trimmed)}` +
    `&rows=${MAX_RESULTS}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Crossref returned ${response.status}`);

  const data = await response.json();
  // "any[]": Crossref's records are big and loosely shaped; crossrefItemToMetadata picks out what we need.
  const items: any[] = data.message?.items ?? [];

  return items
    .filter((item) => item.title?.[0]) // skip records with no title (rare, but they exist)
    .map(crossrefItemToMetadata);
}

/**
 * Ask our own server route (app/api/find-pdf/route.ts) to find and download a
 * free PDF for this DOI.
 *
 * Why not download it here, in the browser? Publisher and repository sites
 * don't let browser code from other websites download their files (CORS).
 * The server isn't a browser, so that rule doesn't apply to it.
 *
 * Returns a File, ready for the normal upload pipeline, or null when no free PDF exists.
 */
export async function findOpenAccessPdf(
  doi: string,
  fileName: string
): Promise<File | null> {
  // Prove to the route that a signed-in user is asking. Without this check,
  // anyone on the internet could use your server to download things.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('You need to be signed in to add papers.');

  const response = await fetch(
    `/api/find-pdf?doi=${encodeURIComponent(normalizeDoi(doi) ?? doi)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );

  if (response.status === 404) return null; // looked everywhere, no free PDF
  if (!response.ok) {
    // The route sends { error: "...", attempts: [...] } as JSON. ".catch(() => null)"
    // covers the case where it didn't (e.g. the server crashed and sent an HTML page).
    const body = await response.json().catch(() => null);

    // NEW: print every step the route tried, as a table, in the browser console
    // (right-click the page → Inspect → Console). One row per step: what was
    // tried, which address, and what happened.
    if (body?.attempts) {
      console.warn(`PDF lookup for ${doi} failed. What the server tried:`);
      console.table(body.attempts);
    }
    throw new Error(body?.error ?? `PDF lookup failed (${response.status})`);
  }

  // A Blob is raw file data; a File is a Blob with a name. uploadPaper wants a File.
  const blob = await response.blob();
  return new File([blob], fileName, { type: 'application/pdf' });
}

/**
 * A readable file name for a downloaded PDF, e.g. "Doudna2014_The new frontier of genome engineering.pdf".
 */
export function pdfFileNameFor(paper: ExtractedMetadata): string {
  const surname = paper.authors?.[0]?.trim().split(/\s+/).pop() ?? 'Paper';
  const shortTitle = (paper.title ?? 'untitled')
    .replace(/[\\/:*?"<>|]+/g, ' ') // characters not allowed in file names on Windows/macOS
    .split(/\s+/)
    .slice(0, 8) // first 8 words is plenty
    .join(' ');
  return `${surname}${paper.year ?? ''}_${shortTitle}.pdf`;
}
