import { afterEach, describe, expect, it, vi } from 'vitest';

const webSearch = vi.fn();
const webFetch = vi.fn();

vi.mock('~/lib/services/webTools.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/services/webTools.server')>();
  return { ...actual, webSearch, webFetch };
});

const { action } = await import('./api.web-search');

let client = 0;

function post(body: unknown, headers: Record<string, string> = { 'Content-Type': 'application/json' }) {
  const request = new Request('https://devr.test/api/web-search', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  return action({ request, context: { clientAddress: `198.51.100.${client}` }, params: {} } as never);
}

afterEach(() => {
  client++;
  vi.clearAllMocks();
});

describe('POST /api/web-search', () => {
  it('refuses other methods and other content types', async () => {
    const get = await action({
      request: new Request('https://devr.test/api/web-search'),
      context: {},
      params: {},
    } as never);
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toBe('POST');

    expect((await post('{}', { 'Content-Type': 'text/plain' })).status).toBe(415);
  });

  it('refuses a body over 4 KB and broken JSON', async () => {
    expect((await post({ url: `https://example.com/${'a'.repeat(5_000)}` })).status).toBe(413);
    expect((await post('{nope')).status).toBe(400);
  });

  it('searches, with the default limit', async () => {
    webSearch.mockResolvedValue([{ title: 'T', url: 'https://example.com/', snippet: 'S' }]);

    const response = await post({ operation: 'search', query: '  soup  ' });

    expect(webSearch).toHaveBeenCalledWith('soup', 8);
    expect(await response.json()).toEqual({
      success: true,
      data: {
        query: 'soup',
        source: 'DuckDuckGo',
        results: [{ title: 'T', url: 'https://example.com/', snippet: 'S' }],
      },
    });
  });

  it('rejects unknown fields and bad limits', async () => {
    expect((await post({ operation: 'search', query: 'x', limit: 11 })).status).toBe(400);
    expect((await post({ operation: 'search', query: 'x', extra: 1 })).status).toBe(400);
    expect((await post({ url: 'https://example.com', extra: 1 })).status).toBe(400);
    expect(webSearch).not.toHaveBeenCalled();
  });

  it('refuses private addresses before fetching', async () => {
    for (const url of ['http://127.0.0.1/', 'http://localhost:3000/', 'file:///etc/passwd', 'http://10.1.2.3/']) {
      const response = await post({ url });
      expect(response.status).toBe(400);
    }

    expect(webFetch).not.toHaveBeenCalled();
  });

  it('fetches a public page', async () => {
    webFetch.mockResolvedValue({ title: 'Example' });

    const response = await post({ url: 'https://example.com/' });

    expect(webFetch).toHaveBeenCalledWith('https://example.com/');
    expect(await response.json()).toEqual({ success: true, data: { title: 'Example' } });
  });

  it('maps upstream failures to 502 and timeouts to 504', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    webFetch.mockRejectedValueOnce(new Error('Failed to fetch URL: 500'));
    webFetch.mockRejectedValueOnce(new Error('Request timed out after 10 seconds'));

    expect((await post({ url: 'https://example.com/' })).status).toBe(502);
    expect((await post({ url: 'https://example.com/' })).status).toBe(504);
  });

  it('limits searches per client per minute', async () => {
    webSearch.mockResolvedValue([]);

    const statuses: number[] = [];

    for (let i = 0; i < 21; i++) {
      statuses.push((await post({ operation: 'search', query: 'q' })).status);
    }

    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);

    const limited = await post({ operation: 'search', query: 'q' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});
