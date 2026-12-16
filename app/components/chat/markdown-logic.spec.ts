import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  codeLanguage,
  isExternalLink,
  isQuickAction,
  parseSelectedElement,
  quickActionIcon,
  quickActionText,
  readQuickAction,
  safeLinkTarget,
  splitStreamBlocks,
} from './markdown-logic';

describe('splitStreamBlocks', () => {
  it('keeps a single block live', () => {
    expect(splitStreamBlocks('hello')).toEqual({ settled: [], live: 'hello' });
    expect(splitStreamBlocks('')).toEqual({ settled: [], live: '' });
  });

  it('settles every block but the last', () => {
    expect(splitStreamBlocks('# Title\n\nFirst para\n\nSecond')).toEqual({
      settled: ['# Title', 'First para'],
      live: 'Second',
    });
  });

  it('never cuts inside a code fence, even one with blank lines', () => {
    const fenced = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
    expect(splitStreamBlocks(`intro\n\n${fenced}\n\nafter`)).toEqual({ settled: ['intro', fenced], live: 'after' });
  });

  it('keeps an unclosed fence together as the live block', () => {
    const open = '```\nline\n\nmore';
    expect(splitStreamBlocks(`intro\n\n${open}`)).toEqual({ settled: ['intro'], live: open });
  });

  it('closes a fence only with the same marker, at least as long', () => {
    const fenced = '````md\n```\n\ninner\n```\n````';
    expect(splitStreamBlocks(`${fenced}\n\nend`).settled).toEqual([fenced]);

    const tilde = '~~~\n```\n\nstill code\n~~~';
    expect(splitStreamBlocks(`${tilde}\n\nend`).settled).toEqual([tilde]);
  });

  it('keeps a <think> section whole', () => {
    const think = '<think>\nstep one\n\nstep two\n</think>';
    expect(splitStreamBlocks(`${think}\n\nAnswer`)).toEqual({ settled: [think], live: 'Answer' });
  });

  it('loses no text: blocks rejoined with blank lines give back the input', () => {
    const line = fc.stringMatching(/^[a-z`~# ]{1,12}$/).filter((text) => text.trim() !== '');
    const block = fc.array(line, { minLength: 1, maxLength: 3 }).map((lines) => lines.join('\n'));

    fc.assert(
      fc.property(fc.array(block, { minLength: 1, maxLength: 6 }), (blocks) => {
        const input = blocks.join('\n\n');
        const { settled, live } = splitStreamBlocks(input);

        expect([...settled, live].join('\n\n')).toBe(input);
      }),
    );
  });
});

describe('codeLanguage', () => {
  it('reads the language class, string or list', () => {
    expect(codeLanguage('language-tsx')).toBe('tsx');
    expect(codeLanguage(['hljs', 'language-c++'])).toBe('c++');
    expect(codeLanguage(undefined)).toBe('plaintext');
    expect(codeLanguage('no-language')).toBe('plaintext');
  });
});

describe('quick actions', () => {
  it('recognises the marker by data flag or class', () => {
    expect(isQuickAction({ dataDevrQuickAction: 'true' })).toBe(true);
    expect(isQuickAction({ className: ['__devrQuickAction__'] })).toBe(true);
    expect(isQuickAction({ className: 'other' })).toBe(false);
    expect(isQuickAction(undefined)).toBe(false);
  });

  it('reads camel-case or dashed data attributes', () => {
    expect(readQuickAction({ dataType: 'file', dataPath: 'src/a.ts' })).toEqual({
      kind: 'file',
      message: '',
      path: 'src/a.ts',
      href: '',
    });
    expect(readQuickAction({ 'data-type': 'message', 'data-message': 'hi' }).message).toBe('hi');
    expect(readQuickAction({ dataType: 'unknown' }).kind).toBeNull();
  });

  it('picks an icon per kind with a fallback', () => {
    expect(quickActionIcon('implement')).toBe('i-ph:hammer');
    expect(quickActionIcon(null)).toBe('i-ph:question');
  });

  it('tags the message with model and provider', () => {
    expect(quickActionText('m1', 'P', 'Do it')).toBe('[Model: m1]\n\n[Provider: P]\n\nDo it');
  });
});

describe('links', () => {
  it('allows web and mail links, resolving relative ones', () => {
    expect(safeLinkTarget('https://example.com/a', 'https://app.test')).toBe('https://example.com/a');
    expect(safeLinkTarget('/docs', 'https://app.test')).toBe('https://app.test/docs');
    expect(safeLinkTarget('mailto:a@b.c', 'https://app.test')).toBe('mailto:a@b.c');
  });

  it('refuses script and data URLs', () => {
    expect(safeLinkTarget('javascript:alert(1)', 'https://app.test')).toBeNull();
    expect(safeLinkTarget('data:text/html,<b>x</b>', 'https://app.test')).toBeNull();
  });

  it('treats in-page anchors as internal', () => {
    expect(isExternalLink('#section')).toBe(false);
    expect(isExternalLink(undefined)).toBe(false);
    expect(isExternalLink('https://example.com')).toBe(true);
  });
});

describe('parseSelectedElement', () => {
  const element = { tagName: 'BUTTON', className: 'btn', displayText: 'Buy', extra: 1 };

  it('reads plain or URI-encoded JSON', () => {
    const expected = { tagName: 'BUTTON', className: 'btn', displayText: 'Buy' };
    expect(parseSelectedElement(JSON.stringify(element))).toEqual(expected);
    expect(parseSelectedElement(encodeURIComponent(JSON.stringify(element)))).toEqual(expected);
  });

  it('returns null for missing or broken data', () => {
    expect(parseSelectedElement(undefined)).toBeNull();
    expect(parseSelectedElement('%E0%A4%A')).toBeNull();
    expect(parseSelectedElement('"just a string"')).toBeNull();
  });
});
