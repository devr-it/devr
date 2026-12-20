import type { Highlighter } from 'shiki';
import { describe, expect, it, vi } from 'vitest';
import { createHighlightService, plainHtml } from './highlight-core';

function fakeShiki(overrides: Partial<Record<keyof Highlighter, unknown>> = {}) {
  return {
    getLoadedLanguages: () => ['typescript'],
    getLoadedThemes: () => ['dark-plus'],
    loadLanguage: vi.fn(async () => undefined),
    loadTheme: vi.fn(async () => undefined),
    codeToHtml: vi.fn((code: string, options: { lang: string; theme: string }) => {
      return `<pre class="${options.theme}" data-lang="${options.lang}">${code}</pre>`;
    }),
    ...overrides,
  } as unknown as Highlighter;
}

describe('plainHtml', () => {
  it('escapes markup', () => {
    expect(plainHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      '<pre><code>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#039;y&#039;</code></pre>',
    );
  });
});

describe('createHighlightService', () => {
  it('highlights with the default theme and creates the highlighter once', async () => {
    const shiki = fakeShiki();
    const create = vi.fn(async () => shiki);
    const { answer } = createHighlightService(create);

    const [first, second] = await Promise.all([
      answer({ id: '1', code: 'a', language: 'typescript' }),
      answer({ id: '2', code: 'b', language: 'typescript' }),
    ]);

    expect(first).toEqual({ id: '1', html: '<pre class="dark-plus" data-lang="typescript">a</pre>' });
    expect(second.id).toBe('2');
    expect(create).toHaveBeenCalledOnce();
  });

  it('loads a language and theme it does not have yet', async () => {
    const shiki = fakeShiki();
    const { answer } = createHighlightService(async () => shiki);

    await answer({ id: '1', code: 'x', language: 'rust', theme: 'github-dark' });

    expect(shiki.loadLanguage).toHaveBeenCalledWith('rust');
    expect(shiki.loadTheme).toHaveBeenCalledWith('github-dark');
  });

  it('falls back to escaped plain code, without an error, when a language cannot load', async () => {
    const shiki = fakeShiki({ loadLanguage: vi.fn(async () => Promise.reject(new Error('unknown'))) });
    const { answer } = createHighlightService(async () => shiki);

    expect(await answer({ id: '1', code: '<b>', language: 'nope' as never })).toEqual({
      id: '1',
      html: '<pre><code>&lt;b&gt;</code></pre>',
    });
  });

  it('reports a failed start and tries again on the next request', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('no wasm')).mockResolvedValueOnce(fakeShiki());
    const { answer } = createHighlightService(create);

    expect(await answer({ id: '1', code: 'x', language: 'typescript' })).toEqual({
      id: '1',
      html: '<pre><code>x</code></pre>',
      error: 'no wasm',
    });
    expect((await answer({ id: '2', code: 'x', language: 'typescript' })).error).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('answers requests that were waiting when the start failed', async () => {
    let fail: (error: Error) => void = () => undefined;

    const create = vi.fn(() => new Promise<Highlighter>((_resolve, reject) => (fail = reject)));
    const { answer } = createHighlightService(create);

    const waiting = [answer({ id: '1', code: 'a', language: 'tsx' }), answer({ id: '2', code: 'b', language: 'tsx' })];
    fail(new Error('boom'));

    const responses = await Promise.all(waiting);
    expect(responses.map((response) => response.error)).toEqual(['boom', 'boom']);
  });
});
