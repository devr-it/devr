import { describe, expect, it } from 'vitest';
import {
  CATALOGUE_BUDGET_CHARS,
  HUB_SECTION_MAX_CHARS,
  MAX_AUTO_SKILLS,
  closeSkillNames,
  findSkill,
  parseSkillPicks,
  skillCatalogue,
  skillsHubSection,
  type SkillCandidate,
} from './skill-catalogue';

const skill = (id: string, name: string, description = '', tags: string[] = []): SkillCandidate => ({
  id,
  name,
  description,
  tags,
});

const LIBRARY = [
  skill('sec', 'Security baseline', 'Secure defaults for auth, data, secrets and input handling.', ['security']),
  skill('db', 'Database & data model', 'Clean relational schemas, migrations and seed data.', ['database']),
  skill('rtl', 'Arabic & RTL', 'Bilingual apps with correct right-to-left layout.', ['arabic', 'rtl']),
  skill('pony', 'ponytail-review', 'Review a change the way the ponytail pack does it.', ['github', 'review']),
];

/** A library of n skills with long descriptions. */
const large = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    skill(`s${index}`, `Skill number ${index}`, `Does thing ${index}. ${'Very long detail. '.repeat(40)}`, ['tag']),
  );

describe('skill catalogue for the routing model', () => {
  it('lists every skill with its number, description and tags', () => {
    const { text, listed } = skillCatalogue(LIBRARY);

    expect(listed.map((entry) => entry.id)).toEqual(['sec', 'db', 'rtl', 'pony']);
    expect(text.split('\n')[0]).toBe(
      '1. Security baseline: Secure defaults for auth, data, secrets and input handling. [security]',
    );
    expect(text).toContain('4. ponytail-review: Review a change the way the ponytail pack does it. [github, review]');
  });

  it('cuts long descriptions to one short line', () => {
    const { text } = skillCatalogue([skill('a', 'A', `Line one\nline two ${'x'.repeat(500)}`)]);

    expect(text).not.toContain('\n');
    expect(text.length).toBeLessThan(270);
    expect(text.endsWith('…')).toBe(true);
  });

  it('keeps every skill of a large library by shortening descriptions, within the budget', () => {
    const skills = large(300);
    const { text, listed } = skillCatalogue(skills);

    expect(listed).toHaveLength(300);
    expect(text.length).toBeLessThanOrEqual(CATALOGUE_BUDGET_CHARS);
    expect(text).toContain('300. Skill number 299');
  });

  it('falls back to names only, and past that leaves the last skills out', () => {
    const names = skillCatalogue(large(50), 1500);
    expect(names.listed).toHaveLength(50);
    expect(names.text).not.toContain('Does thing');

    const cut = skillCatalogue(large(500), 1000);
    expect(cut.text.length).toBeLessThanOrEqual(1000);
    expect(cut.listed.length).toBeGreaterThan(0);
    expect(cut.listed.length).toBeLessThan(500);
    expect(cut.text.split('\n')).toHaveLength(cut.listed.length);
  });
});

describe('reading the routing reply', () => {
  it('reads plain JSON numbers', () => {
    expect(parseSkillPicks('{"skills": [2, 1]}', LIBRARY)).toEqual(['db', 'sec']);
  });

  it('tolerates code fences, text around the JSON and numbers as strings', () => {
    const reply = 'Sure! Here you go:\n```json\n{ "skills": ["3", 4] }\n```\nThese fit best.';
    expect(parseSkillPicks(reply, LIBRARY)).toEqual(['rtl', 'pony']);
  });

  it('accepts skill names and a bare array', () => {
    expect(parseSkillPicks('{"skills": ["security baseline"]}', LIBRARY)).toEqual(['sec']);
    expect(parseSkillPicks('I pick [1, 3]', LIBRARY)).toEqual(['sec', 'rtl']);
  });

  it('skips braces in text before the answer', () => {
    expect(parseSkillPicks('Use {care}. {"note": "a } b", "skills": [1]}', LIBRARY)).toEqual(['sec']);
  });

  it('drops unknown numbers and repeats, and caps the picks', () => {
    expect(parseSkillPicks('{"skills": [9, 1, 1, 0, -2, 1.5]}', LIBRARY)).toEqual(['sec']);
    expect(parseSkillPicks('{"skills": [1, 2, 3, 4]}', LIBRARY, 2)).toEqual(['sec', 'db']);
    expect(MAX_AUTO_SKILLS).toBe(4);
  });

  it('treats an empty list as "none fit" and an unreadable reply as no answer', () => {
    expect(parseSkillPicks('{"skills": []}', LIBRARY)).toEqual([]);
    expect(parseSkillPicks('none of these apply', LIBRARY)).toBeNull();
    expect(parseSkillPicks('{"skills": "1"', LIBRARY)).toBeNull();
  });
});

describe('finding a skill by name', () => {
  it('matches the name ignoring case, spacing and quotes, or the id', () => {
    expect(findSkill(LIBRARY, 'SECURITY   baseline')?.id).toBe('sec');
    expect(findSkill(LIBRARY, '"Arabic & RTL"')?.id).toBe('rtl');
    expect(findSkill(LIBRARY, 'pony')?.id).toBe('pony');
    expect(findSkill(LIBRARY, 'Security')).toBeUndefined();
    expect(findSkill(LIBRARY, '  ')).toBeUndefined();
  });

  it('suggests close names for a near miss', () => {
    expect(closeSkillNames(LIBRARY, 'security')[0]).toBe('Security baseline');
    expect(closeSkillNames(LIBRARY, 'ponytail review')[0]).toBe('ponytail-review');
    expect(closeSkillNames(LIBRARY, 'zzzz')).toEqual([]);
  });
});

describe('Skills in your Hub prompt section', () => {
  it('lists every skill on one line and marks the loaded ones', () => {
    const section = skillsHubSection(LIBRARY, ['db']);

    expect(section).toContain('Skills in your Hub');
    expect(section).toContain('use_skill');
    expect(section).toContain(
      '- Database & data model: Clean relational schemas, migrations and seed data. (already loaded)',
    );
    expect(section).toContain('- Security baseline: Secure defaults for auth, data, secrets and input handling.');
    expect(section).not.toContain(
      'Security baseline: Secure defaults for auth, data, secrets and input handling. (already',
    );
    expect(section.indexOf('Database & data model')).toBeLessThan(section.indexOf('Security baseline'));
    expect(section).not.toContain('more:');
  });

  it('keeps one sentence of each description', () => {
    expect(skillsHubSection([skill('a', 'A', 'First sentence. Second sentence.')])).toContain('- A: First sentence.\n');
  });

  it('stays within its size bound and counts the skills left out', () => {
    const section = skillsHubSection(large(400), ['s399']);

    expect(section.length).toBeLessThanOrEqual(HUB_SECTION_MAX_CHARS);
    expect(section).toMatch(/…and \d+ more: call use_skill with a name\./);
    expect(section).toContain('Skill number 399: Does thing 399. (already loaded)');

    const shown = (section.match(/^- Skill number/gm) ?? []).length;
    const more = Number(section.match(/and (\d+) more/)?.[1]);
    expect(shown + more).toBe(400);
  });

  it('is empty without skills', () => {
    expect(skillsHubSection([])).toBe('');
  });
});
