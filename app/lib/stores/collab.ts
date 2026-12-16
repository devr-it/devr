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

export interface ProjectGrant {
  chatId: string;
  access: ProjectAccess;

  /** Who to ask for edit access, when the server said. */
  ownerName?: string;
}

/** The person's access to the project on screen; null for a new chat or one kept in this browser. */
export const projectAccess = atom<ProjectGrant | null>(null);

/*
 * Projects are also read ahead of time (hovering a sidebar row) and to be copied or renamed,
 * so what the server said about each is kept, and only the open one's goes into projectAccess.
 */
const grants = new Map<string, ProjectGrant>();

let openProject: string | undefined;

/** Notes the access the server reported for a project. */
export function rememberAccess(grant: ProjectGrant) {
  grants.set(grant.chatId, grant);

  if (grant.chatId === openProject) {
    projectAccess.set(grant);
  }
}

/** Follows the project on screen (useChatHistory calls this whenever it changes). */
export function showAccessFor(chatId: string | undefined) {
  openProject = chatId;
  projectAccess.set((chatId && grants.get(chatId)) || null);
}

/** Whether the person may change the open project; without a grant (a new chat, a local project) it is theirs. */
export function canEditProject(grant: Pick<ProjectGrant, 'access'> | null | undefined): boolean {
  return !grant || grant.access === 'owner' || grant.access === 'edit';
}

/** The same check for a project that may not be on screen yet. */
export function canEditProjectId(chatId: string): boolean {
  return canEditProject(grants.get(chatId));
}

/**
 * This page runs projects in shared Devr Sandboxes (set when one boots). Only people who can
 * edit a project may start or change its sandbox; in the in-browser runtime everyone has their own copy.
 */
export const sharedSandbox = atom(false);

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
