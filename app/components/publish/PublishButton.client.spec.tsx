import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishButton } from './PublishButton.client';
import { rememberAccess, showAccessFor, type ProjectAccess } from '~/lib/stores/collab';

vi.mock('~/lib/persistence/useChatHistory', async () => {
  const { atom } = await import('nanostores');
  return { chatId: atom('p1'), description: atom('Shop') };
});
vi.mock('./build.client', () => ({ BuildFailedError: class extends Error {}, buildForPublish: vi.fn() }));
vi.mock('./useBackendSync', async () => {
  const { atom } = await import('nanostores');
  return { backendSync: atom({ status: 'none' }), useBackendSync: vi.fn(), useManifestSync: vi.fn() };
});
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: {} }));

const release = (id: string, number: number) => ({
  id,
  number,
  note: null,
  fileCount: 1,
  totalBytes: 10,
  createdAt: new Date().toISOString(),
  createdBy: 'Mona',
});

const published = {
  app: { id: 'a', slug: 'shop', name: 'Shop' },
  envs: { dev: { releaseId: 'r2', number: 2, updatedAt: new Date().toISOString(), url: 'https://dev.example' } },
  releases: [release('r2', 2), release('r1', 1)],
  canManageProd: false,
  hostConfigured: true,
  backend: { configured: false, devApi: null, prodHasBackend: false },
  devSecurity: null,
  isAdmin: false,
};

let state: object;

function open(access: ProjectAccess) {
  rememberAccess({ chatId: 'p1', access });
  showAccessFor('p1');
  render(<PublishButton />);
}

describe('PublishButton', () => {
  beforeEach(() => {
    state = published;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.startsWith('/api/apps') ? Response.json(state) : Response.json({}, { status: 404 }),
      ),
    );
  });

  afterEach(() => {
    showAccessFor(undefined);
    vi.unstubAllGlobals();
  });

  it('is not there for a viewer until the app is published', async () => {
    state = { ...published, app: null, envs: {}, releases: [] };
    open('view');
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a viewer what is published, without publishing', async () => {
    open('view');
    fireEvent.click(await screen.findByRole('button', { name: 'Published app' }));
    fireEvent.click(await screen.findByRole('button', { name: /Release history/ }));
    expect(screen.getByText('#1')).toBeTruthy();
    expect(screen.queryByText('Use on Dev')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Publish (to|new)/ })).toBeNull();
  });

  it('lets an editor publish and choose a release for Dev', async () => {
    open('edit');
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    expect(await screen.findByRole('button', { name: 'Publish new Dev release' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Release history/ }));
    expect(screen.getByText('Use on Dev')).toBeTruthy();
  });
});
