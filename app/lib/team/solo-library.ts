import { MAX_PROJECT_SKILLS, SKILL_PROMPT_EACH, type LibraryItem, type LibrarySelection } from '~/lib/team/library';

/*
 * The Hub without a team workspace (solo mode). Skills and design systems
 * live in this browser; the built-in ones come from the server. A chat
 * request carries what the server needs to use them (see soloLibraryPayload):
 *   - the skill catalogue (name, description, tags) so the fast model can
 *     pick skills and the builder can load one with use_skill,
 *   - each own skill's instructions, clipped and within a total budget
 *     (built-ins are sent by id only: the server has their text),
 *   - the picked design system and the picked skill ids.
 * The server validates and bounds all of it again (solo-library.ts there).
 */

/** Built-in items have ids made from their seed key: "builtin:skill.security". */
export const BUILT_IN_PREFIX = 'builtin:';

export const SOLO_LIMITS = {
  /** Skills listed in one request (catalogue entries). */
  MAX_SKILLS: 300,

  /** One skill's instructions as sent: the prompt never uses more (SKILL_PROMPT_EACH). */
  SKILL_TEXT_MAX: SKILL_PROMPT_EACH,

  /** Every skill's instructions together, in characters. */
  TOTAL_TEXT_MAX: 400_000,

  /** A design system's guidelines as sent (the prompt uses at most 8,000). */
  DESIGN_TEXT_MAX: 20_000,

  /** Skills picked by hand for one request. */
  MAX_PICKED: MAX_PROJECT_SKILLS + 10,

  /** Length of an item id. */
  ID_MAX: 80,
} as const;

export const isBuiltInId = (id: string) => id.startsWith(BUILT_IN_PREFIX);

export interface SoloSkillEntry {
  id: string;
  name?: string;
  description?: string;
  tags?: string[];
  instructions?: string;
}

export interface SoloDesignEntry {
  id: string;
  name?: string;
  description?: string;
  instructions?: string;
  tokens?: LibraryItem['tokens'];
}

export interface SoloLibraryPayload {
  design: SoloDesignEntry | null;
  skills: SoloSkillEntry[];
  picked: string[];
}

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/**
 * What a chat request sends about the solo library: picked skills first so
 * their text always fits, then the rest while the text budget lasts. Own
 * skills past the budget are left out (the AI cannot load text it does not
 * have); built-ins always fit, since only their id is sent.
 */
export function soloLibraryPayload(items: LibraryItem[], selection: LibrarySelection): SoloLibraryPayload {
  const skills = items.filter((item) => item.kind === 'skill' && item.id.length <= SOLO_LIMITS.ID_MAX);
  const picked = new Set(selection.skillIds);
  const ordered = [...skills.filter((item) => picked.has(item.id)), ...skills.filter((item) => !picked.has(item.id))];

  let budget = SOLO_LIMITS.TOTAL_TEXT_MAX;

  const entries: SoloSkillEntry[] = [];

  for (const item of ordered) {
    if (entries.length >= SOLO_LIMITS.MAX_SKILLS) {
      break;
    }

    if (isBuiltInId(item.id)) {
      entries.push({ id: item.id });
      continue;
    }

    const instructions = clip(item.instructions.trim(), SOLO_LIMITS.SKILL_TEXT_MAX);

    if (!instructions || instructions.length > budget) {
      continue;
    }

    budget -= instructions.length;
    entries.push({
      id: item.id,
      name: clip(item.name, 60),
      description: clip(item.description, 240),
      tags: item.tags.slice(0, 8).map((tag) => clip(tag, 24)),
      instructions,
    });
  }

  const sent = new Set(entries.map((entry) => entry.id));
  const designItem = items.find((item) => item.kind === 'design' && item.id === selection.designId);

  let design: SoloDesignEntry | null = null;

  if (designItem && designItem.id.length <= SOLO_LIMITS.ID_MAX) {
    design = isBuiltInId(designItem.id)
      ? { id: designItem.id }
      : {
          id: designItem.id,
          name: clip(designItem.name, 60),
          description: clip(designItem.description, 240),
          instructions: clip(designItem.instructions, SOLO_LIMITS.DESIGN_TEXT_MAX),
          tokens: designItem.tokens,
        };
  }

  return {
    design,
    skills: entries,
    picked: selection.skillIds.filter((id) => sent.has(id)).slice(0, SOLO_LIMITS.MAX_PICKED),
  };
}
