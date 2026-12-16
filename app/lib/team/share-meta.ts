import { BRAND } from '~/lib/brand';

/*
 * Open Graph and Twitter tags for a shared app page. The first image is a
 * static 1200×630 PNG (Slack, X and LinkedIn only unfurl raster images); the
 * second is the app's own card, drawn as SVG on the server, for the clients
 * that render it.
 */
export function shareMeta({
  origin,
  url,
  title,
  description,
  cardPath,
  noindex = false,
}: {
  origin: string;
  url: string;
  title: string;
  description: string;
  cardPath: string;
  noindex?: boolean;
}) {
  const png = `${origin}/og-card.png`;

  return [
    { title },
    { name: 'description', content: description },
    ...(noindex ? [{ name: 'robots', content: 'noindex' }] : []),
    { tagName: 'link', rel: 'canonical', href: url },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: BRAND.name },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:url', content: url },
    { property: 'og:image', content: png },
    { property: 'og:image:type', content: 'image/png' },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:image:alt', content: title },
    { property: 'og:image', content: `${origin}${cardPath}` },
    { property: 'og:image:type', content: 'image/svg+xml' },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: png },
  ];
}
