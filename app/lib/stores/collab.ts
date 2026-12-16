import { atom } from 'nanostores';

/*
 * Collaboration state for the open project: the caller's access level, the
 * revision each save is based on, a save conflict waiting for a decision, and
 * the teammates currently in the project.
 */

export type ProjectAccess = 'owner' | 'edit' | 'view' | 'none';

export interface SaveConflict {
  chatId: string;
  updatedBy: string;
  updatedAt: string | null;

  /** Saves the local version on top of the teammate's (their change is replaced). */
  keepMine: () => Promise<void>;
}

export interface PresentUser {
  id: string;
  name: string;
  generating: boolean;
}

/** Access to the project last loaded from the server, keyed by its chat id. */
export const projectAccess = atom<{ chatId: string; access: ProjectAccess } | null>(null);
export const saveConflict = atom<SaveConflict | null>(null);
export const presentUsers = atom<PresentUser[]>([]);

const revisions = new Map<string, number>();

export function rememberRevision(chatId: string | undefined, revision: unknown) {
  if (chatId && typeof revision === 'number') {
    revisions.set(chatId, revision);
  }
}

export function baseRevision(chatId: string) {
  return revisions.get(chatId);
}

/** Someone else is generating in this project right now. */
export function generatingTeammate() {
  return presentUsers.get().find((user) => user.generating) ?? null;
}
