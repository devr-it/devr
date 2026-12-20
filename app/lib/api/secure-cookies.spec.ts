import * as fc from 'fast-check';
import jsCookie from 'js-cookie';
import { vi, describe, it, expect } from 'vitest';
import * as secure from './secure-cookies';

vi.mock('js-cookie', () => {
  const api = { set: vi.fn(), remove: vi.fn() };
  return { default: api };
});

const restoreGlobals = () => vi.unstubAllGlobals();

function onProtocol(protocol: string) {
  vi.stubGlobal('window', { location: { protocol } });
}

describe('secure cookie helpers', () => {
  it('force strict same-site, a default root path and https-derived secure on both set and remove', () => {
    const nameArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,11}$/);

    fc.assert(
      fc.property(nameArb, fc.string(), fc.option(nameArb, { nil: undefined }), fc.boolean(), (key, val, sub, tls) => {
        vi.mocked(jsCookie.set).mockClear();
        vi.mocked(jsCookie.remove).mockClear();
        onProtocol(tls ? 'https:' : 'http:');

        const route = sub ? `/${sub}` : undefined;
        const asked = { expires: 3, secure: !tls, sameSite: 'none' as const, path: route };
        const enforced = { expires: 3, secure: tls, sameSite: 'strict', path: route ?? '/' };

        try {
          secure.setSecureCookie(key, val, asked);
          secure.removeSecureCookie(key, asked);

          expect(jsCookie.set).toHaveBeenCalledTimes(1);
          expect(jsCookie.set).toHaveBeenCalledWith(key, val, enforced);
          expect(jsCookie.remove).toHaveBeenCalledTimes(1);
          expect(jsCookie.remove).toHaveBeenCalledWith(key, enforced);
        } finally {
          restoreGlobals();
        }
      }),
    );
  });
});
