import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { escapeCodeHtml, isPlainLanguage, plainCodeHtml, streamingCodeHtml } from './code-block-html';

const unescape = (html: string) =>
  html
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

describe('escapeCodeHtml', () => {
  it('leaves no raw markup characters and round-trips', () => {
    fc.assert(
      fc.property(fc.string(), (code) => {
        const escaped = escapeCodeHtml(code);

        expect(escaped).not.toMatch(/[<>"']/);
        expect(unescape(escaped)).toBe(code);
      }),
    );
  });

  it('escapes a script tag', () => {
    expect(escapeCodeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  });
});

describe('isPlainLanguage', () => {
  it.each(['text', 'txt', 'plain', 'plaintext', 'ansi'])('%s is plain', (language) => {
    expect(isPlainLanguage(language)).toBe(true);
  });

  it.each(['ts', 'shell', 'html', ''])('%s is highlighted', (language) => {
    expect(isPlainLanguage(language)).toBe(false);
  });
});

describe('block html', () => {
  it('wraps escaped code in a pre for both fallbacks', () => {
    expect(plainCodeHtml('a<b')).toBe('<pre><code>a&lt;b</code></pre>');
    expect(streamingCodeHtml('a<b')).toMatch(/^<pre class="shiki" style="[^"]+"><code>a&lt;b<\/code><\/pre>$/);
  });
});
