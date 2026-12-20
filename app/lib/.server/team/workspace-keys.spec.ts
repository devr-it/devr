import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import { describe, expect, it } from 'vitest';
import type { TeamUser } from './auth';
import { createRateLimiter, testKey } from './key-test';
import { decryptSecret, encryptSecret } from './secrets';
import {
  describeKeys,
  effectiveKey,
  environmentHasAiKey,
  keyHint,
  mergeWorkspaceKeys,
  platformAiOnly,
  saveWorkspaceKey,
} from './workspace-keys';
import { hasUsableValue, isWorkspaceKeyName } from '~/lib/team/workspace-keys';

describe('workspace key precedence', () => {
  it('fills in saved keys the environment does not set', () => {
    const merged = mergeWorkspaceKeys<Record<string, unknown>>(
      { DATABASE_URL: 'postgres://x' },
      { ANTHROPIC_API_KEY: 'sk-ant-saved-1234' },
    );

    expect(merged.ANTHROPIC_API_KEY).toBe('sk-ant-saved-1234');
    expect(merged.DATABASE_URL).toBe('postgres://x');
  });

  it('lets an environment variable win over a saved key', () => {
    const merged = mergeWorkspaceKeys(
      { ANTHROPIC_API_KEY: 'sk-ant-from-env' },
      { ANTHROPIC_API_KEY: 'sk-ant-saved-1234' },
    );

    expect(merged.ANTHROPIC_API_KEY).toBe('sk-ant-from-env');
  });

  it('treats empty values and .env.example placeholders as unset', () => {
    expect(mergeWorkspaceKeys({ ANTHROPIC_API_KEY: '' }, { ANTHROPIC_API_KEY: 'saved' }).ANTHROPIC_API_KEY).toBe(
      'saved',
    );
    expect(
      mergeWorkspaceKeys({ ANTHROPIC_API_KEY: 'your_anthropic_api_key_here' }, { ANTHROPIC_API_KEY: 'saved' })
        .ANTHROPIC_API_KEY,
    ).toBe('saved');
  });

  it('never lets saved values set anything outside the allowed keys', () => {
    const merged = mergeWorkspaceKeys({ DATABASE_URL: 'postgres://real' }, {
      DATABASE_URL: 'postgres://evil',
      TEAM_SECRET_KEY: 'x'.repeat(40),
    } as Record<string, string>);

    expect(merged.DATABASE_URL).toBe('postgres://real');
    expect('TEAM_SECRET_KEY' in merged).toBe(false);
    expect(isWorkspaceKeyName('DATABASE_URL')).toBe(false);
  });

  it('does not change the environment object it was given', () => {
    const env = { OPENAI_API_KEY: '' };

    mergeWorkspaceKeys(env, { OPENAI_API_KEY: 'sk-saved' });
    expect(env.OPENAI_API_KEY).toBe('');
  });

  it('still tells saved keys apart from server settings after merging', () => {
    const merged = mergeWorkspaceKeys({ OPENAI_API_KEY: 'sk-env' }, { ANTHROPIC_API_KEY: 'sk-ant-saved-1234' });
    const byName = Object.fromEntries(describeKeys(merged, { ANTHROPIC_API_KEY: '1234' }).map((s) => [s.name, s]));

    expect(byName.ANTHROPIC_API_KEY.source).toBe('saved');
    expect(byName.OPENAI_API_KEY.source).toBe('environment');
    expect(environmentHasAiKey(mergeWorkspaceKeys({}, { ANTHROPIC_API_KEY: 'sk-ant-saved' }))).toBe(false);
  });

  it('reports where each key comes from without its value', () => {
    const statuses = describeKeys(
      { ANTHROPIC_API_KEY: 'sk-ant-env-secret' },
      { ANTHROPIC_API_KEY: 'aaaa', GITHUB_TOKEN: 'b9c1' },
    );

    const byName = Object.fromEntries(statuses.map((status) => [status.name, status]));

    expect(byName.ANTHROPIC_API_KEY).toEqual({ name: 'ANTHROPIC_API_KEY', source: 'environment', hint: '' });
    expect(byName.GITHUB_TOKEN).toEqual({ name: 'GITHUB_TOKEN', source: 'saved', hint: 'b9c1' });
    expect(byName.RESEND_API_KEY.source).toBe('none');
    expect(JSON.stringify(statuses)).not.toContain('sk-ant-env-secret');
  });

  it('shows at most the last 4 characters, and nothing for short values', () => {
    expect(keyHint('sk-ant-api03-abcdefgh1234')).toBe('1234');
    expect(keyHint('short')).toBe('');
  });

  it('knows when the environment already has an AI model', () => {
    expect(environmentHasAiKey({})).toBe(false);
    expect(environmentHasAiKey({ ANTHROPIC_API_KEY: 'your_anthropic_api_key_here' })).toBe(false);
    expect(environmentHasAiKey({ ANTHROPIC_API_KEY: 'sk-ant-real' })).toBe(true);
    expect(environmentHasAiKey({ GOOGLE_GENERATIVE_AI_API_KEY: 'AIza-real' })).toBe(true);
    expect(environmentHasAiKey({ GROQ_API_KEY: 'gsk_real' })).toBe(false);
    expect(environmentHasAiKey({ OLLAMA_API_BASE_URL: 'http://127.0.0.1:11434' })).toBe(true);
  });

  it('recognises placeholders', () => {
    expect(hasUsableValue('  ')).toBe(false);
    expect(hasUsableValue('your_key_here')).toBe(false);
    expect(hasUsableValue('sk-real')).toBe(true);
  });
});

describe('workspace key storage', () => {
  const env = { TEAM_SECRET_KEY: 'k'.repeat(48) };

  it('binds each saved key to its name, so a value copied to another row fails', async () => {
    const sealed = await encryptSecret(env, 'sk-ant-secret', 'workspace:ANTHROPIC_API_KEY');

    expect(sealed).not.toContain('sk-ant-secret');
    expect(await decryptSecret(env, sealed, 'workspace:ANTHROPIC_API_KEY')).toBe('sk-ant-secret');
    await expect(decryptSecret(env, sealed, 'workspace:OPENAI_API_KEY')).rejects.toThrow();
  });
});

describe('testing a key', () => {
  const respond = (status: number, body = '') => (async () => new Response(body, { status })) as typeof fetch;

  it('reports a working key', async () => {
    const result = await testKey('ANTHROPIC_API_KEY', 'sk-ant-x', respond(200, '{"data":[]}'));

    expect(result).toEqual({ ok: true, message: 'It works. Anthropic accepted this key.' });
  });

  it('sends the key the way the service expects, from the server', async () => {
    let seen: { url: string; headers: Headers } | undefined;

    await testKey('ANTHROPIC_API_KEY', 'sk-ant-x', (async (url: string, init: RequestInit) => {
      seen = { url, headers: new Headers(init.headers) };
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch);

    expect(seen?.url).toContain('api.anthropic.com/v1/models');
    expect(seen?.headers.get('x-api-key')).toBe('sk-ant-x');
  });

  it('explains a rejected key in plain words', async () => {
    const result = await testKey('OPENAI_API_KEY', 'sk-bad', respond(401));

    expect(result.ok).toBe(false);
    expect(result.message).toContain('didn’t accept this key');
  });

  it('accepts a Resend key that can only send', async () => {
    const result = await testKey(
      'RESEND_API_KEY',
      're_x',
      respond(401, '{"name":"restricted_api_key","message":"This API key is restricted to only send emails"}'),
    );

    expect(result.ok).toBe(true);
  });

  it('says so when the service cannot be reached', async () => {
    const result = await testKey('ANTHROPIC_API_KEY', 'sk-ant-x', (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch);

    expect(result.ok).toBe(false);
    expect(result.message).toContain('Couldn’t reach Anthropic');
  });

  it('asks for a key when there is none', async () => {
    expect((await testKey('ANTHROPIC_API_KEY', '', respond(200))).ok).toBe(false);
  });
});

describe('test rate limit', () => {
  it('allows a burst, then blocks until the window passes', () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    expect([1, 2, 3].map(() => limiter.take('u1', 1000))).toEqual([true, true, true]);
    expect(limiter.take('u1', 2000)).toBe(false);
    expect(limiter.take('u2', 2000)).toBe(true);
    expect(limiter.take('u1', 61_001)).toBe(true);
  });
});

describe.skipIf(!CLOUD_CODE_PRESENT)('workspace AI keys in Devr Cloud', () => {
  const saved = {
    ANTHROPIC_API_KEY: 'sk-ant-saved-1234',
    OPEN_ROUTER_API_KEY: 'sk-or-saved-5678',
    GITHUB_TOKEN: 'ghp_saved',
  };

  it('ignores saved AI keys but keeps the other workspace keys', () => {
    const merged = mergeWorkspaceKeys<Record<string, unknown>>({ DEVR_EDITION: 'cloud' }, saved);

    expect(merged.ANTHROPIC_API_KEY).toBeUndefined();
    expect(merged.OPEN_ROUTER_API_KEY).toBeUndefined();
    expect(merged.GITHUB_TOKEN).toBe('ghp_saved');
  });

  it('keeps the platform key from the server environment', () => {
    const merged = mergeWorkspaceKeys({ DEVR_EDITION: 'cloud', ANTHROPIC_API_KEY: 'sk-ant-platform' }, saved);

    expect(merged.ANTHROPIC_API_KEY).toBe('sk-ant-platform');
  });

  it('shows a saved AI key as not set, since it is never used', () => {
    const merged = mergeWorkspaceKeys({ DEVR_EDITION: 'cloud' }, saved);

    const byName = Object.fromEntries(
      describeKeys(merged, { ANTHROPIC_API_KEY: '1234', GITHUB_TOKEN: 'aved' }).map((s) => [s.name, s]),
    );

    expect(byName.ANTHROPIC_API_KEY.source).toBe('none');
    expect(byName.GITHUB_TOKEN.source).toBe('saved');
  });

  it('refuses to save an AI key and never reads a saved one for a test', async () => {
    const admin = { id: 'u1', role: 'owner', email: 'o@example.com' } as TeamUser;
    const env = { DEVR_EDITION: 'cloud', DATABASE_URL: 'postgres://unused' };

    expect(await saveWorkspaceKey(env, admin, 'ANTHROPIC_API_KEY', 'sk-ant-new-key-1234')).toEqual({
      ok: false,
      error: 'Devr Cloud includes AI, so AI keys aren’t saved here.',
    });
    expect(await effectiveKey(env, 'OPENAI_API_KEY')).toBe('');
  });

  it('changes nothing in Community', () => {
    const merged = mergeWorkspaceKeys<Record<string, unknown>>({}, saved);

    expect(platformAiOnly({})).toBe(false);
    expect(platformAiOnly({ DEVR_EDITION: 'cloud' })).toBe(true);
    expect(merged.ANTHROPIC_API_KEY).toBe('sk-ant-saved-1234');
    expect(merged.OPEN_ROUTER_API_KEY).toBe('sk-or-saved-5678');
  });
});
