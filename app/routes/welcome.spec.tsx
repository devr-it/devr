import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import WelcomeRoute, { loader as welcomeLoader } from './welcome';
import { publicLinks } from '~/lib/brand';

/*
 * The landing page links only to pages that exist: the source, install command
 * and desktop downloads only once their addresses are set.
 */

async function renderPage(
  page: () => React.ReactElement,
  load: (args: never) => unknown,
  env: Record<string, unknown>,
) {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        Component: page,
        loader: () => load({ context: { cloudflare: { env } }, request: new Request('http://localhost/') } as never),
      },
    ],
    { initialEntries: ['/'] },
  );

  render(<RouterProvider router={router} />);

  return screen.findByRole('main');
}

describe('/welcome', () => {
  it('leaves out the source, install command and desktop downloads until they are configured', async () => {
    await renderPage(WelcomeRoute, welcomeLoader as never, {});

    expect(screen.queryByRole('link', { name: /GitHub/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Download for/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/install\.sh/);
    expect(document.body.textContent).not.toMatch(/coming soon/i);
    expect(document.body.textContent).toMatch(/Run it on your own server/);
  });

  it('leads people of a self-hosted workspace to sign in, and says it can be run by anyone', async () => {
    await renderPage(WelcomeRoute, welcomeLoader as never, { DATABASE_URL: 'postgres://unused' });

    expect(screen.getByRole('link', { name: /Sign in to your workspace/ }).getAttribute('href')).toBe('/login');
    expect(screen.getByRole('heading', { name: 'Open source. Run it yourself.' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign up' })).toBeNull();
  });
});

describe('publicLinks', () => {
  it('is empty without configuration', () => {
    expect(publicLinks({})).toEqual({
      source: null,
      installCommand: null,
      desktopReleases: null,
      desktopDownloads: null,
    });
  });

  it('derives the install command and downloads from the configured addresses', () => {
    const links = publicLinks({
      DEVR_SOURCE_URL: 'https://github.com/example/devr/',
      DEVR_DESKTOP_RELEASES_URL: 'https://github.com/example/desktop/releases/latest',
    });

    expect(links.source).toBe('https://github.com/example/devr');
    expect(links.installCommand).toBe('curl -fsSL https://raw.githubusercontent.com/example/devr/main/install.sh | sh');
    expect(links.desktopDownloads?.macArm).toBe(
      'https://github.com/example/desktop/releases/latest/download/Devr-mac-arm64.dmg',
    );
  });

  it('ignores anything that is not a plain https address', () => {
    for (const value of ['javascript:alert(1)', 'http://example.com/devr', 'https://user:pw@example.com', 'nope']) {
      expect(publicLinks({ DEVR_SOURCE_URL: value }).source).toBeNull();
    }

    // Not a GitHub repository: the link shows, but there is no install script to point at.
    expect(publicLinks({ DEVR_SOURCE_URL: 'https://git.example.com/devr' }).installCommand).toBeNull();
  });
});
