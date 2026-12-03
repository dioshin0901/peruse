// app/services/reading/buildReadingDocument.ts
// The ONE function the rest of the app calls to make a reading document.
// It decides WHICH route to use; each route lives in its own file.
//
// Step 3: the online routes come first.
//   1. Europe PMC (open-access papers in PubMed Central)  → europePmc.ts
//   2. bioRxiv / medRxiv (preprints)                      → biorxiv.ts
//   3. the PDF itself (always works if it has text)       → pdfToReading.ts
// The first one that works wins.
// CHANGED in Step 4: then the figures get their pictures → cropFigures.ts.
// The hook only ever calls this function, so useReadingDocument didn't change.

import { Paper } from '../../types/paper';
import { ReadingDocument } from '../../types/readingDocument';
import { normalizeDoi } from '../doi';
import { findEuropePmcFullText } from './europePmc'; // CHANGED: europePmcImageUrl doesn't exist
import { findBiorxivFullText } from './biorxiv';
import { jatsToReading } from './jatsToReading';
import { pdfToReading } from './pdfToReading';
import { addFigureImages } from './cropFigures';

// Step 3's route-trying, moved into its own function (unchanged apart from
// passing Europe PMC's figure image addresses to jatsToReading).
async function findText(
  paper: Paper,
  pdfUrl: string,
  onProgress?: (message: string) => void
): Promise<ReadingDocument> {
  // Your extractor may save DOIs as links ("https://doi.org/10.1371/…");
  // both APIs need the bare form ("10.1371/…").
  const doi = normalizeDoi(paper.doi);

  // NEW (bug fix): did an online route go WRONG (timeout, network trouble), as
  // opposed to answering "we don't have this paper"? If so, the PDF result below
  // is only a stand-in, and the next open should try online again.
  let onlineRouteErrored = false;

  // A paper with no DOI can only use the PDF.
  if (doi) {
    // ---------- Route 1: Europe PMC ----------
    // try/catch around EACH route: if one fails (network trouble, CORS…),
    // we log why and carry on to the next, instead of giving up completely.
    try {
      onProgress?.('Looking for full text on Europe PMC…');
      const found = await findEuropePmcFullText(doi);
      if (found) {
        // NEW: (href) => … is a small function turning a figure's file name
        // into its Europe PMC web address, for this paper's PMCID.
        const doc = jatsToReading(found.xml, 'europepmc', found.pmcid);
        if (doc) return doc;
      }
    } catch (err) {
      console.warn('Europe PMC route failed, trying the next one:', err);
      onlineRouteErrored = true; // NEW
    }

    // ---------- Route 2: bioRxiv / medRxiv ----------
    // (No image addresses: bioRxiv's are undocumented, so its figures are
    // cropped from your PDF instead.)
    try {
      if (doi.startsWith('10.1101/'))
        onProgress?.('Looking for full text on bioRxiv…');
      const found = await findBiorxivFullText(doi, paper.fileName);
      if (found) {
        const doc = jatsToReading(found.xml, 'biorxiv', found.version);
        if (doc) return doc;
      }
    } catch (err) {
      console.warn('bioRxiv route failed, falling back to the PDF:', err);
      onlineRouteErrored = true; // NEW
    }
  }

  // ---------- Route 3: the PDF ----------
  // CHANGED (bug fix): mark the result if it's only a stand-in (see above).
  const doc = await pdfToReading(pdfUrl, onProgress);
  if (onlineRouteErrored) doc.retryOnline = true;
  return doc;
}

export async function buildReadingDocument(
  paper: Paper,
  pdfUrl: string,
  onProgress?: (message: string) => void
): Promise<ReadingDocument> {
  const doc = await findText(paper, pdfUrl, onProgress);

  // NEW (Step 4): crop the figures out of the PDF and save them. A failed
  // conversion has no figures, so only a 'ready' document gets this.
  if (doc.status === 'ready') {
    await addFigureImages(doc, paper, pdfUrl, onProgress);
  }
  return doc;
}
