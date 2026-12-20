import { describe, expect, it, vi } from 'vitest';
import { readEvents, SandboxClient, sandboxConfig, SandboxError, sandboxId } from './client';

const SECRET = 's'.repeat(40);
const config = { runnerUrl: 'https://runner.test', secret: SECRET };

function sse(events: unknown[], split = 7) {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  const bytes = new TextEncoder().encode(`: open\n\n${text}`);

  // Delivered in small pieces, so events are split across reads.
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += split) {
        controller.enqueue(bytes.slice(at, at + split));
      }

      controller.close();
    },
  });
}

function recorder(answer: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];

  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  }) as unknown as typeof fetch;

  return { calls, fetchImpl };
}

describe('sandbox settings', () => {
  it('need a runner address and a long secret', () => {
    expect(sandboxConfig({})).toBeNull();
    expect(sandboxConfig({ SANDBOX_RUNNER_URL: 'https://r.test', SANDBOX_RUNNER_SECRET: 'short' })).toBeNull();
    expect(sandboxConfig({ SANDBOX_RUNNER_URL: 'runner', SANDBOX_RUNNER_SECRET: SECRET })).toBeNull();
    expect(sandboxConfig({ SANDBOX_RUNNER_URL: 'https://r.test/', SANDBOX_RUNNER_SECRET: SECRET })).toEqual({
      runnerUrl: 'https://r.test',
      secret: SECRET,
    });
  });

  it('name sandboxes after projects, strictly', () => {
    expect(sandboxId('9B2C1A40-0000-4000-8000-000000000001')).toBe('9b2c1a40-0000-4000-8000-000000000001');
    expect(() => sandboxId('../etc')).toThrow(SandboxError);
    expect(() => sandboxId('a/b')).toThrow(SandboxError);
  });
});

describe('SandboxClient', () => {
  it('sends the runner secret and encodes paths', async () => {
    const { calls, fetchImpl } = recorder(() =>
      Response.json({ path: 'a b.txt', encoding: 'utf8', content: 'x', size: 1 }),
    );

    const client = new SandboxClient(config, fetchImpl);

    await client.readFile('proj-1', 'a b.txt');

    expect(calls[0].url).toBe('https://runner.test/sandboxes/proj-1/agent/file?path=a%20b.txt');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
    expect(calls[0].init.redirect).toBe('manual');
  });

  it('passes on the runner’s safe message and code', async () => {
    const { fetchImpl } = recorder(() =>
      Response.json({ error: 'Edit 1: the text to replace is not in a.ts.', code: 'edit_not_found' }, { status: 409 }),
    );

    const client = new SandboxClient(config, fetchImpl);

    await expect(client.editFile('proj-1', 'a.ts', [{ old: 'x', new: 'y' }])).rejects.toMatchObject({
      status: 409,
      code: 'edit_not_found',
      message: 'Edit 1: the text to replace is not in a.ts.',
    });
  });

  it('gives a start longer than other calls', async () => {
    const limits: number[] = [];

    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      return new AbortController().signal;
    });

    const client = new SandboxClient(config, (async () => Response.json({})) as unknown as typeof fetch);
    await client.start('proj-1');
    await client.forward('proj-1', 'POST', '/start');
    await client.forward('proj-1', 'GET', '/agent/file', { search: '?path=bin/start' });
    timeout.mockRestore();

    expect(limits).toEqual([90_000, 90_000, 30_000]);
  });

  it('reports an unreachable runner without its address', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('connect ECONNREFUSED 10.0.0.5:7171');
    }) as unknown as typeof fetch;

    const error = await new SandboxClient(config, fetchImpl).status('proj-1').catch((caught) => caught);

    expect(error).toBeInstanceOf(SandboxError);
    expect(error.code).toBe('unreachable');
    expect(error.message).not.toContain('10.0.0.5');
  });

  it('runs a command to the end, keeping the last part of long output', async () => {
    const { calls, fetchImpl } = recorder((url) =>
      url.endsWith('/exec')
        ? Response.json({ id: 'c1', status: 'running' })
        : new Response(
            sse([
              { type: 'output', stream: 'stdout', data: 'a'.repeat(50) },
              { type: 'output', stream: 'stderr', data: 'the error' },
              { type: 'exit', exitCode: 1, signal: null },
            ]),
          ),
    );

    const result = await new SandboxClient(config, fetchImpl).runToEnd('proj-1', 'npm test', { maxOutput: 20 });

    expect(calls[1].url).toBe('https://runner.test/sandboxes/proj-1/agent/exec/c1/stream');
    expect(result).toEqual({ exitCode: 1, signal: null, output: `${'a'.repeat(11)}the error`, truncated: true });
  });
});

describe('readEvents', () => {
  it('reads events split across chunks and skips comments', async () => {
    const seen = [];

    for await (const event of readEvents(
      sse(
        [
          { type: 'files', paths: ['a'] },
          { type: 'port', port: 3000, open: true },
        ],
        3,
      ),
    )) {
      seen.push(event);
    }

    expect(seen).toEqual([
      { type: 'files', paths: ['a'] },
      { type: 'port', port: 3000, open: true },
    ]);
  });
});
