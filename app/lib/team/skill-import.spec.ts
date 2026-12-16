import { describe, expect, it } from 'vitest';
import { humanizeName, parseFrontMatter, parseSkillMarkdown, skillsFromFiles, skillToMarkdown } from './skill-import';

const SKILL = `---
name: pdf-forms
description: >
  Fill and check PDF forms.
  Use when a user uploads a PDF.
tags:
  - pdf
  - Forms
---

# PDF forms

Read every field, then fill it from the data the user gives. Never guess values.
`;

describe('skill import', () => {
  it('reads YAML front matter: folded text, lists, inline lists, quotes', () => {
    const { data, body } = parseFrontMatter(SKILL);
    expect(data.name).toBe('pdf-forms');
    expect(data.description).toBe('Fill and check PDF forms. Use when a user uploads a PDF.');
    expect(data.tags).toEqual(['pdf', 'Forms']);
    expect(body.startsWith('\n# PDF forms')).toBe(true);
    expect(parseFrontMatter('---\ntags: [a, "b c"]\nname: \'X\'\n---\nbody').data).toEqual({
      tags: ['a', 'b c'],
      name: 'X',
    });
    expect(parseFrontMatter('no front matter').body).toBe('no front matter');
  });

  it('turns SKILL.md and plain markdown into skills', () => {
    expect(parseSkillMarkdown(SKILL, 'x')).toMatchObject({
      name: 'pdf-forms',
      description: 'Fill and check PDF forms. Use when a user uploads a PDF.',
      tags: ['pdf', 'forms'],
    });

    const plain = parseSkillMarkdown(
      '# Release notes\n\nWrite release notes for each version, grouped by type.',
      'notes.md',
    );
    expect(plain).toMatchObject({
      name: 'Release notes',
      description: 'Write release notes for each version, grouped by type.',
    });
    expect(parseSkillMarkdown('# Empty', 'empty.md')).toBeNull();
    expect(humanizeName('api_design-review.md')).toBe('Api design review');
  });

  it('groups a folder: one skill per SKILL.md with its references', () => {
    const skills = skillsFromFiles([
      { path: 'skills/pdf/SKILL.md', text: SKILL },
      { path: 'skills/pdf/reference/fields.md', text: '# Fields\n\nText, checkbox and signature fields.' },
      {
        path: 'skills/brand/SKILL.md',
        text: '---\nname: Brand voice\ndescription: Our tone\n---\nShort sentences. Plain words. No hype.',
      },
      { path: 'skills/brand/examples/good.md', text: 'Good example text here.' },
      { path: '__MACOSX/skills/pdf/._SKILL.md', text: 'junk' },
      { path: 'README.md', text: '# Readme\n\nThis is the readme of the collection.' },
    ]);

    expect(skills.map((skill) => skill.name)).toEqual(['pdf-forms', 'Brand voice']);
    expect(skills[0].instructions).toContain('## Reference: reference/fields.md');
    expect(skills[0].instructions).not.toContain('Good example');
    expect(skills[1].instructions).toContain('## Reference: examples/good.md');
  });

  it('without SKILL.md, every markdown file is a skill (README skipped)', () => {
    const skills = skillsFromFiles([
      { path: 'a/checkout-flow.md', text: 'Always show the total before the pay button, and confirm after paying.' },
      { path: 'README.md', text: '# Readme\n\nThis is the readme of the collection.' },
      { path: 'notes.txt', text: 'not markdown at all, ignored' },
    ]);
    expect(skills.map((skill) => skill.name)).toEqual(['Checkout flow']);
  });

  it('exports skills back to SKILL.md that imports the same', () => {
    const skill = {
      name: 'Brand voice: v2',
      description: 'Our tone',
      tags: ['brand'],
      instructions: 'Short sentences. Plain words. No hype.',
    };

    const markdown = skillToMarkdown(skill);
    expect(markdown.startsWith('---\nname: "Brand voice: v2"\n')).toBe(true);
    expect(parseSkillMarkdown(markdown, 'x')).toMatchObject({ ...skill, source: 'x' });
  });
});
