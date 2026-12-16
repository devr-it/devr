/*
 * Turning fetched HTML into plain text, without a DOM. Used by the web tools to
 * summarise a page and to read a keyless search-results page. Everything here
 * is pure string work so it can run in any runtime and be tested directly.
 */

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const HIGHEST_CODE_POINT = 0x10ffff;

/** Decodes the handful of named entities pages commonly use, plus every numeric one. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);

      return Number.isFinite(code) ? String.fromCodePoint(Math.min(code, HIGHEST_CODE_POINT)) : '';
    }

    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Collapses runs of whitespace into single spaces and trims the ends. */
export function squeezeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Text of an HTML fragment: tags become spaces, entities are decoded, whitespace squeezed. */
export function fragmentText(html: string): string {
  return squeezeWhitespace(decodeHtmlEntities(html.replace(/<[^>]*>/g, ' ')));
}

export function pageTitle(html: string): string {
  const inner = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  return inner === undefined ? '' : decodeHtmlEntities(inner).trim();
}

/** The `content` of the first `<meta name="description">` tag, in either attribute order. */
export function pageDescription(html: string): string {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/\bname=["']description["']/i.test(tag)) {
      continue;
    }

    const content = /\bcontent=["']([^"']*)["']/i.exec(tag);

    if (content) {
      return decodeHtmlEntities(content[1]).trim();
    }
  }

  return '';
}

/** Elements whose content is never the page's reading text. */
const CHROME_ELEMENTS = ['script', 'style', 'nav', 'header', 'footer', 'noscript'];

const CHROME_PATTERN = new RegExp(`<(${CHROME_ELEMENTS.join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'gi');

/** The page's readable text, with scripts, styles and navigation chrome removed. */
export function pageReadableText(html: string): string {
  return fragmentText(html.replace(CHROME_PATTERN, ' '));
}

/** Cuts `value` to `max` characters, marking the cut with an ellipsis. */
export function clipText(value: string, max: number): { text: string; clipped: boolean } {
  return value.length > max ? { text: `${value.slice(0, max)}...`, clipped: true } : { text: value, clipped: false };
}

export interface SearchHit {
  title: string;
  href: string;
  snippet: string;
}

/*
 * The keyless search page lists each hit in a `<div class="... result ...">`
 * block holding an `<a class="result__a">` link and an element with class
 * `result__snippet`. Blocks are split at each result div start so a snippet
 * never leaks into the previous hit.
 */
const RESULT_START = /<div\b[^>]*class=["'][^"']*\bresult\b[^"']*["'][^>]*>/gi;
const RESULT_LINK = /<a\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i;
const RESULT_SNIPPET = /<(a|div|td)\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i;

function resultBlocks(html: string): string[] {
  const starts = [...html.matchAll(RESULT_START)].map((match) => match.index ?? 0);
  return starts.map((start, index) => html.slice(start, starts[index + 1] ?? html.length));
}

/** Raw hits from a search-results page; `href` is entity-decoded but not yet validated. */
export function searchHits(html: string): SearchHit[] {
  const hits: SearchHit[] = [];

  for (const block of resultBlocks(html)) {
    const link = RESULT_LINK.exec(block);

    if (!link) {
      continue;
    }

    hits.push({
      href: decodeHtmlEntities(link[1]),
      title: fragmentText(link[2]),
      snippet: fragmentText(RESULT_SNIPPET.exec(block)?.[2] ?? ''),
    });
  }

  return hits;
}

/** The search engine's own link wrapper puts the destination in `uddg`; otherwise the href is the destination. */
export function unwrapSearchHref(href: string, base: string): string {
  const wrapped = new URL(href, base);
  return wrapped.searchParams.get('uddg') ?? wrapped.href;
}

/** Signs that the search page is a bot challenge rather than results. */
export function looksLikeSearchChallenge(html: string): boolean {
  return /captcha|anomaly-modal|challenge-form/i.test(html);
}

/** Signs that the search page is an honest "nothing found". */
export function looksLikeNoResults(html: string): boolean {
  return /no-results|no result/i.test(html);
}
