import { beforeEach, describe, expect, it, vi } from 'vitest';
import { action } from './api.hub.skill-pack';
import { SkillPackError } from '~/lib/.server/team/skill-pack';

const fetchSkillPack = vi.hoisted(() => vi.fn());

vi.mock('~/lib/.server/team/skill-pack', async (original) => ({
  ...(await original<typeof import('~/lib/.server/team/skill-pack')>()),
  fetchSkillPack,
}));

const team = { cloudflare: { env: { DATABASE_URL: 'postgres://db/devr' } } };
const member = { id: 'u1', email: 'm@example.com', name: 'M', role: 'member' as const };

function post(body: unknown) {
  return new Request('http://studio.test/api/hub/skill-pack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function run(request: Request, context: Record<string, unknown>) {
  return action({ request, context, params: {} } as never) as Promise<Response>;
}

describe('POST /api/hub/skill-pack', () => {
  beforeEach(() => fetchSkillPack.mockReset());

  it('in a team workspace, needs a signed-in member', async () => {
    expect((await run(post({ source: 'a/b' }), team)).status).toBe(401);
    expect(fetchSkillPack).not.toHaveBeenCalled();
  });

  it('in solo mode, reads packs without a sign-in, limited per address', async () => {
    fetchSkillPack.mockResolvedValue({ skills: [], label: 'a/b', license: null });

    const solo = { clientAddress: '203.0.113.7' };

    for (let index = 0; index < 20; index++) {
      expect((await run(post({ source: 'a/b' }), solo)).status).toBe(200);
    }

    const limited = await run(post({ source: 'a/b' }), solo);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBeTruthy();
    expect(fetchSkillPack).toHaveBeenCalledTimes(20);

    // Another address has its own count.
    expect((await run(post({ source: 'a/b' }), { clientAddress: '203.0.113.8' })).status).toBe(200);
  });

  it('in solo mode, refuses when the caller cannot be identified', async () => {
    const response = await run(post({ source: 'a/b' }), {});

    expect(response.status).toBe(503);
    expect(fetchSkillPack).not.toHaveBeenCalled();
  });

  it('returns the pack for the import preview', async () => {
    fetchSkillPack.mockResolvedValue({
      skills: [{ name: 'ponytail' }],
      label: 'DietrichGebert/ponytail',
      license: 'LICENSE',
    });

    const response = await run(post({ source: 'DietrichGebert/ponytail' }), { ...team, teamUser: member });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ label: 'DietrichGebert/ponytail', license: 'LICENSE' });
    expect(fetchSkillPack).toHaveBeenCalledWith('DietrichGebert/ponytail');
  });

  it('passes on a clear error, and hides unexpected ones', async () => {
    fetchSkillPack.mockRejectedValueOnce(new SkillPackError('That repository is larger than 20 MB.', 413));

    const tooBig = await run(post({ source: 'a/b' }), { ...team, teamUser: member });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: 'That repository is larger than 20 MB.' });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchSkillPack.mockRejectedValueOnce(new Error('socket hang up at 10.0.0.1'));

    const broken = await run(post({ source: 'a/b' }), { ...team, teamUser: member });
    expect(broken.status).toBe(500);
    expect(JSON.stringify(await broken.json())).not.toContain('10.0.0.1');
  });

  it('treats a missing source as an empty one', async () => {
    fetchSkillPack.mockRejectedValueOnce(new SkillPackError('Paste a public GitHub repository.'));

    const response = await run(post({ source: 42 }), { ...team, teamUser: member });

    expect(response.status).toBe(400);
    expect(fetchSkillPack).toHaveBeenCalledWith('');
  });
});
