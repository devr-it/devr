import type { ReactNode } from 'react';
import type { MetaDescriptor } from 'react-router';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { BRAND } from '~/lib/brand';

/*
 * Routes that render <BuilderPage> export this as their `handle`: their top bar
 * holds the account menu, so the root layout doesn't float another one over it.
 */
export const builderHandle = { topBar: true } as const;

/** True when the current page has the builder's top bar (see builderHandle). */
export function hasTopBar(matches: readonly { handle?: unknown }[]): boolean {
  return matches.some((match) => (match.handle as { topBar?: boolean } | undefined)?.topBar === true);
}

/** Title, description and share-card tags for the builder's public entry pages. */
export function builderMeta(): MetaDescriptor[] {
  const title = `${BRAND.name} · ${BRAND.tagline}`;

  return [
    { title },
    { name: 'description', content: BRAND.description },
    { name: 'theme-color', content: BRAND.clay },
    { name: 'twitter:card', content: 'summary_large_image' },
    { property: 'og:title', content: title },
    { property: 'og:description', content: BRAND.description },
    { property: 'og:image', content: '/social_preview_index.jpg' },
  ];
}

/** Full-height column with the top bar; `rays` adds the soft background light used on loading pages. */
export function BuilderPage({ rays = false, children }: { rays?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col w-full h-full bg-devr-elements-background-depth-1">
      {rays && <BackgroundRays />}
      <Header />
      {children}
    </div>
  );
}
