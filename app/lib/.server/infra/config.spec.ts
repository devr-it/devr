import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_APPS,
  infraAvailable,
  infraConfig,
  missingKeys,
  withGithubDestination,
  withStoredKeys,
} from './config';
import { commitMessageFrom, messageText } from './store';
import { requestPublish } from './studio';
import { encryptSecret } from '~/lib/.server/team/secrets';
import type { Sql } from '~/lib/.server/team/sql';
import { DEFAULT_GITHUB_CONFIG } from '~/lib/team/hosting';
import { publishMode } from '~/lib/team/infra';

const SECRET = 'k'.repeat(40);

describe('infra configuration', () => {
  it('is available only with Railway (token and workspace) and GitHub', () => {
    expect(infraAvailable(infraConfig({}))).toBe(false);
    expect(infraAvailable(infraConfig({ RAILWAY_API_TOKEN: 'a', RAILWAY_WORKSPACE_ID: 'b' }))).toBe(false);
    expect(infraAvailable(infraConfig({ RAILWAY_API_TOKEN: 'a', GITHUB_TOKEN: 'c' }))).toBe(false);
    expect(infraAvailable(infraConfig({ RAILWAY_API_TOKEN: 'a', RAILWAY_WORKSPACE_ID: 'b', GITHUB_TOKEN: 'c' }))).toBe(
      true,
    );
    expect(missingKeys(infraConfig({ GITHUB_TOKEN: 'c' }))).toEqual(['Railway']);
  });

  it('ignores .env.example placeholders', () => {
    const config = infraConfig({
      RAILWAY_API_TOKEN: 'your_railway_token_here',
      RAILWAY_WORKSPACE_ID: 'b',
      GITHUB_TOKEN: 'c',
    });

    expect(infraAvailable(config)).toBe(false);
  });

  it('defaults the org and the live-app limit', () => {
    expect(infraConfig({})).toMatchObject({ githubOrg: 'devr-it', maxApps: DEFAULT_MAX_APPS });
    expect(infraConfig({ DEVR_GITHUB_ORG: 'acme-apps', DEVR_MAX_APPS: '3' })).toMatchObject({
      githubOrg: 'acme-apps',
      maxApps: 3,
    });
    expect(infraConfig({ DEVR_GITHUB_ORG: 'bad org/../x', DEVR_MAX_APPS: 'lots' })).toMatchObject({
      githubOrg: 'devr-it',
      maxApps: DEFAULT_MAX_APPS,
    });
  });

  it('worker: reads saved keys, but an environment variable wins', async () => {
    const env = { TEAM_SECRET_KEY: SECRET, GITHUB_TOKEN: 'from-env' };

    const rows = [
      {
        name: 'RAILWAY_API_TOKEN',
        value_encrypted: await encryptSecret(env, 'saved-railway', 'workspace:RAILWAY_API_TOKEN'),
      },
      { name: 'GITHUB_TOKEN', value_encrypted: await encryptSecret(env, 'saved-github', 'workspace:GITHUB_TOKEN') },
      { name: 'RAILWAY_WORKSPACE_ID', value_encrypted: 'v1.broken.value' },
    ];

    const sql = Object.assign(() => Promise.resolve(rows), { json: () => null }) as unknown as Sql;

    const fakeSql = new Proxy(sql, {
      apply: () => Promise.resolve(rows),
    });

    const merged = await withStoredKeys(fakeSql, env);

    expect(merged.RAILWAY_API_TOKEN).toBe('saved-railway');
    expect(merged.GITHUB_TOKEN).toBe('from-env');
    expect(merged.RAILWAY_WORKSPACE_ID).toBeUndefined();
  });
});

describe('publishing without own hosting', () => {
  it('the Publish button keeps using the shared app host when keys are missing', () => {
    expect(publishMode(null)).toBe('shared');
    expect(publishMode({ available: false, infra: null })).toBe('shared');
    expect(publishMode({ available: true, infra: null })).toBe('own');
  });

  it('an app that already has its own hosting keeps showing it', () => {
    expect(publishMode({ available: false, infra: {} as never })).toBe('own');
  });

  it('the server refuses own-hosting publish without keys, before touching the database', async () => {
    const sql = new Proxy(() => undefined, {
      apply() {
        throw new Error('database must not be used');
      },
      get() {
        throw new Error('database must not be used');
      },
    }) as unknown as Sql;

    const user = { id: 'u1', email: 'a@b.c', name: 'A', role: 'member' as const };

    await expect(requestPublish(sql, {}, user as never, 'p1', {})).rejects.toMatchObject({ status: 409 });
  });
});

describe('commit messages', () => {
  it('turn a request into a short message in the person’s words', () => {
    expect(commitMessageFrom('[Model: claude]\n\n[Provider: Anthropic]\n\nadd a dark mode switch please')).toBe(
      'Add a dark mode switch please',
    );
    expect(commitMessageFrom(`build ${'a very long request '.repeat(10)}`)).toHaveLength(72);
    expect(commitMessageFrom('<div>   </div>')).toBe('Update from Devr');
    expect(commitMessageFrom(null)).toBe('Update from Devr');
  });

  it('read text from stored messages', () => {
    expect(messageText({ parts: [{ type: 'text', text: 'hi' }, { type: 'file' }] })).toBe('hi\n');
    expect(messageText({ content: 'hello' })).toBe('hello');
  });
});

describe('withGithubDestination', () => {
  const base = infraConfig({ GITHUB_TOKEN: 't', RAILWAY_API_TOKEN: 'r', RAILWAY_WORKSPACE_ID: 'w' });
  const login = async () => 'someone';

  it('uses the token’s own account when the admin picked it', async () => {
    const config = await withGithubDestination(base, { ...DEFAULT_GITHUB_CONFIG, ownerKind: 'user', owner: '' }, login);
    expect(config).toMatchObject({ githubOwnerKind: 'user', githubOrg: 'someone' });
  });

  it('uses the organization the admin named', async () => {
    const config = await withGithubDestination(
      base,
      { ...DEFAULT_GITHUB_CONFIG, ownerKind: 'org', owner: 'acme' },
      login,
    );
    expect(config).toMatchObject({ githubOwnerKind: 'org', githubOrg: 'acme' });
  });

  it('keeps the key-based default when nothing was chosen', async () => {
    expect(await withGithubDestination(base, null, login)).toEqual(base);
  });
});
