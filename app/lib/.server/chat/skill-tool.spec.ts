import { describe, expect, it, vi } from 'vitest';
import { createSkillTools, USE_SKILL_TOOL } from './skill-tool';
import { SKILL_PROMPT_EACH } from '~/lib/team/library';
import type { SkillCandidate } from '~/lib/team/skill-catalogue';

const skills: SkillCandidate[] = [
  { id: 'sec', name: 'Security baseline', description: 'Secure defaults.', tags: ['security'] },
  { id: 'pony', name: 'ponytail-review', description: 'Imported review skill.', tags: ['github'] },
];

const TEXT: Record<string, string> = {
  sec: 'Validate every input.',
  pony: 'Review like the ponytail pack.',
  other: 'Someone else’s private skill.',
};

const loader = () => vi.fn(async (id: string) => (TEXT[id] ? { name: id, instructions: TEXT[id] } : null));

async function use(options: { skills: SkillCandidate[]; load: (id: string) => Promise<unknown> }, name: string) {
  const execute = createSkillTools(options as never)[USE_SKILL_TOOL].execute as unknown as (
    input: { name: string },
    callOptions: { toolCallId: string; messages: never[] },
  ) => Promise<Record<string, any>>;

  return execute({ name }, { toolCallId: '1', messages: [] });
}

describe('use_skill', () => {
  it('is offered only when the person has skills', () => {
    expect(createSkillTools({ skills: [], load: loader() })).toEqual({});
    expect(Object.keys(createSkillTools({ skills, load: loader() }))).toEqual(['use_skill']);
  });

  it('returns the full instructions of a skill named in any case, or by id', async () => {
    const load = loader();

    expect(await use({ skills, load }, 'security BASELINE')).toEqual({
      found: true,
      name: 'sec',
      instructions: 'Validate every input.',
    });
    expect(load).toHaveBeenCalledWith('sec');

    // Imported skill packs are ordinary skills.
    expect((await use({ skills, load }, 'pony')).instructions).toBe('Review like the ponytail pack.');
  });

  it('explains a missing skill and lists close names', async () => {
    const load = loader();
    const output = await use({ skills, load }, 'security');

    expect(output.isError).toBe(true);
    expect(output.closeNames).toEqual(['Security baseline']);
    expect(output.error).toContain('No skill named "security"');
    expect(output.error).toContain('Close names: Security baseline');
    expect(load).not.toHaveBeenCalled();
  });

  it('lists some skills when nothing is close', async () => {
    const output = await use({ skills, load: loader() }, 'zzzz');

    expect(output.isError).toBe(true);
    expect(output.error).toContain('Some skills you can load: Security baseline, ponytail-review.');
  });

  it('never loads a skill outside the person’s list', async () => {
    const load = loader();
    const output = await use({ skills, load }, 'other');

    expect(output.isError).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('refuses a skill the scoped load no longer returns', async () => {
    const output = await use({ skills, load: vi.fn(async () => null) }, 'Security baseline');

    expect(output.isError).toBe(true);
    expect(output.error).toContain('No skill named "Security baseline"');
    expect(output.closeNames).not.toContain('Security baseline');
  });

  it('says so when the skill cannot be loaded', async () => {
    const load = vi.fn(async () => {
      throw new Error('database down');
    });

    const output = await use({ skills, load }, 'Security baseline');

    expect(output).toMatchObject({ isError: true, found: true });
    expect(output.error).toContain('could not be loaded right now');
  });

  it('cuts a very long skill and says it was cut', async () => {
    const load = vi.fn(async () => ({ name: 'Security baseline', instructions: 'x'.repeat(SKILL_PROMPT_EACH + 500) }));
    const output = await use({ skills, load }, 'Security baseline');

    expect(output.truncated).toBe(true);
    expect(output.instructions.length).toBeLessThan(SKILL_PROMPT_EACH + 100);
  });
});
