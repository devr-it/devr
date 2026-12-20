import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clipText,
  decodeHtmlEntities,
  fragmentText,
  looksLikeNoResults,
  looksLikeSearchChallenge,
  pageDescription,
  pageReadableText,
  pageTitle,
  searchHits,
  unwrapSearchHref,
} from './webPageText';

describe('entities', () => {
  it('decodes common named and every numeric entity', () => {
    expect(decodeHtmlEntities('Tom &amp; Jerry &lt;3 &quot;hi&quot; &#39;x&#x27; &#128512; a&nbsp;b')).toBe(
      'Tom & Jerry <3 "hi" \'x\' \u{1F600} a b',
    );
  });

  it('leaves unknown names alone and clamps huge code points', () => {
    expect(decodeHtmlEntities('&copy; &unknown;')).toBe('&copy; &unknown;');
    expect(decodeHtmlEntities('&#x110000;')).toBe(String.fromCodePoint(0x10ffff));
  });

  it('never throws, whatever the input (property)', () => {
    fc.assert(fc.property(fc.string(), (text) => typeof decodeHtmlEntities(text) === 'string'));
  });
});

describe('page text', () => {
  const page = `<!doctype html><html><head>
    <title> Soup &amp; Bread </title>
    <meta content="Daily recipes" name="description">
    <style>body { color: red }</style><script>alert(1)</script>
  </head><body><nav>Home | About</nav><header>Logo</header>
    <h1>Lentil   soup</h1><p>Simmer <b>gently</b>.</p>
    <footer>© 2026</footer></body></html>`;

  it('reads the title and the description in either attribute order', () => {
    expect(pageTitle(page)).toBe('Soup & Bread');
    expect(pageDescription(page)).toBe('Daily recipes');
    expect(pageDescription('<meta name="description" content="First"><meta name="description" content="Second">')).toBe(
      'First',
    );
    expect(pageTitle('<p>no title</p>')).toBe('');
    expect(pageDescription('<meta name="keywords" content="x">')).toBe('');
  });

  it('keeps the reading text and drops scripts, styles and navigation chrome', () => {
    expect(pageReadableText(page)).toBe('Soup & Bread Lentil soup Simmer gently .');
  });

  it('clips long text with an ellipsis and says so', () => {
    expect(clipText('abcdef', 3)).toEqual({ text: 'abc...', clipped: true });
    expect(clipText('abc', 3)).toEqual({ text: 'abc', clipped: false });
  });

  it('turns a fragment into one line of text', () => {
    expect(fragmentText('<b>Hello</b>\n\n<i>world</i>')).toBe('Hello world');
  });
});

describe('search results page', () => {
  const html = `
    <div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">First <b>hit</b></a>
      <a class="result__snippet">About the first</a></div>
    <div class="result"><a class="result__a" href="https://example.org/b">Second</a></div>
    <div class="result"><span>no link here</span><a class="result__snippet">orphan</a></div>`;

  it('reads each result block with its own snippet', () => {
    expect(searchHits(html)).toEqual([
      {
        href: '//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&rut=1',
        title: 'First hit',
        snippet: 'About the first',
      },
      { href: 'https://example.org/b', title: 'Second', snippet: '' },
    ]);
  });

  it('unwraps the engine redirect link and keeps direct links', () => {
    const base = 'https://html.duckduckgo.com/html/';

    expect(unwrapSearchHref('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&rut=1', base)).toBe(
      'https://example.com/a',
    );
    expect(unwrapSearchHref('https://example.org/b', base)).toBe('https://example.org/b');
  });

  it('tells a challenge page from an honest empty result', () => {
    expect(looksLikeSearchChallenge('<form id="challenge-form">')).toBe(true);
    expect(looksLikeSearchChallenge(html)).toBe(false);
    expect(looksLikeNoResults('<div class="no-results">')).toBe(true);
  });
});
