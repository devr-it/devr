import jsCookie from 'js-cookie';

type Attributes = NonNullable<Parameters<typeof jsCookie.set>[2]>;

/*
 * Cookies the browser can read still get the strongest settings available:
 * same-site only, rooted at "/" unless a path is given, and marked secure
 * whenever the page itself was served over TLS.
 */
function hardened(options: Attributes): Attributes {
  const overTls = typeof window !== 'undefined' && window.location.protocol === 'https:';

  return { ...options, path: options.path ?? '/', secure: overTls, sameSite: 'strict' };
}

export function setSecureCookie(name: string, value: string, options: Attributes = {}) {
  jsCookie.set(name, value, hardened(options));
}

export function removeSecureCookie(name: string, options: Attributes = {}) {
  jsCookie.remove(name, hardened(options));
}
