import { describe, expect, it, vi } from 'vitest';
import {
  assertPublicUrl,
  checkPublicUrl,
  guardedFetch,
  isBlockedHostname,
  isPrivateAddress,
  parseIPv6,
  UnsafeUrlError,
} from './public-url';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%en0',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    'ff02::1',
    'not-an-ip',
  ])('refuses %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it('parses IPv6 forms', () => {
    expect(parseIPv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6('[2001:db8::1]')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(parseIPv6('1:2:3')).toBeNull();
    expect(parseIPv6('1::2::3')).toBeNull();
  });
});

describe('checkPublicUrl', () => {
  it.each([
    'https://localhost/mcp',
    'https://LOCALHOST./mcp',
    'https://api.localhost/mcp',
    'https://127.0.0.1/mcp',
    'https://2130706433/mcp',
    'https://0x7f.1/mcp',
    'https://017700000001/mcp',
    'https://127.1/mcp',
    'https://[::1]/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://[fd00::1]/mcp',
    'https://[fe80::1]/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/computeMetadata/v1',
    'https://10.1.2.3/',
    'https://172.20.0.5/',
    'https://192.168.0.10/',
    'https://postgres.railway.internal/',
    'https://printer.local/',
    'https://intranet/',
  ])('refuses %s', (raw) => {
    expect(() => checkPublicUrl(raw)).toThrow(UnsafeUrlError);
  });

  it('refuses other schemes and embedded credentials', () => {
    expect(() => checkPublicUrl('http://example.com/')).toThrow(/https/);
    expect(() => checkPublicUrl('file:///etc/passwd')).toThrow(UnsafeUrlError);
    expect(() => checkPublicUrl('https://user:pw@example.com/')).toThrow(/credentials/);
    expect(() => checkPublicUrl('not a url')).toThrow(UnsafeUrlError);
  });

  it('allows public addresses', () => {
    expect(checkPublicUrl('https://mcp.example.com/sse').hostname).toBe('mcp.example.com');
    expect(checkPublicUrl('https://8.8.8.8/').hostname).toBe('8.8.8.8');
    expect(checkPublicUrl('https://[2606:4700:4700::1111]/').hostname).toBe('[2606:4700:4700::1111]');
    expect(checkPublicUrl('http://example.com/', { protocols: ['http:', 'https:'] }).protocol).toBe('http:');
  });

  it('blocks bare and internal names', () => {
    expect(isBlockedHostname('example.com')).toBe(false);
    expect(isBlockedHostname('kubernetes')).toBe(true);
    expect(isBlockedHostname('svc.corp')).toBe(true);
  });
});

describe('assertPublicUrl (resolve time)', () => {
  it('refuses a public-looking name that resolves to a private address', async () => {
    const resolve = vi.fn(async () => ['93.184.216.34', '10.0.0.7']);
    await expect(assertPublicUrl('https://rebind.example.com/', { resolve })).rejects.toThrow(UnsafeUrlError);
    expect(resolve).toHaveBeenCalledWith('rebind.example.com');
  });

  it('refuses a name that resolves to the metadata address or IPv6 loopback', async () => {
    await expect(
      assertPublicUrl('https://a.example.com/', { resolve: async () => ['169.254.169.254'] }),
    ).rejects.toThrow();
    await expect(assertPublicUrl('https://b.example.com/', { resolve: async () => ['::1'] })).rejects.toThrow();
  });

  it('allows names that resolve publicly, and falls back to the name check without DNS', async () => {
    await expect(
      assertPublicUrl('https://ok.example.com/', { resolve: async () => ['93.184.216.34'] }),
    ).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('https://ok.example.com/', { resolve: null })).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('https://localhost/', { resolve: null })).rejects.toThrow();
  });

  it('a runtime whose DNS is not implemented still gets the name check', async () => {
    const resolve = async () => {
      throw Object.assign(new Error('not implemented'), { code: 'ERR_METHOD_NOT_IMPLEMENTED' });
    };
    await expect(assertPublicUrl('https://ok.example.com/', { resolve })).resolves.toBeInstanceOf(URL);
  });
});

describe('guardedFetch', () => {
  const resolve = async (host: string) => (host === 'evil.example.com' ? ['127.0.0.1'] : ['93.184.216.34']);

  it('refuses the first request to a private address without calling fetch', async () => {
    const fetchMock = vi.fn();
    const guarded = guardedFetch({ resolve, fetch: fetchMock });
    await expect(guarded('https://evil.example.com/mcp')).rejects.toThrow(UnsafeUrlError);
    await expect(guarded('https://169.254.169.254/')).rejects.toThrow(UnsafeUrlError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('re-checks every redirect hop', async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } }),
    );

    const guarded = guardedFetch({ resolve, fetch: fetchMock });
    await expect(guarded('https://ok.example.com/')).rejects.toThrow(UnsafeUrlError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows public redirects and drops credentials across origins', async () => {
    const seen: { url: string; auth: string | null }[] = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return seen.length === 1
        ? new Response(null, { status: 307, headers: { location: 'https://other.example.org/next' } })
        : new Response('ok');
    });

    const guarded = guardedFetch({ resolve, fetch: fetchMock });
    const response = await guarded('https://ok.example.com/', { headers: { Authorization: 'Bearer x' } });

    expect(await response.text()).toBe('ok');
    expect(seen).toEqual([
      { url: 'https://ok.example.com/', auth: 'Bearer x' },
      { url: 'https://other.example.org/next', auth: null },
    ]);
  });
});
