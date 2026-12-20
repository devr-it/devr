import { describe, expect, it } from 'vitest';
import { codeloadUrl, FEATURED_PACKS, packLabel, parseSkillPackSource, withPackSource } from './skill-pack';

describe('parseSkillPackSource', () => {
  it('reads owner/repo, a branch after #, and github.com links', () => {
    expect(parseSkillPackSource('DietrichGebert/ponytail')).toEqual({
      owner: 'DietrichGebert',
      repo: 'ponytail',
      ref: null,
      path: '',
    });
    expect(parseSkillPackSource(' obra/superpowers#main ')).toEqual({
      owner: 'obra',
      repo: 'superpowers',
      ref: 'main',
      path: '',
    });
    expect(parseSkillPackSource('https://github.com/anthropics/skills.git')).toMatchObject({
      owner: 'anthropics',
      repo: 'skills',
      ref: null,
    });
    expect(parseSkillPackSource('github.com/a/b')).toMatchObject({ owner: 'a', repo: 'b' });
    expect(parseSkillPackSource('https://www.github.com/a/b?tab=readme')).toMatchObject({ owner: 'a', repo: 'b' });
  });

  it('reads a branch and folder from /tree/', () => {
    expect(parseSkillPackSource('https://github.com/a/b/tree/release-2/skills/pdf')).toEqual({
      owner: 'a',
      repo: 'b',
      ref: 'release-2',
      path: 'skills/pdf',
    });
    expect(parseSkillPackSource('a/b/tree/v1.2.0')).toEqual({ owner: 'a', repo: 'b', ref: 'v1.2.0', path: '' });
  });

  it('refuses other hosts, odd URLs and anything that could escape the path', () => {
    for (const bad of [
      '',
      'ponytail',
      'https://evil.com/a/b',
      'https://github.com.evil.com/a/b',
      'https://user:pass@github.com/a/b',
      'https://github.com:8443/a/b',
      'ftp://github.com/a/b',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://gist.github.com/a/b',
      'https://codeload.github.com/a/b/zip/main',
      'a/b/blob/main/SKILL.md',
      'a/b/tree/main/../x',
      'a/b/tree/main/%2e%2e/x',
      'a/b#../../x',
      'a/b#main//x',
      'a/b#/main',
      'a/b/tree/main#dev',
      '-a/b',
      'a--/b',
      'a/..',
      'a/.',
      `${'a'.repeat(40)}/b`,
      'a/b c',
      'a/<script>',
      '169.254.169.254/latest',
    ]) {
      expect(parseSkillPackSource(bad), bad).toBeNull();
    }
  });
});

describe('codeloadUrl', () => {
  it('always points at codeload.github.com, HEAD by default, with each part encoded', () => {
    expect(codeloadUrl({ owner: 'a', repo: 'b', ref: null, path: '' })).toBe(
      'https://codeload.github.com/a/b/zip/HEAD',
    );
    expect(codeloadUrl({ owner: 'a', repo: 'b.c', ref: 'feature/x', path: 'skills' })).toBe(
      'https://codeload.github.com/a/b.c/zip/feature/x',
    );
    expect(packLabel({ owner: 'a', repo: 'b', ref: 'dev', path: 'skills' })).toBe('a/b/skills (dev)');
  });
});

describe('withPackSource', () => {
  const skill = {
    name: 'Review',
    description: 'Reviews code.',
    instructions: 'x'.repeat(30),
    tags: ['code'],
    source: 's',
  };

  const source = { owner: 'DietrichGebert', repo: 'ponytail', ref: null, path: '' };

  it('adds where the skill came from, and the license file, to the description and tags', () => {
    const marked = withPackSource(skill, source, 'LICENSE');

    expect(marked.description).toBe('Reviews code. · From github.com/DietrichGebert/ponytail (LICENSE)');
    expect(marked.tags).toEqual(['code', 'github', 'ponytail']);
    expect(withPackSource(skill, source, null).description).toBe(
      'Reviews code. · From github.com/DietrichGebert/ponytail',
    );
  });

  it('stays inside the library limits', () => {
    const long = withPackSource(
      { ...skill, description: 'word '.repeat(80), tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      { ...source, repo: 'a-very-long-repository-name-indeed' },
      'LICENSE.md',
    );

    expect(long.description.length).toBeLessThanOrEqual(240);
    expect(long.description).toContain(
      'From github.com/DietrichGebert/a-very-long-repository-name-indeed (LICENSE.md)',
    );
    expect(long.tags).toHaveLength(8);
    expect(long.tags.every((tag) => tag.length <= 24)).toBe(true);
    expect(long.tags).toContain('github');
  });
});

describe('FEATURED_PACKS', () => {
  it('lists Ponytail first, each as a valid owner/repo', () => {
    expect(FEATURED_PACKS[0]).toMatchObject({ source: 'DietrichGebert/ponytail', license: 'MIT' });

    for (const pack of FEATURED_PACKS) {
      expect(parseSkillPackSource(pack.source), pack.source).not.toBeNull();
    }
  });
});
