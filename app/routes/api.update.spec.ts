import { describe, expect, it } from 'vitest';
import { action } from './api.update';

async function steps(env: object): Promise<string> {
  const request = new Request('http://localhost/api/update', { method: 'POST' });
  const response = await action({ request, context: { cloudflare: { env } } } as never);

  expect(response.status).toBe(400);

  return ((await response.json()) as { instructions: string[] }).instructions.join('\n');
}

describe('update instructions', () => {
  it('match how this server was installed', async () => {
    expect(await steps({ RUNNING_IN_DOCKER: 'true' })).toContain('git pull && docker compose up -d --build');
    expect(await steps({})).toContain('pnpm run build');
  });
});
