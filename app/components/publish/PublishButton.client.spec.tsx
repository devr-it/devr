import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishButton } from './PublishButton.client';
import { BuildFailedError, buildForPublish } from './build.client';
import { rememberAccess, showAccessFor, type ProjectAccess } from '~/lib/stores/collab';
import { teamDefaultsStore } from '~/lib/stores/integrations/providers';

vi.mock('~/lib/persistence/history/useChatHistory', async () => {
  const { atom } = await import('nanostores');
  return { chatId: atom('p1'), description: atom('Shop') };
});
vi.mock('./build.client', () => ({ BuildFailedError: class extends Error {}, buildForPublish: vi.fn() }));
vi.mock('./useBackendSync', async () => {
  const { atom } = await import('nanostores');
  return { backendSync: atom({ status: 'none' }), useBackendSync: vi.fn(), useManifestSync: vi.fn() };
});
vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: {} }));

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

  it('says in plain words that links are not available on Devr Cloud, and names the setting elsewhere', async () => {
    state = { ...published, hostConfigured: false };
    open('edit');
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    expect(await screen.findByText(/APP_HOST_DOMAIN/)).toBeTruthy();

    act(() => teamDefaultsStore.set({ platformKeysOnly: true } as never));
    expect(screen.queryByText(/APP_HOST/)).toBeNull();
    expect(screen.getByText(/Your releases are still saved/)).toBeTruthy();
    act(() => teamDefaultsStore.set(null));
  });

  it('shows plain words when publishing fails, with the build output folded away', async () => {
    vi.mocked(buildForPublish).mockRejectedValueOnce(
      Object.assign(new BuildFailedError('The build failed.', 'x'), { output: 'vite exited with code 1' }),
    );
    open('edit');
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish new Dev release' }));

    expect(await screen.findByText(/nothing was published/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask Devr to fix it' })).toBeTruthy();
    expect(screen.getByText(/vite exited/).closest('details')?.open).toBe(false);
  });
});
