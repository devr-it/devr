import { pricingCatalog } from '@devr/cloud/catalog';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import PricingRoute, { loader } from './pricing';
import WelcomeRoute, { loader as welcomeLoader } from './welcome';
import { publicLinks } from '~/lib/brand';

const hasCloudPrices = pricingCatalog() !== null;

/*
 * The public pages promise only what is built, and link only to pages that
 * exist: no live-app limit or hosting charge on /pricing, and the source,
 * install command and desktop downloads only once their addresses are set.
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

describe('/pricing', () => {
  it.runIf(hasCloudPrices)('says publishing is included and promises no live-app limit or hosting charge', async () => {
    await renderPage(PricingRoute, loader, {});

    const text = document.body.textContent ?? '';

    expect(text).toMatch(/Publishing your apps included/);
    expect(text).not.toMatch(/live apps included/i);
    expect(text).not.toMatch(/hosting cost/i);
  });

  it.runIf(!hasCloudPrices)('shows no plans or prices in the Community edition', async () => {
    await renderPage(PricingRoute, loader, {});

    const text = document.body.textContent ?? '';

    expect(text).toMatch(/Prefer to run it yourself\?/);
    expect(text).not.toMatch(/\$\d/);
    expect(screen.queryByRole('heading', { name: 'Monthly plans' })).toBeNull();
  });

  it('says the source is coming soon until DEVR_SOURCE_URL is set', async () => {
    await renderPage(PricingRoute, loader, {});

    expect(document.body.textContent).toMatch(/The source is coming soon/);
    expect(screen.queryByRole('link', { name: 'Get the source' })).toBeNull();
  });

  it('links to the source once it is configured', async () => {
    await renderPage(PricingRoute, loader, { DEVR_SOURCE_URL: 'https://github.com/example/devr' });

    expect(screen.getByRole('link', { name: 'Get the source' }).getAttribute('href')).toBe(
      'https://github.com/example/devr',
    );
  });
});

describe('/welcome', () => {
  it('leaves out the source, install command and desktop downloads until they are configured', async () => {
    await renderPage(WelcomeRoute, welcomeLoader as never, {});

    expect(screen.queryByRole('link', { name: /GitHub/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Download for/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/install\.sh/);
    expect(document.body.textContent).toMatch(/coming soon/);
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
