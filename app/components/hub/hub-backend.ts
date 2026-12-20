import {
  createSoloItem,
  deleteSoloItem,
  duplicateSoloItem,
  getSoloItem,
  importSoloSkills,
  listSoloItems,
  updateSoloItem,
} from '~/lib/persistence/storage/solo-library';
import { fetchSoloBuiltIns, loadSoloItems } from '~/lib/stores/library';
import type { LibraryItem } from '~/lib/team/library';
import { isBuiltInId } from '~/lib/team/solo-library';

/*
 * Where the Hub page keeps skills and design systems: the team library
 * (/api/hub, team mode) or this browser (solo mode, with the built-in items
 * from the server). The page calls the same operations either way.
 */

export interface HubImportResult {
  created: number;
  updated: number;
  skipped: { name: string; reason: string }[];
}

export interface HubSkillText {
  name: string;
  description: string;
  tags: string[];
  instructions: string;
}

export interface HubBackend {
  /** True when items are kept in this browser. */
  solo: boolean;
  list: () => Promise<LibraryItem[]>;

  /** The item in full (team lists cut long skills to a preview). */
  get: (item: Pick<LibraryItem, 'id'>) => Promise<LibraryItem>;
  save: (id: string | undefined, input: Record<string, unknown>) => Promise<LibraryItem>;
  duplicate: (item: LibraryItem) => Promise<unknown>;
  remove: (item: LibraryItem) => Promise<unknown>;
  setDefault: (item: LibraryItem) => Promise<unknown>;
  importSkills: (
    items: HubSkillText[],
    options: { visibility: 'team' | 'private'; replace: boolean },
  ) => Promise<HubImportResult>;
  exportSkills: () => Promise<HubSkillText[]>;
}

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/hub', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = (await response.json().catch(() => ({}))) as T & { error?: string };

  if (!response.ok) {
    throw new Error(data.error || 'Something went wrong.');
  }

  return data;
}

export const teamHubBackend: HubBackend = {
  solo: false,
  list: async () => {
    const response = await fetch('/api/hub');

    if (!response.ok) {
      throw new Error('Your skills and design systems could not be loaded.');
    }

    return ((await response.json()) as { items: LibraryItem[] }).items;
  },
  get: async ({ id }) => {
    const response = await fetch(`/api/hub?id=${encodeURIComponent(id)}`);
    const data = (await response.json().catch(() => null)) as { item?: LibraryItem; error?: string } | null;

    if (!response.ok || !data?.item) {
      throw new Error(data?.error ?? 'Could not open this item.');
    }

    return data.item;
  },
  save: async (id, item) =>
    (await post<{ item: LibraryItem }>(id ? { op: 'update', id, item } : { op: 'create', item })).item,
  duplicate: (item) => post({ op: 'duplicate', id: item.id }),
  remove: (item) => post({ op: 'delete', id: item.id }),
  setDefault: (item) => post({ op: 'set-default', id: item.id }),
  importSkills: (items, { visibility, replace }) =>
    post<HubImportResult>({
      op: 'import',
      visibility,
      replace,
      items: items.map(({ name, description, instructions, tags }) => ({ name, description, instructions, tags })),
    }),
  exportSkills: async () => {
    const response = await fetch('/api/hub?export=skills');

    if (!response.ok) {
      throw new Error('Export failed.');
    }

    return ((await response.json()) as { skills: HubSkillText[] }).skills;
  },
};

const toText = ({ name, description, tags, instructions }: LibraryItem): HubSkillText => ({
  name,
  description,
  tags,
  instructions,
});

export const soloHubBackend: HubBackend = {
  solo: true,
  list: async () => loadSoloItems((await fetchSoloBuiltIns()) ?? []),
  get: async ({ id }) => {
    const item = isBuiltInId(id)
      ? ((await fetchSoloBuiltIns()) ?? []).find((builtIn) => builtIn.id === id)
      : await getSoloItem(id);

    if (!item) {
      throw new Error('That item no longer exists.');
    }

    return item;
  },
  save: (id, input) => (id ? updateSoloItem(id, input) : createSoloItem(input)),
  duplicate: (item) => duplicateSoloItem(item),
  remove: (item) => {
    if (!item.canEdit) {
      return Promise.reject(new Error('Built-in items cannot be deleted. Duplicate one to make your own.'));
    }

    return deleteSoloItem(item.id);
  },
  setDefault: () => Promise.reject(new Error('There is no recommended design system without a team workspace.')),
  importSkills: async (items, { replace }) => {
    const builtIns = (await fetchSoloBuiltIns()) ?? [];

    return importSoloSkills(items, {
      replace,
      reservedNames: builtIns.filter((item) => item.kind === 'skill').map((item) => item.name),
    });
  },
  exportSkills: async () => {
    const own = (await listSoloItems()).filter((item) => item.kind === 'skill');
    const builtIns = ((await fetchSoloBuiltIns()) ?? []).filter((item) => item.kind === 'skill');

    return [...own, ...builtIns].sort((a, b) => a.name.localeCompare(b.name)).map(toText);
  },
};
