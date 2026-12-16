import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { getApiKeysFromCookie, getProviderSettingsFromCookie, parseCookies, safeJsonParse } from './cookies';

const encoded = (value: unknown) => encodeURIComponent(JSON.stringify(value));

describe('safeJsonParse', () => {
  it.each([
    ['an object', '{"a":[1,2]}', { a: [1, 2] }],
    ['a number', '7', 7],
    ['a string', '"x"', 'x'],
    ['false', 'false', false],
  ])('parses %s', (_label, text, value) => {
    expect(safeJsonParse(text, 'unused')).toEqual(value);
  });

  it.each([null, undefined, ''])('returns the fallback for %j', (text) => {
    const fallback = { empty: true };
    expect(safeJsonParse(text, fallback)).toBe(fallback);
  });

  it.each(['{', 'not json', "{'single': 1}", 'undefined'])('returns the fallback for malformed %s', (text) => {
    expect(safeJsonParse(text, 'fallback')).toBe('fallback');
  });

  it('property: round-trips any JSON value', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(safeJsonParse(JSON.stringify(value), Symbol('fallback'))).toEqual(JSON.parse(JSON.stringify(value)));
      }),
    );
  });
});

describe('parseCookies', () => {
  it.each([null, ''])('returns nothing for %j', (header) => {
    expect(parseCookies(header)).toEqual({});
  });

  it('reads name=value pairs separated by semicolons, with or without spaces', () => {
    expect(parseCookies('a=1;b=two;  c = three ')).toEqual({ a: '1', b: 'two', c: 'three' });
  });

  it('keeps "=" inside values', () => {
    expect(parseCookies('token=abc==; q=x=y')).toEqual({ token: 'abc==', q: 'x=y' });
  });

  it('decodes names and values', () => {
    expect(parseCookies('na%20me=%E2%9C%93%20ok')).toEqual({ 'na me': '✓ ok' });
  });

  it('keeps the raw text when decoding fails, without losing the other cookies', () => {
    expect(parseCookies('bad=%E0%A4%A; good=%41')).toEqual({ bad: '%E0%A4%A', good: 'A' });
  });

  it('skips entries without "=" or without a name', () => {
    expect(parseCookies('flag; =orphan; ok=1;;')).toEqual({ ok: '1' });
  });

  it('lets a later duplicate win', () => {
    expect(parseCookies('theme=light; theme=dark')).toEqual({ theme: 'dark' });
  });

  it('accepts an empty value', () => {
    expect(parseCookies('empty=')).toEqual({ empty: '' });
  });

  it('property: encoded pairs come back exactly', () => {
    const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,10}$/);

    fc.assert(
      fc.property(fc.dictionary(name, fc.string()), (pairs) => {
        const header = Object.entries(pairs)
          .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
          .join('; ');
        expect(parseCookies(header)).toEqual(pairs);
      }),
    );
  });
});

describe('getApiKeysFromCookie', () => {
  it('reads the apiKeys cookie as JSON', () => {
    const keys = { Anthropic: 'key-a', Mistral: 'key-b' };
    expect(getApiKeysFromCookie(`theme=dark; apiKeys=${encoded(keys)}`)).toEqual(keys);
  });

  it.each([null, '', 'theme=dark', 'apiKeys=%7Bbroken', 'apiKeys='])('is empty for %j', (header) => {
    expect(getApiKeysFromCookie(header)).toEqual({});
  });
});

describe('getProviderSettingsFromCookie', () => {
  it('reads the providers cookie as JSON', () => {
    const settings = { Ollama: { enabled: true, baseUrl: 'http://127.0.0.1:11434' } };
    expect(getProviderSettingsFromCookie(`providers=${encoded(settings)}; other=1`)).toEqual(settings);
  });

  it.each([null, 'apiKeys=%7B%7D', 'providers=nope'])('is empty for %j', (header) => {
    expect(getProviderSettingsFromCookie(header)).toEqual({});
  });

  it('reads JSON that is not an object as empty, so callers can always index the result', () => {
    expect(getProviderSettingsFromCookie('providers=null')).toEqual({});
    expect(getProviderSettingsFromCookie('providers=7')).toEqual({});
    expect(getApiKeysFromCookie('apiKeys=%5B1%5D')).toEqual({});
    expect(getApiKeysFromCookie('apiKeys=%7B%22A%22%3A%22k%22%2C%22B%22%3A3%7D')).toEqual({ A: 'k' });
  });
});
