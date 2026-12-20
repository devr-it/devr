import { z } from 'zod';
import { LIBRARY_SEEDS, type LibrarySeed } from '~/lib/.server/team/library-seeds';
import {
  designTokensSchema,
  MAX_PROJECT_SKILLS,
  renderDesignSystemPrompt,
  renderSkillsPrompt,
  type LibraryItem,
} from '~/lib/team/library';
import type { SkillCandidate } from '~/lib/team/skill-catalogue';
import { BUILT_IN_PREFIX, isBuiltInId, SOLO_LIMITS } from '~/lib/team/solo-library';

/*
 * The Hub's skills and design systems in solo mode (no team database): the
 * browser keeps them and sends what a chat request needs (soloLibraryPayload
 * on the client). Everything here is checked again and bounded: sizes, counts,
 * the design tokens (the logo SVG must be safe), and built-in items are always
 * taken from the server's own seeds by id, never from the text the browser sent.
 */

/** The built-in skills and design systems, as Hub items with "builtin:<seed key>" ids (read-only). */
export function soloBuiltInItems(): LibraryItem[] {
  return LIBRARY_SEEDS.map((seed) => ({
    id: `${BUILT_IN_PREFIX}${seed.seedKey}`,
    kind: seed.kind,
    name: seed.name,
    description: seed.description,
    icon: seed.icon,
    instructions: seed.instructions,
    tags: seed.tags,
    tokens: seed.tokens ?? null,
    visibility: 'team',
    isDefault: Boolean(seed.isDefault) && seed.kind === 'design',
    builtIn: true,
    createdBy: null,
    createdById: null,
    updatedAt: '',
    canEdit: false,
  }));
}

function builtInSeed(id: string, kind: LibrarySeed['kind']) {
  const key = id.slice(BUILT_IN_PREFIX.length);
  return LIBRARY_SEEDS.find((seed) => seed.seedKey === key && seed.kind === kind);
}

const idSchema = z.string().min(1).max(SOLO_LIMITS.ID_MAX);

const skillEntrySchema = z.object({
  id: idSchema,
  name: z.string().trim().max(60).optional(),
  description: z.string().max(240).optional(),
  tags: z.array(z.string().max(24)).max(8).optional(),
  instructions: z.string().max(SOLO_LIMITS.SKILL_TEXT_MAX).optional(),
});

const designEntrySchema = z.object({
  id: idSchema,
  name: z.string().trim().max(60).optional(),
  description: z.string().max(240).optional(),
  instructions: z.string().max(SOLO_LIMITS.DESIGN_TEXT_MAX).optional(),
  tokens: designTokensSchema.nullable().optional(),
});

/** The soloLibrary field of a chat request. */
export const soloLibrarySchema = z
  .object({
    design: designEntrySchema.nullable().optional(),
    skills: z.array(skillEntrySchema).max(SOLO_LIMITS.MAX_SKILLS).default([]),
    picked: z.array(idSchema).max(SOLO_LIMITS.MAX_PICKED).default([]),
  })
  .superRefine((value, ctx) => {
    const total = value.skills.reduce((sum, skill) => sum + (skill.instructions?.length ?? 0), 0);

    if (total > SOLO_LIMITS.TOTAL_TEXT_MAX) {
      ctx.addIssue({ code: 'custom', message: 'The skills sent are too long together', path: ['skills'] });
    }
  });

type SkillText = { name: string; instructions: string };

export interface SoloLibrary {
  /** Every skill usable in this request: the routing catalogue and the use_skill list. */
  candidates: SkillCandidate[];

  /** Skills the person picked by hand (only ids that are among the candidates). */
  pickedIds: string[];

  /** The picked design system, ready to render. */
  design: Pick<LibraryItem, 'name' | 'description' | 'instructions' | 'tokens'> | null;

  /** One skill's instructions for use_skill and the prompt; null when it was not sent. */
  load: (id: string) => Promise<SkillText | null>;
}

/**
 * Reads the browser's solo library for one request; null when there is none or
 * it is malformed (the chat then goes on without it, as with no skills).
 */
export function readSoloLibrary(raw: unknown): SoloLibrary | null {
  if (raw === undefined || raw === null) {
    return null;
  }

  const parsed = soloLibrarySchema.safeParse(raw);

  if (!parsed.success) {
    return null;
  }

  const texts = new Map<string, SkillText>();
  const candidates: SkillCandidate[] = [];

  for (const entry of parsed.data.skills) {
    if (texts.has(entry.id)) {
      continue;
    }

    let skill: SkillCandidate & SkillText;

    if (isBuiltInId(entry.id)) {
      const seed = builtInSeed(entry.id, 'skill');

      if (!seed) {
        continue;
      }

      skill = {
        id: entry.id,
        name: seed.name,
        description: seed.description,
        tags: seed.tags,
        instructions: seed.instructions,
      };
    } else {
      const name = entry.name?.trim();
      const instructions = entry.instructions?.trim();

      if (!name || !instructions) {
        continue;
      }

      skill = { id: entry.id, name, description: entry.description ?? '', tags: entry.tags ?? [], instructions };
    }

    texts.set(skill.id, { name: skill.name, instructions: skill.instructions });
    candidates.push({ id: skill.id, name: skill.name, description: skill.description, tags: skill.tags });
  }

  let design: SoloLibrary['design'] = null;

  const designEntry = parsed.data.design;

  if (designEntry && isBuiltInId(designEntry.id)) {
    const seed = builtInSeed(designEntry.id, 'design');
    design = seed?.tokens
      ? { name: seed.name, description: seed.description, instructions: seed.instructions, tokens: seed.tokens }
      : null;
  } else if (designEntry?.name && designEntry.tokens) {
    design = {
      name: designEntry.name,
      description: designEntry.description ?? '',
      instructions: designEntry.instructions ?? '',
      tokens: designEntry.tokens,
    };
  }

  return {
    candidates,
    pickedIds: [...new Set(parsed.data.picked)].filter((id) => texts.has(id)),
    design,
    load: async (id) => texts.get(id) ?? null,
  };
}

/** The system-prompt section for the picked design system and the picked and automatic skills; undefined when none. */
export async function soloLibraryPrompt(library: SoloLibrary, autoSkillIds: string[]): Promise<string | undefined> {
  const ids = [...new Set([...library.pickedIds, ...autoSkillIds])].slice(0, MAX_PROJECT_SKILLS + 4);

  const skills = (await Promise.all(ids.map((id) => library.load(id)))).filter((skill): skill is SkillText =>
    Boolean(skill),
  );

  const text = [library.design ? renderDesignSystemPrompt(library.design) : '', renderSkillsPrompt(skills)]
    .filter(Boolean)
    .join('\n\n');

  return text || undefined;
}
