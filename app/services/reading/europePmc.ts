// app/services/reading/europePmc.ts
// Route 1: full text from Europe PMC (which mirrors PubMed Central).
//
// Two requests:
//   1. Search by DOI → does the paper have a PMCID, and is it open access?
//   2. If so, download its full-text XML.
// Europe PMC only serves full text for the open-access subset, so a paywalled
// Cell or Nature paper usually stops at step 1. That's normal: we return null
// and the next route is tried.
import JSZip from 'jszip'; // CHANGED (bug fix): was "jsZIP", but the code below uses "JSZip"
import { fetchJson, fetchText } from './fetchText';

const API = 'https://www.ebi.ac.uk/europepmc/webservices/rest';

// The parts of a search result we use. Europe PMC writes yes/no as "Y" / "N".
interface EuropePmcResult {
  pmcid?: string; // e.g. "PMC11234567"; missing when the paper isn't in PMC
  isOpenAccess?: 'Y' | 'N';
  inEPMC?: 'Y' | 'N'; // is the full text held by Europe PMC?
}

// The shape of the search response: { resultList: { result: [ … ] } }.
interface EuropePmcSearch {
  resultList?: { result?: EuropePmcResult[] };
}

/**
 * Find a paper's full-text XML on Europe PMC.
 * @param doi - a bare DOI, e.g. "10.1371/journal.ppat.1012395"
 * @returns the XML and the PMCID, or null if Europe PMC has no open full text
 */
export async function findEuropePmcFullText(
  doi: string
): Promise<{ xml: string; pmcid: string } | null> {
  // 1. Search. encodeURIComponent makes the query safe to put in a URL
  // (the quotes and slashes in a DOI would otherwise break it).
  const query = encodeURIComponent(`DOI:"${doi}"`);
  // CHANGED (bug fix): 20 s and one retry. The search is small, but Europe PMC's
  // servers are in the UK and sometimes slow to answer from far away.
  const search = (await fetchJson(
    `${API}/search?query=${query}&format=json&resultType=lite&pageSize=1`,
    { timeoutMs: 20_000, retries: 1 }
  )) as EuropePmcSearch | null; // "as": we tell TypeScript the shape described above

  const hit = search?.resultList?.result?.[0];
  if (!hit?.pmcid || hit.isOpenAccess !== 'Y' || hit.inEPMC !== 'Y')
    return null;

  // 2. Full text.
  // CHANGED (bug fix): up to 60 s and one retry. The whole paper's XML can be
  // several hundred KB, and the 15 s default kept running out ("AbortError").
  const xml = await fetchText(`${API}/${hit.pmcid}/fullTextXML`, {
    timeoutMs: 60_000,
    retries: 1,
  });
  return xml ? { xml, pmcid: hit.pmcid } : null;
}

// Picture files we keep from the zip, and the content type for each ending.
const IMAGE_FILE = /\.(jpe?g|png|gif)$/i;
function imageType(fileName: string): string {
  if (/\.png$/i.test(fileName)) return 'image/png';
  if (/\.gif$/i.test(fileName)) return 'image/gif';
  return 'image/jpeg';
}

/**
 * NEW (bugfix #2): an open-access paper's figure pictures, from Europe PMC's
 * documented "supplementaryFiles" download (one zip for the whole paper).
 * @returns file name WITHOUT its ending → the picture, e.g.
 *          "41467_2023_38146_Fig1_HTML" → Blob
 */
export async function downloadEuropePmcImages(
  pmcid: string
): Promise<Map<string, Blob>> {
  // CHANGED (bug fix): a time limit. This zip holds ALL the supplementary files,
  // videos included, and without a limit a slow download left the reading view
  // stuck on "Downloading figures from Europe PMC…" forever. After 60 s it gives
  // up, and the figures are cropped from your PDF instead (see cropFigures.ts).
  // AbortSignal.timeout(ms) is a ready-made "cancel after ms" signal.
  const response = await fetch(
    `${API}/${pmcid}/supplementaryFiles?includeInlineImage=yes`,
    { signal: AbortSignal.timeout(60_000) }
  );
  if (!response.ok) throw new Error(`${response.status} from Europe PMC`);

  // arrayBuffer() = the raw bytes of the download; JSZip opens them as a zip.
  const zip = await JSZip.loadAsync(await response.arrayBuffer());

  const images = new Map<string, Blob>();
  // Object.values turns { "a.jpg": file, "b.pdf": file } into [file, file].
  for (const file of Object.values(zip.files)) {
    if (file.dir || !IMAGE_FILE.test(file.name)) continue; // skip folders, PDFs, spreadsheets…
    // "folder/41467_…_Fig1_HTML.jpg" → "41467_…_Fig1_HTML"
    const baseName = file.name.split('/').pop()!.replace(IMAGE_FILE, '');
    const bytes = await file.async('arraybuffer');
    images.set(baseName, new Blob([bytes], { type: imageType(file.name) }));
  }
  return images;
}
