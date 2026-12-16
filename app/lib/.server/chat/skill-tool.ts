import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { SKILL_PROMPT_EACH } from '~/lib/team/library';
import { closeSkillNames, findSkill, type SkillCandidate } from '~/lib/team/skill-catalogue';
import { createScopedLogger } from '~/utils/logger';

/*
 * use_skill: the builder loads a team skill's full instructions while it
 * works, whenever a skill listed in "Skills in your Hub" fits. It runs on the
 * server and only sees the skills the person may use: the list comes from
 * listSkillCandidates and the text is loaded again with the same scope.
 */

const logger = createScopedLogger('use-skill');

export const USE_SKILL_TOOL = 'use_skill';

export interface SkillToolOptions {
  /** The skills this person may use (team and their own private ones). */
  skills: SkillCandidate[];

  /** Loads one skill's instructions within the person's scope; null when they may not use it. */
  load: (id: string) => Promise<{ name: string; instructions: string } | null>;
}

function notFound(skills: SkillCandidate[], name: string) {
  const close = closeSkillNames(skills, name);

  const hint = close.length
    ? `Close names: ${close.join(', ')}.`
    : `Some skills you can load: ${skills
        .slice(0, 8)
        .map((skill) => skill.name)
        .join(', ')}.`;

  return {
    isError: true,
    found: false,
    closeNames: close,
    error: `No skill named "${name}" in your Hub. ${hint} Call use_skill again with an exact name, or carry on without it.`,
  };
}

/** The use_skill tool, or no tools when the person has no skills. */
export function createSkillTools({ skills, load }: SkillToolOptions): ToolSet {
  if (skills.length === 0) {
    return {};
  }

  return {
    [USE_SKILL_TOOL]: tool({
      description:
        'Load the full instructions of a team skill listed in "Skills in your Hub", by its name. Call it before doing the work the skill covers, then follow its instructions. Read-only: it changes nothing in the project.',
      inputSchema: z.object({
        name: z.string().min(1).max(200).describe('The skill name exactly as listed in Skills in your Hub.'),
      }),
      execute: async ({ name }) => {
        const skill = findSkill(skills, name);

        if (!skill) {
          return notFound(skills, name);
        }

        let loaded: { name: string; instructions: string } | null;

        try {
          loaded = await load(skill.id);
        } catch (error) {
          logger.warn('Could not load a skill', error instanceof Error ? error.message : error);

          return {
            isError: true,
            found: true,
            error: `The skill "${skill.name}" could not be loaded right now. Carry on without it.`,
          };
        }

        if (!loaded) {
          return notFound(
            skills.filter((other) => other.id !== skill.id),
            name,
          );
        }

        const instructions = loaded.instructions.trim();
        const truncated = instructions.length > SKILL_PROMPT_EACH;

        return {
          found: true,
          name: loaded.name,
          instructions: truncated
            ? `${instructions.slice(0, SKILL_PROMPT_EACH)}\n…(cut here: the skill is longer)`
            : instructions,
          ...(truncated ? { truncated: true } : {}),
        };
      },
    }),
  };
}
