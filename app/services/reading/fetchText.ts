// app/services/reading/fetchText.ts
// One place where the reading routes download things from other websites.
// Keeping it in one function means that if a site turns out to block requests
// from the browser (CORS, see the build guide), we can change HOW we fetch
// (e.g. through a Next.js API route) here, without touching the routes.

const DEFAULT_TIMEOUT_MS = 15_000; // give up after 15 seconds ("15_000" is just 15000, easier to read)

// NEW (bug fix): settings a caller can change. Both are optional ("?").
//   timeoutMs - how long to wait before giving up (default 15 s). Big downloads,
//               like Europe PMC's full-text XML, can need much longer.
//   retries   - how many more tries after a failure (default 0 = just one try).
export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
}

// NEW (bug fix): one try at a download, with a time limit.
async function fetchOnce(url: string, timeoutMs: number): Promise<string | null> {
  // An AbortController can cancel a fetch. We cancel it if it takes too long.
  const controller = new AbortController();
  const host = new URL(url).host; // e.g. "www.ebi.ac.uk"
  // CHANGED: abort(…) now gets a REASON. Without one, the error only said
  // "signal is aborted without reason", which doesn't tell you what was slow.
  const timer = setTimeout(
    () => controller.abort(new Error(`${host} took longer than ${timeoutMs / 1000} s`)),
    timeoutMs
  );

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${response.status} from ${host}`);
    return await response.text(); // the time limit covers the download too, not just the reply
  } finally {
    clearTimeout(timer); // always stop the timer, success or failure
  }
}

/**
 * Download a URL as text.
 * Returns null when the server says "not found" (404): the paper simply isn't there.
 * Throws for anything else that goes wrong (network down, blocked by CORS,
 * server error, too slow), so the caller can log it and move on.
 * CHANGED: an optional second argument sets the time limit and retries,
 * e.g. fetchText(url, { timeoutMs: 60_000, retries: 1 }).
 * "= {}" means: if no options are given, use an empty object (all defaults).
 */
export async function fetchText(url: string, options: FetchOptions = {}): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? 0;

  // Try once, plus `retries` more times. A 404 (null) is an ANSWER, not a
  // failure, so it's returned straight away without retrying.
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(url, timeoutMs);
    } catch (err) {
      if (attempt >= retries) throw err; // out of tries: let the caller handle it
      console.warn(`Retrying ${url} after:`, err);
    }
  }
}

/** The same, but parses the text as JSON. "unknown" = check its shape before using it. */
export async function fetchJson(url: string, options: FetchOptions = {}): Promise<unknown | null> {
  const text = await fetchText(url, options);
  return text === null ? null : JSON.parse(text);
}
