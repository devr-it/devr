import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOKENS,
  designTokensSchema,
  googleFontsHref,
  libraryInputSchema,
  renderDesignSystemPrompt,
  renderSkillsPrompt,
} from './library';
import { LIBRARY_SEEDS } from '~/lib/.server/team/library-seeds';

describe('library items', () => {
  it('ships valid built-in design systems and skills with unique keys', () => {
    const keys = new Set(LIBRARY_SEEDS.map((seed) => seed.seedKey));
    expect(keys.size).toBe(LIBRARY_SEEDS.length);
    expect(LIBRARY_SEEDS.filter((seed) => seed.isDefault)).toHaveLength(1);

    for (const seed of LIBRARY_SEEDS) {
      const parsed = libraryInputSchema.safeParse({ ...seed, tokens: seed.tokens ?? null });
      expect(parsed.success, seed.name).toBe(true);
    }
  });

  it('requires tokens for designs and real instructions for skills', () => {
    expect(libraryInputSchema.safeParse({ kind: 'design', name: 'X' }).success).toBe(false);
    expect(libraryInputSchema.safeParse({ kind: 'skill', name: 'X', instructions: 'short' }).success).toBe(false);
    expect(designTokensSchema.safeParse({ ...DEFAULT_TOKENS, radius: 99 }).success).toBe(false);
    expect(
      designTokensSchema.safeParse({ ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, primary: 'red' } }).success,
    ).toBe(false);
  });

  it('renders a design system as tokens plus guidelines', () => {
    const text = renderDesignSystemPrompt({
      name: 'Night "ops"',
      description: 'Dark ops UI',
      instructions: '- Tables first',
      tokens: { ...DEFAULT_TOKENS, fonts: { heading: 'Manrope', body: 'Inter' } },
    });

    expect(text).toContain(`<design_system name="Night 'ops'">`);
    expect(text).toContain('--color-primary-text: #FFFFFF;');
    expect(text).toContain('fonts.googleapis.com/css2?family=Manrope');
    expect(text).toContain('- Tables first');
  });

  it('renders skills and skips empty lists', () => {
    expect(renderSkillsPrompt([])).toBe('');
    expect(renderSkillsPrompt([{ name: 'Testing', instructions: 'Use Vitest.' }])).toMatch(
      /<team_skills>[\s\S]*<skill name="Testing">\nUse Vitest\.\n<\/skill>/,
    );
  });

  it('loads no web fonts for the system stack', () => {
    expect(googleFontsHref(DEFAULT_TOKENS)).toBeNull();
  });
});

describe('design tokens v2: dark palette and logo', () => {
  it('accepts a safe SVG logo and rejects scripts, handlers and external references', async () => {
    const { cleanSvg, isSafeSvg } = await import('./library');

    const logo =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#111"/></svg>';

    expect(cleanSvg(`<?xml version="1.0"?>\n<!-- made in a tool -->\n${logo}`)).toBe(logo);
    expect(isSafeSvg('<svg><script>alert(1)</script></svg>')).toBe(false);
    expect(isSafeSvg('<svg onload="alert(1)"></svg>')).toBe(false);
    expect(isSafeSvg('<svg><image href="https://evil.example/x.png"/></svg>')).toBe(false);
    expect(isSafeSvg('<svg><a href="javascript:alert(1)">x</a></svg>')).toBe(false);
    expect(isSafeSvg('<svg><style>.a{fill:#111}</style><path class="a" d="M0 0h1v1z"/></svg>')).toBe(true);
    expect(isSafeSvg('<svg><style>@import url(//evil.example/x.css)</style></svg>')).toBe(false);
    expect(isSafeSvg('<svg><use href="#mark"/><path fill="url(#g)" d="M0 0"/></svg>')).toBe(true);
    expect(isSafeSvg('<svg><use href="other.svg#mark"/></svg>')).toBe(false);
  });

  it('renders the dark palette and the logo into the prompt', async () => {
    const { renderDesignSystemPrompt, DEFAULT_TOKENS: base } = await import('./library');

    const prompt = renderDesignSystemPrompt({
      name: 'Ink',
      description: '',
      instructions: '',
      tokens: {
        ...base,
        mode: 'both',
        dark: { ...base.colors, background: '#0A0A0A', text: '#FAFAFA' },
        logoSvg: '<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
      },
    });

    expect(prompt).toContain('[data-theme="dark"]');
    expect(prompt).toContain('--color-background: #0A0A0A;');
    expect(prompt).toContain('public/brand/logo.svg');
  });
});
