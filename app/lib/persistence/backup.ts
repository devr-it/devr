import type { ChatHistoryItem } from './useChatHistory';
import { OLD_NAME } from '~/lib/common/old-name';

/*
 * Backups of what Devr keeps in this browser: chats and preferences.
 *
 * A backup never holds secrets. API keys and connection tokens stay where they
 * are, so a backup file can be shared or stored without leaking access.
 */

export const BACKUP_FORMAT = 'devr-backup';
export const BACKUP_VERSION = 1;

/** What backups made before the product was called Devr say. */
const OLD_BACKUP_FORMAT = `${OLD_NAME}-backup`;

/** Preferences kept in localStorage. Anything not listed is never read or written. */
export const PREFERENCE_STORAGE_KEYS = [
  'devr_theme',
  'devr_rail',
  'devr_chat_width',
  'devr_profile',
  'devr_voice_lang',
  'provider_settings',
  'tool_access_mode',
] as const;

/** Preferences kept in cookies (the server reads them too). */
export const PREFERENCE_COOKIES = ['providers', 'selectedProvider', 'selectedModel', 'agentMode'] as const;

/** Cookies that hold secrets: removed on request, never exported. */
export const SECRET_COOKIES = ['apiKeys'] as const;

export interface Preferences {
  storage: Record<string, string>;
  cookies: Record<string, string>;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  chats?: ChatHistoryItem[];
  preferences?: Preferences;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CookieJar {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  remove(name: string): void;
}

export function collectPreferences(storage: KeyValueStore, cookies: CookieJar): Preferences {
  const preferences: Preferences = { storage: {}, cookies: {} };

  for (const key of PREFERENCE_STORAGE_KEYS) {
    const value = storage.getItem(key);

    if (value !== null) {
      preferences.storage[key] = value;
    }
  }

  for (const name of PREFERENCE_COOKIES) {
    const value = cookies.get(name);

    if (value !== undefined) {
      preferences.cookies[name] = value;
    }
  }

  return preferences;
}

/** Writes the listed preferences; unknown keys in the file are ignored. Returns how many were applied. */
export function applyPreferences(preferences: Preferences, storage: KeyValueStore, cookies: CookieJar): number {
  let applied = 0;

  for (const key of PREFERENCE_STORAGE_KEYS) {
    const value = preferences.storage[key];

    if (typeof value === 'string') {
      storage.setItem(key, value);
      applied++;
    }
  }

  for (const name of PREFERENCE_COOKIES) {
    const value = preferences.cookies[name];

    if (typeof value === 'string') {
      cookies.set(name, value);
      applied++;
    }
  }

  return applied;
}

export function resetPreferences(storage: KeyValueStore, cookies: CookieJar) {
  PREFERENCE_STORAGE_KEYS.forEach((key) => storage.removeItem(key));
  PREFERENCE_COOKIES.forEach((name) => cookies.remove(name));
}

export function removeSecrets(cookies: CookieJar) {
  SECRET_COOKIES.forEach((name) => cookies.remove(name));
}

export function buildBackup(parts: { chats?: ChatHistoryItem[]; preferences?: Preferences }, now = new Date()): Backup {
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now.toISOString(), ...parts };
}

export function backupFileName(kind: 'chats' | 'settings', now = new Date()) {
  return `devr-${kind}-${now.toISOString().slice(0, 10)}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function asChat(value: unknown): ChatHistoryItem | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || !Array.isArray(value.messages)) {
    return null;
  }

  const timestamp =
    typeof value.timestamp === 'string' && !isNaN(Date.parse(value.timestamp)) ? value.timestamp : undefined;

  return {
    id: value.id,
    urlId: typeof value.urlId === 'string' ? value.urlId : undefined,
    description: typeof value.description === 'string' ? value.description : undefined,
    messages: value.messages as ChatHistoryItem['messages'],
    timestamp: timestamp ?? new Date().toISOString(),
    metadata: isRecord(value.metadata) ? (value.metadata as unknown as ChatHistoryItem['metadata']) : undefined,
  };
}

/**
 * Reads a backup file. Also accepts a bare `{ chats: [...] }` file, which is
 * what a chat export from the sidebar looks like.
 */
export function parseBackup(text: string): { chats: ChatHistoryItem[]; preferences?: Preferences; skipped: number } {
  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a Devr backup (it is not valid JSON).');
  }

  if (!isRecord(data)) {
    throw new Error('This file is not a Devr backup.');
  }

  if (data.format !== undefined && data.format !== BACKUP_FORMAT && data.format !== OLD_BACKUP_FORMAT) {
    throw new Error('This file is not a Devr backup.');
  }

  if (typeof data.version === 'number' && data.version > BACKUP_VERSION) {
    throw new Error('This backup was made by a newer version of Devr. Update Devr and try again.');
  }

  const rawChats = Array.isArray(data.chats) ? data.chats : [];
  const chats = rawChats.map(asChat).filter((chat): chat is ChatHistoryItem => chat !== null);

  const preferences = isRecord(data.preferences)
    ? { storage: stringRecord(data.preferences.storage), cookies: stringRecord(data.preferences.cookies) }
    : undefined;

  if (!chats.length && !preferences && !rawChats.length) {
    throw new Error('This backup has no chats or settings in it.');
  }

  return { chats, preferences, skipped: rawChats.length - chats.length };
}
