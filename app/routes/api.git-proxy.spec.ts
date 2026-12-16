import { beforeEach, describe, expect, it, vi } from 'vitest';

const upstream = vi.hoisted(() => vi.fn<(url: string, init: RequestInit) => Promise<Response>>());

vi.mock('~/lib/.server/net/public-url', async (original) => {
  const real = await original<typeof import('~/lib/.server/net/public-url')>();

  // The real URL checks, without DNS or the network.
  return {
    ...real,
    guardedFetch: () => async (url: string, init: RequestInit) => {
      real.checkPublicUrl(url);
      return upstream(url, init);
    },
  };
});

const { action, isGitReadPath, loader } = await import('./api.git-proxy.$');

function call(path: string, init: RequestInit & { search?: string } = {}) {
  const { search = '', ...rest } = init;
  const request = new Request(`http://localhost/api/git-proxy/${path}${search}`, rest);
  const args = { request, params: { '*': path }, context: {} } as never;

  return (request.method === 'GET' || request.method === 'HEAD' ? loader(args) : action(args)) as Promise<Response>;
}

beforeEach(() => {
  upstream.mockReset();
  upstream.mockResolvedValue(
    new Response('refs', { status: 200, headers: { 'content-type': 'application/x-git-upload-pack-advertisement' } }),
  );
});

describe('isGitReadPath', () => {
  it.each([
    ['ada/crm.git/info/refs', 'git-upload-pack', true],
    ['ada/crm/info/refs', 'git-upload-pack', true],
    ['info/refs', 'git-upload-pack', true],
    ['ada/crm.git/git-upload-pack', null, true],
    ['ada/crm.git/info/refs', 'git-receive-pack', false],
    ['ada/crm.git/info/refs', null, false],
    ['ada/crm.git/git-receive-pack', null, false],
    ['ada/crm.git/xinfo/refs', 'git-upload-pack', false],
    ['ada/crm.git/my-git-upload-pack', null, false],
    ['ada/crm.git/git-upload-pack/', null, false],
    ['', null, false],
    ['index.html', null, false],
    ['api/v1/secrets', null, false],
  ])('treats %s (service %s) as a git read: %s', (path, service, allowed) => {
    expect(isGitReadPath(path, service)).toBe(allowed);
  });
});

describe('git proxy route', () => {
  it('refuses requests that are not part of a clone', async () => {
    const response = await call('example.com/index.html');

    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses a push', async () => {
    const response = await call('github.com/ada/crm.git/git-receive-pack', { method: 'POST', body: 'x' });
    expect(response.status).toBe(403);
  });

  it('refuses a missing or malformed host', async () => {
    expect((await call('')).status).toBe(400);
    expect((await call('user@github.com/a.git/info/refs', { search: '?service=git-upload-pack' })).status).toBe(400);
  });

  it('refuses private and local hosts', async () => {
    const response = await call('127.0.0.1/a.git/info/refs', { search: '?service=git-upload-pack' });

    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses other methods on a read path', async () => {
    const response = await call('github.com/a.git/git-upload-pack', { method: 'DELETE' });
    expect(response.status).toBe(405);
  });

  it('forwards a ref listing over https with only allowed headers', async () => {
    const response = await call('github.com/ada/crm.git/info/refs', {
      search: '?service=git-upload-pack',
      headers: { authorization: 'Basic abc', cookie: 'session=secret', 'x-forwarded-for': '1.2.3.4' },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('refs');
    expect(response.headers.get('content-type')).toBe('application/x-git-upload-pack-advertisement');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');

    const [url, init] = upstream.mock.calls[0];
    const headers = new Headers(init.headers);
    expect(url).toBe('https://github.com/ada/crm.git/info/refs?service=git-upload-pack');
    expect(headers.get('authorization')).toBe('Basic abc');
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('x-forwarded-for')).toBeNull();
    expect(headers.get('user-agent')).toMatch(/^git\//);
  });

  it('streams the upload-pack request body', async () => {
    await call('github.com/ada/crm.git/git-upload-pack', { method: 'POST', body: '0032want abc\n' });

    const [, init] = upstream.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(await new Response(init.body).text()).toBe('0032want abc\n');
  });

  it('reports where a redirected repository lives', async () => {
    const moved = new Response('ok');
    Object.defineProperty(moved, 'url', {
      value: 'https://github.com/ada/renamed.git/info/refs?service=git-upload-pack',
    });
    upstream.mockResolvedValueOnce(moved);

    const response = await call('github.com/ada/crm.git/info/refs', { search: '?service=git-upload-pack' });
    expect(response.headers.get('x-redirected-url')).toContain('renamed.git');
  });

  it('hides internal failure details', async () => {
    upstream.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:443'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await call('github.com/ada/crm.git/info/refs', { search: '?service=git-upload-pack' });

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('10.0.0.5');
  });

  it('answers a CORS preflight', async () => {
    const response = await call('github.com/ada/crm.git/git-upload-pack', { method: 'OPTIONS' });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
  });
});
