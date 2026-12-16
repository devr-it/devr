import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretsSection } from './SecretsSection';
import { rememberAccess, showAccessFor, type ProjectAccess } from '~/lib/stores/collab';

async function open(access: ProjectAccess) {
  rememberAccess({ chatId: 'p1', access });
  showAccessFor('p1');
  render(<SecretsSection project="p1" />);
  await screen.findByText('MAPS_KEY');
}

describe('SecretsSection', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ secrets: [{ name: 'MAPS_KEY', env: 'dev', updatedAt: new Date().toISOString() }] }),
      ),
    );
  });

  afterEach(() => {
    showAccessFor(undefined);
    vi.unstubAllGlobals();
  });

  it('lists names without any way to change them for a viewer', async () => {
    await open('view');
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryAllByRole('textbox')).toEqual([]);
  });

  it('lets an editor add and remove', async () => {
    await open('edit');
    expect(screen.getByRole('button', { name: 'Remove MAPS_KEY (dev)' })).toBeTruthy();
    expect(screen.queryAllByRole('textbox').length).toBeGreaterThan(0);
  });
});
