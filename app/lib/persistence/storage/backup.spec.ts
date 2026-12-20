import { describe, expect, it } from 'vitest';
import {
  BACKUP_FORMAT,
  applyPreferences,
  backupFileName,
  buildBackup,
  collectPreferences,
  parseBackup,
  removeSecrets,
  resetPreferences,
  type CookieJar,
  type KeyValueStore,
} from './backup';
import { OLD_NAME } from '~/lib/common/old-name';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };

  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

function memoryCookies(initial: Record<string, string> = {}): CookieJar & { data: Record<string, string> } {
  const data = { ...initial };

  return {
    data,
    get: (name) => data[name],
    set: (name, value) => {
      data[name] = value;
    },
    remove: (name) => {
      delete data[name];
    },
  };
}

const chat = {
  id: '7',
  urlId: 'crm',
  description: 'CRM',
  messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build a CRM' }] }],
  timestamp: '2026-12-01T10:00:00.000Z',
};

describe('preferences', () => {
  it('collects only listed preferences and never secrets', () => {
    const storage = memoryStore({ devr_theme: 'dark', github_connection: '{"token":"x"}', other: '1' });
    const cookies = memoryCookies({ selectedModel: 'auto', apiKeys: '{"OpenAI":"secret"}', session: 's' });

    expect(collectPreferences(storage, cookies)).toEqual({
      storage: { devr_theme: 'dark' },
      cookies: { selectedModel: 'auto' },
    });
  });

  it('applies only listed preferences from a file', () => {
    const storage = memoryStore();
    const cookies = memoryCookies();

    const applied = applyPreferences(
      {
        storage: { devr_rail: 'collapsed', github_connection: 'stolen' },
        cookies: { agentMode: 'true', apiKeys: 'x' },
      },
      storage,
      cookies,
    );

    expect(applied).toBe(2);
    expect(storage.data).toEqual({ devr_rail: 'collapsed' });
    expect(cookies.data).toEqual({ agentMode: 'true' });
  });

  it('resets preferences without touching keys, and removes keys on their own', () => {
    const storage = memoryStore({ devr_theme: 'dark', keep: '1' });
    const cookies = memoryCookies({ selectedProvider: 'OpenAI', apiKeys: 'k' });

    resetPreferences(storage, cookies);
    expect(storage.data).toEqual({ keep: '1' });
    expect(cookies.data).toEqual({ apiKeys: 'k' });

    removeSecrets(cookies);
    expect(cookies.data).toEqual({});
  });
});

describe('backup files', () => {
  it('round-trips chats and preferences', () => {
    const backup = buildBackup(
      { chats: [chat as never], preferences: { storage: { devr_theme: 'light' }, cookies: {} } },
      new Date('2026-12-15T00:00:00Z'),
    );

    expect(backup).toMatchObject({ format: BACKUP_FORMAT, version: 1, exportedAt: '2026-12-15T00:00:00.000Z' });

    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.chats).toEqual([{ ...chat, metadata: undefined }]);
    expect(parsed.preferences).toEqual({ storage: { devr_theme: 'light' }, cookies: {} });
    expect(parsed.skipped).toBe(0);
  });

  it('accepts a bare chat list and skips damaged chats', () => {
    const parsed = parseBackup(JSON.stringify({ chats: [chat, { id: '', messages: [] }, { id: '9' }] }));

    expect(parsed.chats.map((item) => item.id)).toEqual(['7']);
    expect(parsed.skipped).toBe(2);
  });

  it('fills in a missing or broken timestamp', () => {
    const parsed = parseBackup(JSON.stringify({ chats: [{ ...chat, timestamp: 'yesterday' }] }));
    expect(Date.parse(parsed.chats[0].timestamp)).not.toBeNaN();
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['[]', 'not a Devr backup'],
    ['{"format":"something-else","chats":[]}', 'not a Devr backup'],
    [`{"format":"${BACKUP_FORMAT}","version":99}`, 'newer version of Devr'],
    ['{}', 'no chats or settings'],
  ])('explains why %s cannot be restored', (text, message) => {
    expect(() => parseBackup(text)).toThrow(message);
  });

  it('names files by kind and date', () => {
    expect(backupFileName('chats', new Date('2026-12-15T12:00:00Z'))).toBe('devr-chats-2026-12-15.json');
  });

  it('reads a backup made under the product’s previous name, and no other format', () => {
    const chat = { id: '1', messages: [], timestamp: '2025-01-01T00:00:00.000Z' };
    const backup = (format: string) => JSON.stringify({ format, version: 1, chats: [chat] });

    expect(parseBackup(backup(`${OLD_NAME}-backup`)).chats).toHaveLength(1);
    expect(() => parseBackup(backup('other-backup'))).toThrow('not a Devr backup');
  });
});
