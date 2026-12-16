import { describe, expect, it } from 'vitest';
import { loader } from './library.redirect';
import routes from '~/routes';

function visit(path: string) {
  return loader({ request: new Request(`http://studio.test${path}`), context: {}, params: {} } as never) as Response;
}

describe('the Library is now the Hub', () => {
  it('sends old bookmarks to the same place under /hub, keeping the query', () => {
    const page = visit('/library?import=skills');
    expect(page.status).toBe(301);
    expect(page.headers.get('Location')).toBe('/hub?import=skills');

    expect(visit('/library').headers.get('Location')).toBe('/hub');
    expect(visit('/library/studio?kind=skill&id=1').headers.get('Location')).toBe('/hub/studio?kind=skill&id=1');
  });

  it('serves /library and /library/studio with the redirect only', () => {
    const redirects = routes.filter((route) => route.file === 'routes/library.redirect.ts').map((route) => route.path);
    expect(redirects).toEqual(['/library', '/library/studio']);

    const paths = routes.map((route) => route.path);
    expect(paths).toEqual(expect.arrayContaining(['/hub', '/hub/studio', '/api/hub', '/api/hub/skill-pack']));
    expect(paths).not.toContain('/gallery');
    expect(paths).not.toContain('/api/gallery');
    expect(paths).not.toContain('/api/library');
  });
});
