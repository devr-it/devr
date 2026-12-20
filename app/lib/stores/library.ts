import { atom } from 'nanostores';
import { listSoloItems } from '~/lib/persistence/storage/solo-library';
import { MAX_PROJECT_SKILLS, type LibraryItem, type LibrarySelection } from '~/lib/team/library';
import { soloLibraryPayload } from '~/lib/team/solo-library';

/*
 * Client state for the Hub's skills and design systems (team library tables).
 *   projectSelection: the design system and skills saved on the current project
 *                     (designId null = none: the user describes the look). For a chat that has not been
 *                     saved yet it is kept here and saved once the project exists.
 *   summons:          one-off picks for the next message only ("@Midnight Fintech").
 *   librarySolo:      no team workspace: the built-in items come from the server, the person's
 *                     own from this browser (persistence/solo-library.ts), and the selection per
 *                     chat is kept in localStorage. Chat requests carry them (libraryForRequest).
 */

export const libraryItems = atom<LibraryItem[] | null>(null);
export const libraryIsAdmin = atom(false);
export const projectSelection = atom<LibrarySelection>({ designId: null, skillIds: [] });
export const projectSelectionDirty = atom(false);
export const summons = atom<{ designId: string | null; skillIds: string[] }>({ designId: null, skillIds: [] });
export const librarySolo = atom(false);

/* ---------- solo mode ---------- */

const SOLO_SELECTION_KEY = 'devr_hub_selection';
const SOLO_SELECTION_MAX = 300;

let builtIns: Promise<LibraryItem[] | null> | null = null;

/** The built-in items of a solo server (null in team mode or when the server cannot be reached). */
export function fetchSoloBuiltIns(): Promise<LibraryItem[] | null> {
  builtIns ??= fetch('/api/hub?solo=1')
    .then(async (response) => {
      const data = response.ok ? ((await response.json()) as { solo?: boolean; items?: LibraryItem[] }) : null;
      return data?.solo && Array.isArray(data.items) ? data.items : null;
    })
    .catch(() => null)
    .then((items) => {
      if (!items) {
        builtIns = null;
      }

      return items;
    });

  return builtIns;
}

/** Finds out whether this server keeps the Hub in the browser (solo mode) and remembers it. */
export async function detectSoloLibrary(): Promise<boolean> {
  const items = await fetchSoloBuiltIns();

  if (items) {
    librarySolo.set(true);
  }

  return Boolean(items);
}

/** Built-in and own items in the team order: the recommended design, then own items (newest first), then built-ins. */
export async function loadSoloItems(builtInItems: LibraryItem[]): Promise<LibraryItem[]> {
  let own: LibraryItem[] = [];

  try {
    own = await listSoloItems();
  } catch (error) {
    console.error('Could not read the Hub items saved in this browser:', error);
  }

  const order = (item: LibraryItem) => (item.isDefault ? 0 : item.builtIn ? 2 : 1);

  return [...own, ...builtInItems]
    .map((item, index) => ({ item, index }))
    .sort((a, b) => order(a.item) - order(b.item) || a.index - b.index)
    .map(({ item }) => item);
}

function readSoloSelections(): Record<string, LibrarySelection> {
  try {
    const raw = JSON.parse(localStorage.getItem(SOLO_SELECTION_KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, LibrarySelection>) : {};
  } catch {
    return {};
  }
}

function soloSelection(projectKey: string | null | undefined): LibrarySelection {
  const saved = projectKey ? readSoloSelections()[projectKey] : undefined;

  return {
    designId: typeof saved?.designId === 'string' ? saved.designId : null,
    skillIds: Array.isArray(saved?.skillIds)
      ? saved.skillIds.filter((id): id is string => typeof id === 'string').slice(0, MAX_PROJECT_SKILLS)
      : [],
  };
}

function saveSoloSelection(projectKey: string, selection: LibrarySelection) {
  const all = readSoloSelections();
  delete all[projectKey];

  if (selection.designId || selection.skillIds.length) {
    all[projectKey] = selection;
  }

  // Newest last: past the limit the oldest chats' picks are forgotten.
  const entries = Object.entries(all).slice(-SOLO_SELECTION_MAX);

  try {
    localStorage.setItem(SOLO_SELECTION_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (error) {
    console.error('Could not save the Hub picks for this chat:', error);
  }
}

let loadedFor: string | null | undefined;

export async function loadLibrary(projectKey?: string | null, { force = false } = {}) {
  if (!force && loadedFor === (projectKey ?? null) && libraryItems.get()) {
    return;
  }

  loadedFor = projectKey ?? null;

  const response = await fetch(`/api/hub${projectKey ? `?project=${encodeURIComponent(projectKey)}` : ''}`);

  if (!response.ok) {
    return;
  }

  const data = (await response.json()) as {
    items: LibraryItem[];
    isAdmin: boolean;
    selection?: LibrarySelection;
    solo?: boolean;
  };

  if (data.solo) {
    librarySolo.set(true);
    builtIns = Promise.resolve(data.items);
    libraryItems.set(await loadSoloItems(data.items));
    libraryIsAdmin.set(false);

    if (!projectSelectionDirty.get()) {
      projectSelection.set(soloSelection(projectKey));
    }

    return;
  }

  libraryItems.set(data.items);
  libraryIsAdmin.set(data.isAdmin);

  if (data.selection && !projectSelectionDirty.get()) {
    projectSelection.set(data.selection);
  }
}

export async function saveProjectSelection(projectKey: string | undefined, selection: LibrarySelection) {
  projectSelection.set(selection);

  if (!projectKey) {
    projectSelectionDirty.set(true);
    return;
  }

  if (librarySolo.get()) {
    saveSoloSelection(projectKey, selection);
    projectSelectionDirty.set(false);

    return;
  }

  const response = await fetch('/api/hub', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'select', project: projectKey, selection }),
  });

  if (response.ok) {
    projectSelectionDirty.set(false);
  } else {
    // The project row may not exist yet (first message still saving): retry when it does.
    projectSelectionDirty.set(true);
  }
}

export function resetProjectSelection() {
  projectSelection.set({ designId: null, skillIds: [] });
  projectSelectionDirty.set(false);
  summons.set({ designId: null, skillIds: [] });
}

export function summon(item: Pick<LibraryItem, 'id' | 'kind'>) {
  const current = summons.get();

  if (item.kind === 'design') {
    summons.set({ ...current, designId: item.id });
  } else if (!current.skillIds.includes(item.id)) {
    summons.set({ ...current, skillIds: [...current.skillIds, item.id] });
  }
}

export function dismissSummon(id: string) {
  const current = summons.get();
  summons.set({
    designId: current.designId === id ? null : current.designId,
    skillIds: current.skillIds.filter((skillId) => skillId !== id),
  });
}

/**
 * What the next chat request uses: a summoned design system replaces the
 * project's for this message; summoned skills are added to the project's.
 * Summons are consumed.
 */
export function takeLibrarySelection(): LibrarySelection {
  const project = projectSelection.get();
  const once = summons.get();

  if (once.designId || once.skillIds.length) {
    summons.set({ designId: null, skillIds: [] });
  }

  return {
    designId: once.designId ?? project.designId,
    skillIds: [...new Set([...project.skillIds, ...once.skillIds])].slice(0, MAX_PROJECT_SKILLS + 10),
  };
}

export function effectiveDesign(items: LibraryItem[] | null, designId: string | null) {
  return items?.find((item) => item.id === designId && item.kind === 'design') ?? null;
}

/**
 * The Hub part of a chat request. Team mode: the selection (the server loads
 * the items by id). Solo mode: the items themselves with the picks, bounded
 * (soloLibraryPayload). Summons are consumed either way.
 */
export function libraryForRequest(team: boolean): { library?: LibrarySelection; soloLibrary?: unknown } {
  if (librarySolo.get()) {
    const selection = takeLibrarySelection();
    const items = libraryItems.get();

    return { soloLibrary: items ? soloLibraryPayload(items, selection) : undefined };
  }

  return team ? { library: takeLibrarySelection() } : {};
}
