import { describe, expect, it } from 'vitest';
import { applyPortEvent, previewIdFromUrl, previewIds, withReadiness, type PreviewInfo } from './preview-ports';

const IN_BROWSER = 'https://k03e2io1ynzmgcyyvvenl2y1ka5kl1-5173--abc.local-credentialless.webcontainer-api.io';
const SANDBOX = 'https://p5173-q7x2.preview.devr.it';

describe('previewIdFromUrl', () => {
  it('names an in-browser preview by its leading host label', () => {
    expect(previewIdFromUrl(IN_BROWSER)).toBe('k03e2io1ynzmgcyyvvenl2y1ka5kl1-5173--abc');
    expect(previewIdFromUrl(`${IN_BROWSER}/some/page?x=1`)).toBe('k03e2io1ynzmgcyyvvenl2y1ka5kl1-5173--abc');
  });

  it('names a sandbox or other preview by its host, port included', () => {
    expect(previewIdFromUrl(SANDBOX)).toBe('p5173-q7x2.preview.devr.it');
    expect(previewIdFromUrl(`${SANDBOX}/dashboard`)).toBe('p5173-q7x2.preview.devr.it');
    expect(previewIdFromUrl('http://localhost:4173/')).toBe('localhost:4173');
  });

  it('has no name for non-web or malformed addresses', () => {
    expect(previewIdFromUrl('')).toBeNull();
    expect(previewIdFromUrl('not a url')).toBeNull();
    expect(previewIdFromUrl('blob:https://devr.it/1234')).toBeNull();
    expect(previewIdFromUrl('file:///tmp/index.html')).toBeNull();
  });
});

describe('applyPortEvent', () => {
  it('adds new ports at the end and updates known ones in place', () => {
    let list = applyPortEvent([], 5173, 'open', 'https://a.example');
    list = applyPortEvent(list, 3000, 'open', 'https://b.example');
    list = applyPortEvent(list, 5173, 'open', 'https://c.example');

    expect(list).toEqual([
      { port: 5173, ready: true, baseUrl: 'https://c.example' },
      { port: 3000, ready: true, baseUrl: 'https://b.example' },
    ]);
  });

  it('removes a closed port and leaves the input untouched', () => {
    const before: PreviewInfo[] = [
      { port: 1, ready: true, baseUrl: 'https://a.example' },
      { port: 2, ready: true, baseUrl: 'https://b.example' },
    ];

    const after = applyPortEvent(before, 1, 'close', 'https://a.example');

    expect(after).toEqual([{ port: 2, ready: true, baseUrl: 'https://b.example' }]);
    expect(before).toHaveLength(2);
  });
});

describe('withReadiness and previewIds', () => {
  const list: PreviewInfo[] = [
    { port: 5173, ready: true, baseUrl: SANDBOX },
    { port: 3000, ready: true, baseUrl: IN_BROWSER },
    { port: 9, ready: true, baseUrl: 'nonsense' },
  ];

  it('changes only the previews with that name, as new objects', () => {
    const next = withReadiness(list, 'p5173-q7x2.preview.devr.it', false);

    expect(next.map((preview) => preview.ready)).toEqual([false, true, true]);
    expect(next[0]).not.toBe(list[0]);
    expect(next[1]).toBe(list[1]);
    expect(list[0].ready).toBe(true);
  });

  it('lists each nameable preview once', () => {
    expect(previewIds([...list, { port: 5174, ready: true, baseUrl: `${SANDBOX}/other` }])).toEqual([
      'p5173-q7x2.preview.devr.it',
      'k03e2io1ynzmgcyyvvenl2y1ka5kl1-5173--abc',
    ]);
  });
});
