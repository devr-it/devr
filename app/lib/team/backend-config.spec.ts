import { describe, expect, it } from 'vitest';
import { parseBackendConfig, sdkSource } from './backend-config';

const valid = {
  roles: ['admin', 'staff'],
  signup: { enabled: true, role: 'staff', firstUserRole: 'admin' },
  collections: {
    orders: {
      fields: { title: 'string!', amount: 'number' },
      rules: { read: ['admin', 'owner'], create: ['users'], update: ['owner'], delete: ['admin'] },
    },
  },
};

describe('studio.backend.json', () => {
  it('accepts the documented format', () => {
    expect('config' in parseBackendConfig(JSON.stringify(valid))).toBe(true);
  });

  it('explains what is wrong', () => {
    const cases: [unknown, RegExp][] = [
      ['{nope', /not valid JSON/],
      [{ ...valid, roles: [] }, /roles/],
      [{ ...valid, roles: ['Admin'] }, /lowercase/],
      [{ ...valid, signup: { role: 'boss' } }, /Unknown role "boss"/],
      [
        { ...valid, collections: { orders: { rules: { read: ['managers'] } } } },
        /Unknown rule "managers" in orders\.rules\.read/,
      ],
      [{ ...valid, collections: { orders: { fields: { a: 'money' }, rules: {} } } }, /Field types/],
    ];

    for (const [input, message] of cases) {
      const result = parseBackendConfig(typeof input === 'string' ? input : JSON.stringify(input));
      expect('error' in result && result.error).toMatch(message);
    }
  });

  it('bakes the dev API into the client and uses the host API when published', () => {
    const source = sdkSource('https://apps.example/_dev/orders/_api/');
    expect(source).toContain('const DEV_API = "https://apps.example/_dev/orders/_api/";');
    expect(source).toContain("new URL('_api/', document.baseURI)");
    expect(source).not.toContain('${');
  });

  it('writes valid JavaScript with a connect() helper next to the API', () => {
    const source = sdkSource('https://apps.example/_dev/orders/_api/');

    // Syntax check: module exports become plain declarations.
    expect(() => new Function(source.replace(/^export /gm, ''))).not.toThrow();
    expect(source).toContain("const CONNECT = API.replace(/_api\\/$/, '_connect/');");
    expect(source).toContain('export async function connect(service');
  });

  it('accepts a files section with defaults and checks its rules and types', () => {
    const result = parseBackendConfig(JSON.stringify({ ...valid, files: { types: ['image/*', 'application/pdf'] } }));
    expect('config' in result && result.config.files).toEqual({
      read: ['owner'],
      upload: ['users'],
      delete: ['owner'],
      public: true,
      maxMB: 10,
      types: ['image/*', 'application/pdf'],
    });

    const badRule = parseBackendConfig(JSON.stringify({ ...valid, files: { read: ['boss'] } }));
    expect('error' in badRule && badRule.error).toMatch(/Unknown rule "boss" in files.read/);

    const tooBig = parseBackendConfig(JSON.stringify({ ...valid, files: { maxMB: 100 } }));
    expect('error' in tooBig).toBe(true);

    const badType = parseBackendConfig(JSON.stringify({ ...valid, files: { types: ['images'] } }));
    expect('error' in badType && badType.error).toMatch(/File types/);
  });

  it('gives the client a files API that uploads the raw file', () => {
    const source = sdkSource('https://apps.example/_dev/orders/_api/');
    expect(source).toContain('export const files = {');
    expect(source).toContain("if (raw) headers['Content-Type'] = raw.type || 'application/octet-stream';");
  });

  it('accepts a devr section and checks its roles', () => {
    const ok = parseBackendConfig(JSON.stringify({ ...valid, devr: { role: 'staff', roles: { admin: 'admin' } } }));
    expect('config' in ok && ok.config.devr).toEqual({
      enabled: true,
      access: 'team',
      role: 'staff',
      roles: { admin: 'admin' },
      only: false,
    });

    const bad = parseBackendConfig(JSON.stringify({ ...valid, devr: { roles: { member: 'boss' } } }));
    expect('error' in bad && bad.error).toMatch(/Unknown role "boss" in devr.roles.member/);
  });

  it('bakes the Studio address into the client for Sign in with Devr', () => {
    const source = sdkSource('https://apps.example/_dev/orders/_api/', 'https://studio.example');
    expect(source).toContain('const STUDIO = "https://studio.example";');
    expect(source).toContain('async signInWithDevr()');
    expect(() => new Function(source.replace(/^export /gm, ''))).not.toThrow();
  });

  it('opens the sign-in page directly where the in-browser preview gives no pop-up handle', async () => {
    const opened: string[] = [];
    const source = sdkSource('https://apps.example/_dev/orders/_api/', 'https://studio.example');

    const sdk = (hostname: string) =>
      new Function(
        'window',
        'location',
        'sessionStorage',
        'localStorage',
        'fetch',
        `${source.replace(/^export /gm, '')}; return auth;`,
      )(
        { top: {}, open: (url: string) => void opened.push(url), addEventListener: () => undefined },
        { hostname, href: `https://${hostname}/` },
        { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
        { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
        async () => Response.json({ user: { id: 'u1' }, token: 't' }),
      ) as { signInWithDevr(): Promise<{ id: string }> };

    await expect(sdk('app--5173.local-credentialless.webcontainer-api.io').signInWithDevr()).resolves.toMatchObject({
      id: 'u1',
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/studio\.example\/app-signin\?.*challenge=[0-9a-f]{64}/);

    // Anywhere else no handle means a blocked pop-up.
    await expect(sdk('preview.example.com').signInWithDevr()).rejects.toThrow(/Allow pop-ups/);
    expect(opened[1]).toBe('');
  });

  it('knows which app it is from the Dev API address, in both address modes', () => {
    const target = (api: string) =>
      new Function(`${sdkSource(api, 'https://studio.example').replace(/^export /gm, '')}; return appTarget();`)();

    expect(target('https://apps.example/_dev/orders/_api/')).toEqual({ app: 'orders', env: 'dev' });
    expect(target('https://orders--dev.apps.example.com/_api/')).toEqual({ app: 'orders', env: 'dev' });
    expect(target('https://orders.apps.example.com/_api/')).toEqual({ app: 'orders', env: 'prod' });
  });
});
