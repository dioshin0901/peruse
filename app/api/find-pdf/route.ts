// app/api/find-pdf/route.ts
// A Next.js "route handler": code that runs on the SERVER, not in the browser.
// Next.js turns this file's location into a web address:
//   app/api/find-pdf/route.ts  →  GET /api/find-pdf?doi=10.xxxx/yyyy
//
// Its job: given a DOI, find a free (open-access) PDF of the paper, download it,
// and send the bytes back to the browser. The browser can't do this itself,
// because most sites block downloads by other websites' browser code (CORS);
// a server isn't subject to that rule.
//
// Where it looks, in order:
//   1. Europe PMC      - open-access papers in PubMed Central (most biology journals)
//   2. bioRxiv/medRxiv - preprints (DOIs starting 10.1101/)
//   3. Unpaywall       - free copies anywhere else, if UNPAYWALL_EMAIL is set in .env.local
//
// CHANGED (fix #5, the Slide-tags 404):
//   - Europe PMC: we now ask for the paper's own list of PDF links ("fullTextUrlList")
//     and its direct PDF address, instead of only the website's "?pdf=render" page.
//   - A dropped connection (SocketError) is retried once before giving up.
//   - Every attempt is recorded. If free copies were FOUND but none downloaded,
//     the reply is 502 "couldn't download", not 404 "doesn't exist", and it
//     lists what happened to each address so the problem can be seen.

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { normalizeDoi } from '@/app/services/doi';

// Run on Node.js (full fetch support), and never cache: every DOI is a fresh lookup.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB: bigger than any normal paper
const TIMEOUT_MS = 30_000; // CHANGED: 30 s per request (was 20 s); big PDFs can be slow
const MAX_REDIRECTS = 5;
// Some sites refuse requests that don't say who they are.
const USER_AGENT = 'Peruse/0.1 (personal paper library)';

// The three places a PDF can come from.
type PdfSource = 'europepmc' | 'biorxiv' | 'unpaywall';

// One place we might find the PDF, and where that address came from.
interface PdfCandidate {
  url: string;
  source: PdfSource;
}

// NEW: what happened when we tried one step. Sent back to the browser when
// everything fails, so you can see WHY in the browser console.
interface Attempt {
  step: string; // e.g. "europepmc search" or "europepmc download"
  url?: string;
  result: string; // e.g. "ok", "HTTP 403", "network error: other side closed"
}

// NEW: what downloadPdf reports. A "discriminated union" again: check "ok"
// first, and TypeScript then knows whether "bytes" or "reason" is there.
type DownloadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: string };

// NEW: was this step a real problem, or just a normal "no"?
// "not open access" and "not in Europe PMC" are honest answers, not failures.
const NORMAL_ANSWERS = ['not open access', 'not in Europe PMC'];
function isProblem(a: Attempt): boolean {
  if (a.result === 'ok' || a.result.startsWith('ok (')) return false;
  return !NORMAL_ANSWERS.includes(a.result);
}

// A small helper so every error reply has the same shape: { error: "...", attempts?: [...] }.
function errorReply(status: number, message: string, attempts?: Attempt[]) {
  return NextResponse.json({ error: message, attempts }, { status });
}

// ===========================================================================
// THE ROUTE
// "export async function GET" = "run this when the browser sends a GET request here".
// ===========================================================================
export async function GET(request: NextRequest) {
  // ---------- 1. Is a signed-in Peruse user asking? ----------
  // The browser sends "Authorization: Bearer <token>" (see paperSearch.ts).
  // We ask Supabase whether that token belongs to a real, signed-in user.
  const token = request.headers
    .get('authorization')
    ?.replace(/^Bearer\s+/i, '');
  if (!token) return errorReply(401, 'Not signed in.');

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return errorReply(500, 'Supabase settings are missing on the server.');
  }

  // persistSession: false = this client is used once and thrown away;
  // there's no browser storage on a server to remember a session in.
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } =
    await supabase.auth.getUser(token);
  if (userError || !userData.user) return errorReply(401, 'Not signed in.');

  // ---------- 2. Read and check the DOI ----------
  // request.nextUrl.searchParams reads the "?doi=..." part of the address.
  const doi = normalizeDoi(request.nextUrl.searchParams.get('doi'));
  if (!doi || !/^10\.\d{4,9}\/\S+$/.test(doi)) {
    return errorReply(400, 'That is not a valid DOI.');
  }

  // NEW: every step writes what happened into this list.
  const attempts: Attempt[] = [];

  // ---------- 3. Collect places the PDF might be ----------
  const candidates = await findPdfCandidates(doi, attempts);

  // ---------- 4. Try each place in turn ----------
  for (const candidate of candidates) {
    const result = await downloadPdf(candidate.url);
    attempts.push({
      step: `${candidate.source} download`,
      url: candidate.url,
      result: result.ok ? 'ok' : result.reason,
    });

    if (result.ok) {
      // Success: send the PDF back. X-Pdf-Source is only for debugging
      // (you can see it in the browser's Network tab).
      // "as unknown as BodyInit": tells TypeScript these bytes are a valid response body.
      return new NextResponse(result.bytes as unknown as BodyInit, {
        headers: {
          'Content-Type': 'application/pdf',
          'X-Pdf-Source': candidate.source,
        },
      });
    }
  }

  // ---------- 5. Nothing worked: say WHICH kind of nothing ----------
  // Print the whole story in the server terminal (StackBlitz's terminal panel).
  console.warn(`find-pdf: no PDF for ${doi}`, attempts);

  // CHANGED: was always 404. Now:
  //   - a lookup or download FAILED somewhere → 502 "couldn't get it", with the reasons
  //   - everything answered normally and simply had no free copy → 404 "none exists"
  const somethingFailed = attempts.some(isProblem);

  if (candidates.length > 0 || somethingFailed) {
    // The first failure is usually the most useful one to show on screen.
    const firstProblem = attempts.find(isProblem);
    const summary = firstProblem
      ? `${firstProblem.step}: ${firstProblem.result}`
      : 'unknown error';
    return errorReply(
      502,
      `Couldn't download the free PDF (${summary}).`,
      attempts
    );
  }

  // 404 is the "normal" no-result answer; paperSearch.ts turns it into null.
  return errorReply(404, 'No open-access PDF found for this paper.', attempts);
}

// ===========================================================================
// FINDING CANDIDATE PDF ADDRESSES
// "Promise.all" asks all three sources at the same time, not one by one.
// CHANGED: each source now records failures in "attempts" instead of
// silently returning [] (which is how the real error got hidden before).
// ===========================================================================
async function findPdfCandidates(
  doi: string,
  attempts: Attempt[]
): Promise<PdfCandidate[]> {
  // Runs one source; if it throws, record why and carry on with [].
  const tryStep = async (
    step: string,
    find: () => Promise<PdfCandidate[]>
  ): Promise<PdfCandidate[]> => {
    try {
      return await find();
    } catch (err) {
      attempts.push({ step, result: describeError(err) });
      return [];
    }
  };

  const [fromEuropePmc, fromBiorxiv, fromUnpaywall] = await Promise.all([
    tryStep('europepmc search', () => europePmcCandidates(doi, attempts)),
    tryStep('biorxiv search', () => biorxivCandidates(doi)),
    tryStep('unpaywall search', () => unpaywallCandidates(doi)),
  ]);

  // Put them in our preferred order, then drop any address listed twice.
  // A Set only holds each value once, so it's a quick "have I seen this?" list.
  const all = [...fromEuropePmc, ...fromBiorxiv, ...fromUnpaywall];
  const seen = new Set<string>();
  return all.filter((c) => {
    if (seen.has(c.url)) return false; // a repeat: drop it
    seen.add(c.url);
    return true; // first time: keep it
  });
}

// --- 1. Europe PMC ---
// CHANGED: resultType=core (was "lite"). The "core" result includes
// fullTextUrlList: Europe PMC's own list of where the full text lives, e.g.
//   { documentStyle: "pdf", availabilityCode: "OA", url: "https://europepmc.org/articles/PMC…?pdf=render" }
// availabilityCode: "OA" = open access, "F" = free to read. Others need a subscription.
interface EuropePmcUrl {
  documentStyle?: string;
  availabilityCode?: string;
  url?: string;
}

async function europePmcCandidates(
  doi: string,
  attempts: Attempt[]
): Promise<PdfCandidate[]> {
  const query = encodeURIComponent(`DOI:"${doi}"`);
  const data = await fetchJson(
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${query}&format=json&resultType=core&pageSize=1`
  );
  const hit = data?.resultList?.result?.[0];
  if (!hit) {
    attempts.push({ step: 'europepmc search', result: 'not in Europe PMC' });
    return [];
  }

  const candidates: PdfCandidate[] = [];

  // (a) NEW: the direct address of the PDF file Europe PMC stores.
  // The website's "?pdf=render" link redirects here anyway; going straight to
  // it skips one hop (and one place for a connection to drop).
  if (hit.pmcid && hit.isOpenAccess === 'Y') {
    candidates.push({
      url: `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${hit.pmcid}&blobtype=pdf`,
      source: 'europepmc',
    });
  }

  // (b) NEW: every free PDF link in the paper's own fullTextUrlList.
  // This can include the publisher's copy (e.g. nature.com) for open-access papers.
  const urls: EuropePmcUrl[] = hit.fullTextUrlList?.fullTextUrl ?? [];
  for (const entry of urls) {
    const isPdf = entry.documentStyle === 'pdf';
    const isFree =
      entry.availabilityCode === 'OA' || entry.availabilityCode === 'F';
    if (isPdf && isFree && entry.url) {
      candidates.push({ url: entry.url, source: 'europepmc' });
    }
  }

  // (c) the website link from before, kept as a last Europe PMC fallback.
  if (hit.pmcid && hit.isOpenAccess === 'Y') {
    candidates.push({
      url: `https://europepmc.org/articles/${hit.pmcid}?pdf=render`,
      source: 'europepmc',
    });
  }

  attempts.push({
    step: 'europepmc search',
    result:
      candidates.length > 0
        ? `ok (${hit.pmcid ?? 'no PMCID'}, ${candidates.length} PDF links)`
        : 'not open access',
  });
  return candidates;
}

// --- 2. bioRxiv / medRxiv (the same API as services/reading/biorxiv.ts) ---
async function biorxivCandidates(doi: string): Promise<PdfCandidate[]> {
  if (!doi.startsWith('10.1101/')) return []; // not a preprint DOI

  for (const server of ['biorxiv', 'medrxiv']) {
    const data = await fetchJson(
      `https://api.biorxiv.org/details/${server}/${doi}/na/json`
    );
    // "{ version: string }[]" = an array of objects that each have a "version".
    const versions: { version: string }[] = data?.collection ?? [];
    if (versions.length === 0) continue; // not on this server: try the next

    // The newest version: the highest number.
    const latest = Math.max(...versions.map((v) => Number(v.version)));
    return [
      {
        url: `https://www.${server}.org/content/${doi}v${latest}.full.pdf`,
        source: 'biorxiv',
      },
    ];
  }
  return [];
}

// --- 3. Unpaywall: free copies on publisher sites and university repositories ---
// Unpaywall asks every caller to include a contact email. Put yours in .env.local as
//   UNPAYWALL_EMAIL=you@example.ac.uk
// (no NEXT_PUBLIC_ prefix: it stays on the server, never sent to the browser).
// Without it, this source is simply skipped.
async function unpaywallCandidates(doi: string): Promise<PdfCandidate[]> {
  const email = process.env.UNPAYWALL_EMAIL;
  if (!email) return [];

  const data = await fetchJson(
    `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`
  );
  if (!data?.is_oa) return []; // Unpaywall knows of no free copy

  // best_oa_location first, then every other location it lists.
  const locations = [data.best_oa_location, ...(data.oa_locations ?? [])];
  return locations
    .map((loc) => loc?.url_for_pdf)
    .filter((url): url is string => typeof url === 'string')
    .map((url) => ({ url, source: 'unpaywall' as const }));
}

// ===========================================================================
// DOWNLOADING SAFELY
// The addresses from Unpaywall and Europe PMC's list come from third parties,
// so before our server fetches anything we check it's a normal public https
// website, not something like "localhost" (which would point the server at itself).
// ===========================================================================
function isSafePublicUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return false;
    if (host.endsWith('.local') || host.endsWith('.internal')) return false;
    // Bare IP addresses ("10.0.0.1", "[::1]") aren't how journals publish PDFs.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || host.startsWith('[')) {
      return false;
    }
    return true;
  } catch {
    return false; // new URL() throws on text that isn't an address at all
  }
}

/**
 * NEW: download with ONE retry when the connection itself breaks.
 * A "SocketError: other side closed" is often a one-off (a busy server, a
 * dropped connection), so a second try frequently works. An HTTP answer like
 * 403 is NOT retried: asking again gets the same answer.
 */
async function downloadPdf(url: string): Promise<DownloadResult> {
  const first = await downloadPdfOnce(url);
  if (first.ok || !first.reason.startsWith('network error')) return first;

  console.warn(`find-pdf: retrying after ${first.reason} — ${url}`);
  const second = await downloadPdfOnce(url);
  return second.ok
    ? second
    : { ok: false, reason: `${second.reason} (after 1 retry)` };
}

/**
 * Download one address once. Every way it can fail now returns a reason
 * (CHANGED: it used to just return null, which threw away what went wrong).
 * Redirects are followed by hand, so every hop gets the isSafePublicUrl check.
 */
async function downloadPdfOnce(startUrl: string): Promise<DownloadResult> {
  let url = startUrl;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isSafePublicUrl(url)) {
        return { ok: false, reason: `blocked address (${url})` };
      }

      const response = await fetchWithTimeout(url, {
        redirect: 'manual', // don't follow automatically; we check each hop ourselves
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/pdf,*/*' },
      });

      // 301/302/303/307/308 = "it's moved, look over there".
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { ok: false, reason: 'redirect with no address' };
        // new URL(location, url) handles both full and relative addresses.
        url = new URL(location, url).toString();
        continue;
      }

      if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };

      // Refuse early if the server says the file is huge.
      const declaredSize = Number(response.headers.get('content-length') ?? 0);
      if (declaredSize > MAX_PDF_BYTES) return { ok: false, reason: 'file too large' };

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length === 0) return { ok: false, reason: 'empty file' };
      if (bytes.length > MAX_PDF_BYTES) return { ok: false, reason: 'file too large' };

      // Every real PDF starts with the characters "%PDF". Checking the bytes
      // (rather than trusting the Content-Type) catches HTML pages pretending to be PDFs.
      const start = new TextDecoder().decode(bytes.slice(0, 1024));
      if (!start.includes('%PDF')) {
        const type = response.headers.get('content-type') ?? 'unknown type';
        return { ok: false, reason: `not a PDF (got ${type.split(';')[0]})` };
      }

      return { ok: true, bytes };
    }
    return { ok: false, reason: 'too many redirects' };
  } catch (err) {
    return { ok: false, reason: describeError(err) };
  }
}

/**
 * NEW: turn a thrown error into a short, readable reason.
 * Node's fetch hides the real problem one level down: it throws
 *   TypeError: fetch failed
 * and puts the actual cause in err.cause, e.g.
 *   SocketError: other side closed   (code UND_ERR_SOCKET)
 * This digs it out, so the reason says "other side closed", not just "fetch failed".
 */
function describeError(err: unknown): string {
  if (err instanceof Error && err.name === 'AbortError') {
    return `network error: timed out after ${TIMEOUT_MS / 1000}s`;
  }
  if (err instanceof Error) {
    // "as { ... }": err.cause has no fixed type, so we describe what we expect in it.
    const cause = err.cause as { name?: string; message?: string; code?: string } | undefined;
    const detail = cause?.message ?? err.message;
    const code = cause?.code ? ` [${cause.code}]` : '';
    return `network error: ${cause?.name ?? err.name}: ${detail}${code}`;
  }
  return `network error: ${String(err)}`;
}

// ===========================================================================
// SMALL FETCH HELPERS
// ===========================================================================

// fetch, but cancelled if it takes longer than TIMEOUT_MS.
// (The same idea as services/reading/fetchText.ts.)
async function fetchWithTimeout(url: string, init: RequestInit = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

// Download JSON; null if the page isn't there. "any": these APIs' shapes are
// checked field by field above, with "?." at every step.
// CHANGED: a server error (500 etc.) now throws instead of looking like "not found",
// so tryStep records it.
async function fetchJson(url: string): Promise<any | null> {
  const response = await fetchWithTimeout(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.json();
}
