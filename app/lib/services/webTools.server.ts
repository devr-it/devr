/**
 * Web search (keyless) and public-page reading, for the server route and the
 * project tools. Every request goes through `guardedFetch`, and every redirect
 * hop is checked again before it is followed, so neither the address a user
 * typed nor anything it redirects to can reach a private or internal host.
 */

import * as pageText from './webPageText';
import * as publicUrl from '~/lib/.server/net/public-url';

/** A page read by webFetch: its metadata and readable text, bounded. */
export type WebFetchResult = {
  title: string;
  description: string;
  content: string;

  /** The address asked for, and the one the redirects ended at. */
  sourceUrl: string;
  finalUrl: string;

  /** True when the page had more text than was kept. */
  truncated: boolean;
};

/** One search hit. */
export type WebSearchResult = { title: string; url: string; snippet: string };

const WEB: publicUrl.PublicUrlOptions = { protocols: ['http:', 'https:'] };

const LIMITS = {
  pageBytes: 1_000_000,
  pageText: 8_000,
  hops: 4,
  deadlineMs: 10_000,
  results: 10,
  queryChars: 500,
  resultUrlChars: 2_048,
};

const SEARCH_PAGE = 'https://html.duckduckgo.com/html/';

/** Sent with every request: a plain browser-like client asking for HTML or text. */
const BROWSER_LIKE_HEADERS = new Headers([
  ['User-Agent', 'Mozilla/5.0 (compatible; Devr/1.0)'],
  ['Accept', ['text/html', 'application/xhtml+xml', 'text/plain;q=0.9'].join(',')],
  ['Accept-Language', ['en-US', 'en;q=0.5'].join(',')],
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const ignore = () => undefined;

/** Checks an address on its own (no DNS); throws a readable Error unless it is a public http(s) URL. */
export const validatePublicHttpUrl = (address: string): URL => publicUrl.checkPublicUrl(address, WEB);

/** One request per call, never following redirects itself; the address is resolved and checked first. */
const fetchOneHop = publicUrl.guardedFetch({ ...WEB, maxRedirects: 0 });

/** Drops a body we will not read, so the connection is released. */
const discard = async (answer: Response) => {
  await answer.body?.cancel().catch(ignore);
};

type HopOptions = {
  signal: AbortSignal;
  tooManyMessage: string;

  /** Extra check on each redirect target, after it was resolved against the previous URL. */
  acceptHop?: (next: URL) => void;
};

/**
 * Follows up to LIMITS.hops redirects by hand. Each hop is a separate guarded
 * request, so its target is re-checked (including DNS) before any byte is sent.
 */
async function fetchFollowing(start: URL, options: HopOptions): Promise<{ response: Response; url: URL }> {
  let current = start;
  let hops = 0;

  while (true) {
    const answer = await fetchOneHop(current, {
      headers: BROWSER_LIKE_HEADERS,
      signal: options.signal,
      redirect: 'manual',
    });

    if (!REDIRECT_STATUSES.has(answer.status)) {
      return { response: answer, url: current };
    }

    await discard(answer);

    const target = answer.headers.get('location');

    if (!target || hops >= LIMITS.hops) {
      throw new Error(options.tooManyMessage);
    }

    const resolved = new URL(target, current);
    validatePublicHttpUrl(resolved.href);
    options.acceptHop?.(resolved);

    current = resolved;
    hops += 1;
  }
}

/**
 * Reads at most `maxBytes` of a body. `truncated` is true when the body had
 * more, which is found by peeking one more read rather than buffering it.
 */
async function readCapped(answer: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const body = answer.body;

  if (!body) {
    return { truncated: false, text: '' };
  }

  const chunks = body.getReader();
  const utf8 = new TextDecoder();

  let collected = '';
  let taken = 0;
  let cut = false;

  try {
    while (taken < maxBytes && !cut) {
      const step = await chunks.read();

      if (step.done) {
        return { text: collected + utf8.decode(), truncated: false };
      }

      const room = maxBytes - taken;
      cut = step.value.byteLength > room;

      const slice = cut ? step.value.subarray(0, room) : step.value;
      taken += slice.byteLength;
      collected += utf8.decode(slice, { stream: true });
    }

    if (!cut) {
      // Exactly at the cap: flush the decoder, then peek whether anything follows.
      collected += utf8.decode();
      cut = !(await chunks.read()).done;
    }

    if (cut) {
      await chunks.cancel().catch(ignore);
    }
  } finally {
    chunks.releaseLock();
  }

  return { text: collected, truncated: cut };
}

/** Runs `work` with an abort signal that fires after the deadline; a timeout surfaces as `timeoutMessage`. */
async function withDeadline<T>(timeoutMessage: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  const alarm = setTimeout(() => deadline.abort(new Error(timeoutMessage)), LIMITS.deadlineMs);

  try {
    return await work(deadline.signal);
  } catch (failure) {
    throw deadline.signal.aborted ? new Error(timeoutMessage) : failure;
  } finally {
    clearTimeout(alarm);
  }
}

/** Discards the body and fails with `message`. */
async function refuse(answer: Response, message: string): Promise<never> {
  await discard(answer);
  throw new Error(message);
}

/** The status checks both operations make, with their own wording. */
async function requireOk(answer: Response, rateLimited: string, failedPrefix: string) {
  if (answer.status === 429) {
    await refuse(answer, rateLimited);
  }

  if (!answer.ok) {
    await refuse(answer, `${failedPrefix}: ${answer.status} ${answer.statusText}`);
  }
}

const contentTypeOf = (answer: Response) => (answer.headers.get('content-type') ?? '').toLowerCase();

/** Fetches a public page and returns its title, description and readable text (bounded). */
export async function webFetch(address: string): Promise<WebFetchResult> {
  const requested = validatePublicHttpUrl(address);

  return withDeadline('Request timed out after 10 seconds', async (signal) => {
    const landed = await fetchFollowing(requested, {
      signal,
      tooManyMessage: 'The page kept redirecting, or redirected somewhere that is not an address',
    });

    const answer = landed.response;

    await requireOk(
      answer,
      'The website is refusing requests for now. Wait before trying it again.',
      'Failed to fetch URL',
    );

    const kind = contentTypeOf(answer);

    if (!['text/html', 'text/plain'].some((accepted) => kind.includes(accepted))) {
      return refuse(answer, 'URL must point to an HTML or text page');
    }

    const announced = Number(answer.headers.get('content-length'));

    if (Number.isFinite(announced) && announced > LIMITS.pageBytes) {
      return refuse(answer, 'Page is larger than the 1 MB fetch limit');
    }

    const raw = await readCapped(answer, LIMITS.pageBytes);
    const readable = pageText.clipText(pageText.pageReadableText(raw.text), LIMITS.pageText);

    // A byte-capped body that still fit the text limit gets an ellipsis, so the cut is visible.
    const content = raw.truncated && !readable.clipped ? `${readable.text}...` : readable.text;

    return {
      title: pageText.pageTitle(raw.text).slice(0, 500),
      description: pageText.pageDescription(raw.text).slice(0, 1_000),
      content,
      sourceUrl: requested.href,
      finalUrl: landed.url.href,
      truncated: raw.truncated || readable.clipped,
    };
  });
}

const isSearchEngineHost = (url: URL) =>
  url.protocol === 'https:' && (url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com'));

/** A hit's destination, or undefined when it is not a usable public link. */
function hitDestination(href: string): string | undefined {
  let target: URL;

  try {
    target = validatePublicHttpUrl(pageText.unwrapSearchHref(href, SEARCH_PAGE));
  } catch {
    return undefined;
  }

  const usable = target.hostname !== 'html.duckduckgo.com' && target.href.length <= LIMITS.resultUrlChars;

  return usable ? target.href : undefined;
}

/** Searches the web without an API key and returns up to `limit` (1-10) results. */
export async function webSearch(searchText: string, limit = 8): Promise<Array<WebSearchResult>> {
  const terms = searchText.trim();

  if (!terms || terms.length > LIMITS.queryChars) {
    throw new Error('Search query must be between 1 and 500 characters');
  }

  const wanted = Math.max(1, Math.min(LIMITS.results, Math.floor(limit)));
  const searchUrl = new URL(SEARCH_PAGE);
  searchUrl.searchParams.set('q', terms);

  const stayOnSearchEngine = (next: URL) => {
    if (!isSearchEngineHost(next)) {
      throw new Error('The search left DuckDuckGo, so it was stopped');
    }
  };

  return withDeadline('Web search timed out after 10 seconds', async (signal) => {
    const { response: answer } = await fetchFollowing(searchUrl, {
      signal,
      tooManyMessage: 'DuckDuckGo kept redirecting the search',
      acceptHop: stayOnSearchEngine,
    });

    await requireOk(answer, 'DuckDuckGo rate limited web search. Try again later.', 'Web search failed');

    if (!contentTypeOf(answer).includes('text/html')) {
      return refuse(answer, 'Web search returned an unexpected response');
    }

    const html = (await readCapped(answer, LIMITS.pageBytes)).text;

    if (pageText.looksLikeSearchChallenge(html)) {
      throw new Error('DuckDuckGo presented a search challenge. Try again later.');
    }

    const hits: WebSearchResult[] = [];

    for (const hit of pageText.searchHits(html)) {
      if (hits.length >= wanted) {
        break;
      }

      const url = hitDestination(hit.href);

      if (url) {
        hits.push({ title: hit.title.slice(0, 300), url, snippet: hit.snippet.slice(0, 1_000) });
      }
    }

    if (!hits.length && !pageText.looksLikeNoResults(html)) {
      throw new Error('DuckDuckGo answered without any results Devr could read; it may be asking for a human check');
    }

    return hits;
  });
}
