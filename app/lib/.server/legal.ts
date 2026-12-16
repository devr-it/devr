import privacy from '~/content/legal/privacy.md?raw';
import terms from '~/content/legal/terms.md?raw';

/* The legal pages' text, kept as Markdown in app/content/legal/ so it can be reviewed and edited as plain text. */

export type LegalPage = 'terms' | 'privacy';

const PAGES: Record<LegalPage, { title: string; markdown: string }> = {
  terms: { title: 'Terms of Service', markdown: terms },
  privacy: { title: 'Privacy Policy', markdown: privacy },
};

export function legalPage(pathname: string): { page: LegalPage; title: string; markdown: string } | null {
  const page = pathname.replace(/\/+$/, '').slice(1);

  return page === 'terms' || page === 'privacy' ? { page, ...PAGES[page] } : null;
}
