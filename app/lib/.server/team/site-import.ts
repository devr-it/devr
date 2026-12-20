import { assertPublicUrl, checkPublicUrl } from '~/lib/.server/net/public-url';
import { cleanSvg } from '~/lib/team/library';

/*
 * Reads a public website for the Design System Studio: its HTML head and
 * visible text, inline and linked stylesheets, theme colour, and logo.
 * Only public http(s) addresses are fetched: no IP literals in private ranges,
 * no internal host names, every redirect re-checked, sizes and time capped.
 */

const MAX_HTML = 2 * 1024 * 1024;
const MAX_CSS = 1024 * 1024;
const MAX_STYLESHEETS = 6;

/** Redirect hops followed, each to a re-checked public address. */
const REDIRECT_HOPS = 4;
const TIMEOUT_MS = 8000;

const SITE_OPTIONS = { protocols: ['http:', 'https:'], ports: ['80', '443', '8080', '8443'] };

/** Whether the studio may fetch this address (name and IP-literal checks; DNS is checked when fetching). */
export function isAllowedUrl(raw: string): URL | null {
  try {
    const url = checkPublicUrl(raw, SITE_OPTIONS);

    // IPv6 literals are never needed to import a brand.
    return url.hostname.startsWith('[') ? null : url;
  } catch {
    return null;
  }
}

/** isAllowedUrl, then the host name's addresses too (where the runtime has DNS). */
async function allowedAfterDns(raw: string): Promise<URL | null> {
  const url = isAllowedUrl(raw);

  try {
    return url ? await assertPublicUrl(url, SITE_OPTIONS) : null;
  } catch {
    return null;
  }
}

/** Drops a body that will not be read. */
const discard = (response: Response) => response.body?.cancel().catch(() => undefined);

/**
 * Text of the first `max` bytes of the body. Unlike the API readers this
 * truncates rather than failing: a long page still yields its head and styles.
 */
async function readCapped(response: Response, max: number) {
  if (!response.body) {
    return '';
  }

  const stream = response.body.getReader();
  const kept: Uint8Array[] = [];

  let have = 0;

  while (have < max) {
    const next = await stream.read();

    if (next.done) {
      break;
    }

    kept.push(next.value);
    have += next.value.byteLength;
  }

  await stream.cancel().catch(() => undefined);

  return new Blob(kept as BlobPart[]).slice(0, max).text();
}

/** Fetches a public address, following redirects only to other public addresses. */
export async function safeFetchText(
  raw: string,
  max: number,
): Promise<{ url: URL; text: string; type: string } | null> {
  let url = await allowedAfterDns(raw);

  for (let hop = 0; url && hop <= REDIRECT_HOPS; hop++) {
    const reply = await fetch(url, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'DevrStudio/1.0 (design system import)',
        Accept: 'text/html,text/css,image/svg+xml,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const isRedirect = reply.status >= 300 && reply.status < 400;

    if (isRedirect || !reply.ok) {
      await discard(reply);
    }

    if (isRedirect) {
      const target = reply.headers.get('location');
      url = target ? await allowedAfterDns(new URL(target, url).toString()) : null;
      continue;
    }

    if (!reply.ok) {
      return null;
    }

    const text = await readCapped(reply, max);

    return { url, text, type: reply.headers.get('content-type') ?? '' };
  }

  return null;
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1];

export interface SiteMaterial {
  url: string;
  title: string;
  files: { path: string; text: string }[];
  logoSvg: string | null;
  notes: string[];
}

export async function importSite(raw: string): Promise<SiteMaterial> {
  const page = await safeFetchText(raw, MAX_HTML);

  if (!page) {
    throw new Error('That address could not be opened. Use a public website address (https://…).');
  }

  const html = page.text;
  const base = page.url;
  const files: SiteMaterial['files'] = [];
  const notes: string[] = [];
  const title = (html.match(/<title[^>]*>([^<]{1,200})/i)?.[1] ?? base.hostname).trim();

  const head = html.match(/<head[\s\S]*?<\/head>/i)?.[0] ?? '';

  const metas = (head.match(/<meta[^>]+>/gi) ?? [])
    .filter((tag) => /theme-color|og:site_name|description|og:title/i.test(tag))
    .join('\n');

  const visible = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|\s+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 6000);

  files.push({
    path: `${base.hostname}/page.txt`,
    text: `Title: ${title}\n${metas}\n\nVisible text (tone of voice):\n${visible}`,
  });

  const inline = (html.match(/<style[^>]*>[\s\S]*?<\/style>/gi) ?? []).map((block) =>
    block.replace(/<\/?style[^>]*>/gi, ''),
  );

  if (inline.length) {
    files.push({ path: `${base.hostname}/inline.css`, text: inline.join('\n').slice(0, MAX_CSS) });
  }

  // Inline style attributes carry brand colours on many builder-made sites.
  const styleAttrs = (html.match(/\sstyle\s*=\s*"[^"]{8,300}"/gi) ?? []).slice(0, 400).join('\n');

  if (styleAttrs) {
    files.push({ path: `${base.hostname}/style-attributes.css`, text: styleAttrs });
  }

  const links = (html.match(/<link[^>]+>/gi) ?? []).filter((tag) => /rel\s*=\s*["'][^"']*stylesheet/i.test(tag));

  for (const tag of links.slice(0, MAX_STYLESHEETS)) {
    const href = attr(tag, 'href');

    if (!href) {
      continue;
    }

    try {
      const css = await safeFetchText(new URL(href, base).toString(), MAX_CSS);

      if (css) {
        files.push({ path: `${base.hostname}/${css.url.pathname.split('/').pop() || 'styles.css'}`, text: css.text });
      }
    } catch {
      notes.push(`stylesheet ${href} could not be read`);
    }
  }

  if (links.length > MAX_STYLESHEETS) {
    notes.push(`only the first ${MAX_STYLESHEETS} stylesheets were read`);
  }

  // Logo: an inline <svg> marked as a logo, else an SVG logo or icon file.
  let logoSvg: string | null = null;

  for (const match of html.matchAll(/<(a|div|span|header|figure)[^>]*(logo|brand)[^>]*>\s*(<svg[\s\S]*?<\/svg>)/gi)) {
    logoSvg = cleanSvg(match[3]);

    if (logoSvg) {
      break;
    }
  }

  if (!logoSvg) {
    const svgFiles = [
      ...(html.match(/<img[^>]+>/gi) ?? []).filter((tag) => /logo|brand/i.test(tag)).map((tag) => attr(tag, 'src')),
      ...(head.match(/<link[^>]+>/gi) ?? [])
        .filter((tag) => /rel\s*=\s*["'][^"']*icon/i.test(tag))
        .map((tag) => attr(tag, 'href')),
    ].filter((href): href is string => Boolean(href && /\.svg(\?|#|$)/i.test(href)));

    for (const href of svgFiles.slice(0, 3)) {
      try {
        const svg = await safeFetchText(new URL(href, base).toString(), 200_000);
        logoSvg = svg ? cleanSvg(svg.text) : null;
      } catch {
        logoSvg = null;
      }

      if (logoSvg) {
        break;
      }
    }
  }

  if (!logoSvg) {
    notes.push('no SVG logo found on the page');
  }

  return { url: base.toString(), title, files, logoSvg, notes };
}
