import { describe, expect, it } from 'vitest';
import { withRedactedErrors } from './redact-response';

describe('withRedactedErrors', () => {
  it('redacts keys in JSON error answers', async () => {
    const response = await withRedactedErrors(
      Response.json({ error: 'Invalid key sk-ant-api03-AAAABBBBCCCCDDDDEEEE' }, { status: 401 }),
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('{"error":"Invalid key sk-ant-[REDACTED]"}');
  });

  it('leaves successful answers and other types alone', async () => {
    const ok = Response.json({ key: 'sk-ant-api03-AAAABBBBCCCCDDDDEEEE' });
    expect(await withRedactedErrors(ok)).toBe(ok);

    const html = new Response('<p>ghp_AAAABBBBCCCCDDDDEEEEFFFF</p>', {
      status: 500,
      headers: { 'content-type': 'text/html' },
    });
    expect(await withRedactedErrors(html)).toBe(html);
  });
});
