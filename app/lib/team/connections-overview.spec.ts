import { describe, expect, it } from 'vitest';
import { connectionOverview } from './connections-overview';

describe('connectionOverview', () => {
  it('marks a service connected when its first key is set, and merges hosting connections', () => {
    const tiles = connectionOverview(
      [
        { name: 'OPEN_ROUTER_API_KEY', source: 'saved', hint: 'ab12' },
        { name: 'GITHUB_TOKEN', source: 'none', hint: '' },
      ],
      [
        { id: 'github', connected: true },
        { id: 'vercel', connected: false },
      ],
    );

    const byId = Object.fromEntries(tiles.map((tile) => [tile.id, tile]));
    expect(byId.openrouter.connected).toBe(true);
    expect(byId.openrouter.group).toBe('ai');
    expect(byId.anthropic.connected).toBe(false);
    expect(byId.github.connected).toBe(true);
    expect(byId.github.group).toBe('hosting');

    // Devr can't connect to Vercel yet, so it isn't listed.
    expect(byId.vercel).toBeUndefined();
    expect(tiles[0].connected).toBe(true);
    expect(byId.anthropic.name).toBe('Anthropic');
    expect(new Set(tiles.map((tile) => tile.id)).size).toBe(tiles.length);
  });
});
