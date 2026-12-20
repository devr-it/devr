import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { searchWithRipgrep } from './ripgrep';

afterEach(() => vi.unstubAllGlobals());

it('searches with the shipped WASM engine and excludes sibling and traversal paths', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Uint8Array(readFileSync('public/rg.wasm')))),
  );

  const text = { type: 'file' as const, content: 'hello world\nhello again\n', isBinary: false };

  const request = {
    projectRoot: '/root/project',
    query: 'hello',
    files: {
      '/root/project/src/index.ts': text,
      '/root/project-extra/outside.ts': text,
      '/root/project/sub/../escape.ts': text,
      '/root/project/binary': { ...text, isBinary: true },
    },
  };

  const result = await searchWithRipgrep(request);
  expect(result.resultCount).toBe(2);
  expect(result.matches.every((match) => match.path.endsWith('src/index.ts'))).toBe(true);
  expect(result.truncated).toBe(false);
  await expect(searchWithRipgrep({ ...request, limit: 1 })).resolves.toMatchObject({ resultCount: 1, truncated: true });
  await expect(searchWithRipgrep({ ...request, query: 'absent' })).resolves.toMatchObject({
    exitCode: 1,
    resultCount: 0,
  });
});
