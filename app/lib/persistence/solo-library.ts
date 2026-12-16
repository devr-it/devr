import { libraryInputSchema, type LibraryItem } from '~/lib/team/library';

/*
 * Solo mode's own skills and design systems, kept in this browser.
 *
 * IndexedDB, in a small database of its own ("devrHub"), so the chat database
 * (db.ts) and its upgrades are never touched. Not localStorage: one imported
 * skill pack can hold hundreds of skills of up to 100,000 characters each,
 * well past localStorage's few megabytes, and IndexedDB does not block the page
 * while it reads and writes. Items have the team library's shape (LibraryItem)
 * and pass the same validation (libraryInputSchema) before they are saved.
 */

const DB_NAME = 'devrHub';
const DB_VERSION = 1;
const STORE = 'items';

export class SoloLibraryError extends Error {}

export interface SoloImportResult {
  created: number;
  updated: number;
  skipped: { name: string; reason: string }[];
}

const storageFailed = () => new SoloLibraryError('Storage failed.');

/** The open database, shared by every call until another tab asks to upgrade it. */
let database: Promise<IDBDatabase> | undefined;

function connect(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new SoloLibraryError('This browser cannot store skills (IndexedDB is unavailable).'));
  }

  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const opener = indexedDB.open(DB_NAME, DB_VERSION);

    opener.addEventListener('upgradeneeded', () => {
      const created = opener.result;

      if (!created.objectStoreNames.contains(STORE)) {
        created.createObjectStore(STORE, { keyPath: 'id' }).createIndex('kind', 'kind', { unique: false });
      }
    });

    opener.addEventListener('success', () => {
      const ready = opener.result;

      // Step aside for a tab that upgrades the schema; the next call reopens.
      ready.addEventListener('versionchange', () => {
        ready.close();
        database = undefined;
      });
      resolve(ready);
    });

    opener.addEventListener('error', () => {
      database = undefined;
      reject(new SoloLibraryError('Your skills could not be opened in this browser.'));
    });
  });

  return database;
}

/** Runs one read against the item store and resolves with its result. */
async function read<T>(query: (items: IDBObjectStore) => IDBRequest): Promise<T> {
  const items = (await connect()).transaction(STORE, 'readonly').objectStore(STORE);
  const pending = query(items);

  return new Promise<T>((resolve, reject) => {
    pending.addEventListener('success', () => resolve(pending.result as T));
    pending.addEventListener('error', () => reject(pending.error ?? storageFailed()));
  });
}

/** Applies changes in one read-write transaction and resolves once it has committed. */
async function write(change: (items: IDBObjectStore) => void): Promise<void> {
  const tx = (await connect()).transaction(STORE, 'readwrite');

  const committed = new Promise<void>((resolve, reject) => {
    const fail = () => reject(tx.error ?? storageFailed());

    tx.addEventListener('complete', () => resolve());
    tx.addEventListener('error', fail);
    tx.addEventListener('abort', fail);
  });

  change(tx.objectStore(STORE));

  return committed;
}

/** A random v4 UUID (crypto.randomUUID needs a secure context; getRandomValues does not). */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The first validation message, or the fallback when there is none. */
const firstIssue = (error: { issues: { message: string }[] }, fallback: string) => error.issues[0]?.message ?? fallback;

function parse(input: unknown) {
  const outcome = libraryInputSchema.safeParse(input);

  if (outcome.success) {
    return outcome.data;
  }

  throw new SoloLibraryError(firstIssue(outcome.error, 'Invalid item.'));
}

function toItem(data: ReturnType<typeof parse>, id: string): LibraryItem {
  return {
    id,
    kind: data.kind,
    name: data.name,
    description: data.description,
    icon: data.icon,
    instructions: data.instructions,
    tags: data.tags,
    tokens: data.kind === 'design' ? data.tokens : null,

    // Everything here is the person's own; "team" keeps cards free of an "Only me" badge.
    visibility: 'team',
    isDefault: false,
    builtIn: false,
    createdBy: null,
    createdById: null,
    updatedAt: new Date().toISOString(),
    canEdit: true,
  };
}

/** Every saved item, newest first. */
export async function listSoloItems(): Promise<LibraryItem[]> {
  const items = await read<LibraryItem[]>((all) => all.getAll());
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
}

export async function getSoloItem(id: string): Promise<LibraryItem | null> {
  return (await read<LibraryItem | undefined>((all) => all.get(id))) ?? null;
}

export async function createSoloItem(input: unknown): Promise<LibraryItem> {
  const item = toItem(parse(input), newId());
  await write((all) => all.add(item));

  return item;
}

export async function updateSoloItem(id: string, input: unknown): Promise<LibraryItem> {
  const existing = await getSoloItem(id);

  if (!existing) {
    throw new SoloLibraryError('That item no longer exists.');
  }

  const item = toItem(parse({ ...(input as object), kind: existing.kind }), id);
  await write((all) => all.put(item));

  return item;
}

/** A copy of any item (built-in ones too) as the person's own. */
export function duplicateSoloItem(source: LibraryItem): Promise<LibraryItem> {
  return createSoloItem({
    kind: source.kind,
    name: `${source.name} copy`.slice(0, 60),
    description: source.description,
    icon: source.icon,
    instructions: source.instructions,
    tags: source.tags,
    tokens: source.tokens,
  });
}

export async function deleteSoloItem(id: string): Promise<void> {
  await write((all) => all.delete(id));
}

/**
 * Adds skills in bulk, with the team import's rules: names are matched without
 * case; a match is replaced when replace is set, else skipped. Names in
 * reservedNames (the built-in skills) are never replaced.
 */
export async function importSoloSkills(
  items: { name?: unknown; description?: unknown; instructions?: unknown; tags?: unknown }[],
  options: { replace?: boolean; reservedNames?: string[] } = {},
): Promise<SoloImportResult> {
  const result: SoloImportResult = { created: 0, updated: 0, skipped: [] };

  const existing = new Map(
    (await listSoloItems())
      .filter((item) => item.kind === 'skill')
      .map((item) => [item.name.toLowerCase(), item] as const),
  );

  const reserved = new Set((options.reservedNames ?? []).map((name) => name.toLowerCase()));
  const seen = new Set<string>();
  const writes: LibraryItem[] = [];

  for (const candidate of items) {
    const name = typeof candidate.name === 'string' ? candidate.name : 'Untitled';

    const checked = libraryInputSchema.safeParse({
      kind: 'skill',
      name: candidate.name,
      description: typeof candidate.description === 'string' ? candidate.description.slice(0, 240) : '',
      instructions: candidate.instructions,
      tags: Array.isArray(candidate.tags) ? candidate.tags.slice(0, 8) : [],
      icon: '',
    });

    if (checked.error) {
      result.skipped.push({ name, reason: firstIssue(checked.error, 'Invalid skill') });
      continue;
    }

    const skill = checked.data;
    const key = skill.name.toLowerCase();

    if (seen.has(key)) {
      result.skipped.push({ name: skill.name, reason: 'Appears twice in this import' });
      continue;
    }

    seen.add(key);

    if (reserved.has(key)) {
      result.skipped.push({ name: skill.name, reason: 'A built-in skill has this name' });
      continue;
    }

    const match = existing.get(key);

    if (match && !options.replace) {
      result.skipped.push({ name: skill.name, reason: 'Already in the library' });
      continue;
    }

    writes.push(toItem({ ...skill, icon: match?.icon ?? '' }, match?.id ?? newId()));

    if (match) {
      result.updated++;
    } else {
      result.created++;
    }
  }

  if (writes.length) {
    await write((all) => writes.forEach((item) => all.put(item)));
  }

  return result;
}

/** Test hook: forget the open database (after replacing indexedDB). */
export function resetSoloLibraryForTests() {
  database = undefined;
}
