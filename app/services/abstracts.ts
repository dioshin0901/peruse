// app/services/abstracts.ts
// NEW (v0.2alpha step 4): fills in missing abstracts from Europe PMC.
// (REPLACES services/openAlex.ts from step 3: delete that file.)
//
// Why: the connections graph compares papers by their wording (title +
// abstract, see textSimilarity.ts), but Crossref, where Peruse gets its
// metadata, rarely sends abstracts. Europe PMC has the abstract of nearly
// every paper indexed in PubMed, including Cell, Nature and Blood papers
// whose full text is paywalled. It's free, needs no key, and Peruse's
// reading mode already calls it from the browser (reading/europePmc.ts).
//
// Like the other services: no React, just "data in, data out".
// The hook (manageLibrary.ts) calls this; components never do directly.

import { normalizeDoi } from './doi';
import { fetchJson } from './reading/fetchText'; // reused: timeouts + error handling

const SEARCH_URL = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

// DOIs per request. Each one goes into the web address, so this keeps the
// address comfortably short.
const BATCH_SIZE = 20;

// The parts of a Europe PMC search result we read.
interface EuropePmcRecord {
  doi?: string; // e.g. "10.1038/s41586-019-0933-9"
  abstractText?: string; // may contain HTML like <h4>Background</h4> or <i>Gata2</i>
}

interface EuropePmcSearch {
  resultList?: { result?: EuropePmcRecord[] };
}

// Europe PMC's abstract HTML -> plain text.
//   "<h4>Background</h4>Runx1 is &lt;essential&gt;" -> "Background Runx1 is <essential>"
function htmlToText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ') // every <tag> becomes a space
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&') // last, so "&amp;lt;" doesn't turn into "<"
    .replace(/\s+/g, ' ') // squash the spaces left behind
    .trim();
}

/**
 * Look up the abstracts of many papers by DOI.
 * Returns a Map: cleaned DOI -> abstract (plain text).
 * A DOI with no abstract on Europe PMC is simply missing from the Map; the
 * caller decides what that means. Throws if Europe PMC can't be reached.
 */
export async function fetchAbstractsByDoi(dois: string[]): Promise<Map<string, string>> {
  // Clean every DOI the way the rest of Peruse does, and drop repeats.
  // A DOI containing a double quote is skipped: it would break the search
  // text below, where each DOI sits inside quotes. (Almost none have one.)
  const cleaned = Array.from(
    new Set(
      dois
        .map((doi) => normalizeDoi(doi))
        .filter((doi): doi is string => Boolean(doi) && !(doi as string).includes('"'))
    )
  );

  const abstractsByDoi = new Map<string, string>();

  for (let start = 0; start < cleaned.length; start += BATCH_SIZE) {
    const batch = cleaned.slice(start, start + BATCH_SIZE);

    // One search for the whole batch: DOI:"a" OR DOI:"b" OR ...
    const query = batch.map((doi) => `DOI:"${doi}"`).join(' OR ');
    const params = new URLSearchParams({
      query,
      resultType: 'core', // "core" includes the abstract; "lite" doesn't
      format: 'json',
      // Room for a paper listed twice (e.g. once from PubMed, once from PMC).
      pageSize: String(batch.length * 2),
    });

    // fetchJson (from reading mode) gives up after 15 s, returns null for a
    // 404, and throws for anything else, which the caller reports.
    // `as EuropePmcSearch | null`: we tell TypeScript the shape described above.
    const data = (await fetchJson(`${SEARCH_URL}?${params}`)) as EuropePmcSearch | null;

    for (const record of data?.resultList?.result ?? []) {
      const doi = normalizeDoi(record.doi);
      if (!doi || !record.abstractText) continue;
      if (abstractsByDoi.has(doi)) continue; // keep the first copy of a duplicate

      const text = htmlToText(record.abstractText);
      if (text) abstractsByDoi.set(doi, text);
    }
  }

  return abstractsByDoi;
}
