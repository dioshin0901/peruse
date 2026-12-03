// app/services/reading/biorxiv.ts
// Route 2: full text from bioRxiv (or medRxiv) for preprints.
//
// The bioRxiv API lists every version of a preprint, each with a "jatsxml"
// link to its full-text XML. Example response (shortened):
//   { "collection": [
//       { "doi": "10.1101/339747", "version": "1", "jatsxml": "https://www.biorxiv.org/…/339747.source.xml" },
//       { "doi": "10.1101/339747", "version": "2", "jatsxml": "…" } ] }

import { fetchJson, fetchText } from './fetchText';

const API = 'https://api.biorxiv.org/details';

interface BiorxivVersion {
  version: string; // "1", "2"… (a string in the API)
  jatsxml?: string;
}

interface BiorxivDetails {
  collection?: BiorxivVersion[];
}

// Which version is the PDF you uploaded? bioRxiv names its downloads like
// "2024.01.15.575234v2.full.pdf", so we read the number after "v".
// Returns undefined when the file name doesn't say.
function versionFromFileName(fileName: string): string | undefined {
  return fileName.match(/v(\d+)(\.full)?\.pdf$/i)?.[1];
}

/**
 * Find a preprint's full-text XML on bioRxiv or medRxiv.
 * @param doi      - a bare DOI; only 10.1101/… DOIs belong to bioRxiv and medRxiv
 * @param fileName - the uploaded PDF's name, used to pick the matching version
 */
export async function findBiorxivFullText(
  doi: string,
  fileName: string
): Promise<{ xml: string; version: string } | null> {
  if (!doi.startsWith('10.1101/')) return null; // not a bioRxiv/medRxiv preprint

  // Both servers share the 10.1101 prefix, so try bioRxiv first, then medRxiv.
  for (const server of ['biorxiv', 'medrxiv']) {
    const details = (await fetchJson(`${API}/${server}/${doi}/na/json`)) as BiorxivDetails | null;
    const versions = (details?.collection ?? []).filter((v) => v.jatsxml);
    if (versions.length === 0) continue; // not on this server: try the next one

    // Prefer the version matching your PDF; otherwise the latest.
    // Number(…) turns "2" into 2, so versions sort as numbers, not text.
    const wanted = versionFromFileName(fileName);
    const latest = [...versions].sort((a, b) => Number(b.version) - Number(a.version))[0];
    const chosen = versions.find((v) => v.version === wanted) ?? latest;

    const xml = await fetchText(chosen.jatsxml!); // "!": the filter above guarantees it exists
    return xml ? { xml, version: `v${chosen.version}` } : null;
  }
  return null;
}
