import type { LoaderFunctionArgs } from 'react-router';
import { describe, expect, it } from 'vitest';
import { inPagePreviewUrl, loader, shouldReload } from './webcontainer.preview.$id';

function load(id: string | undefined) {
  return loader({ params: { id }, request: new Request('http://localhost/') } as unknown as LoaderFunctionArgs);
}

async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (thrown) {
    return (thrown as Response).status;
  }
}

describe('standalone preview route', () => {
  it('returns the preview id', async () => {
    const response = await load('abc123');
    expect(await response.json()).toEqual({ previewId: 'abc123' });
  });

  it('rejects a missing id or one that could change the framed host', async () => {
    expect(await status(load(undefined))).toBe(400);
    expect(await status(load('evil.example.com/x'))).toBe(400);
    expect(await status(load('a b'))).toBe(400);
  });

  it('frames the in-page runtime address for the id', () => {
    expect(inPagePreviewUrl('abc123')).toBe('https://abc123.local-credentialless.webcontainer-api.io');
  });

  it('reloads only on change messages for this preview', () => {
    expect(shouldReload({ type: 'file-change', previewId: 'a' }, 'a')).toBe(true);
    expect(shouldReload({ type: 'refresh-preview', previewId: 'a' }, 'a')).toBe(true);
    expect(shouldReload({ type: 'file-change', previewId: 'b' }, 'a')).toBe(false);
    expect(shouldReload({ type: 'preview-ready', previewId: 'a' }, 'a')).toBe(false);
    expect(shouldReload(null, 'a')).toBe(false);
    expect(shouldReload('file-change', 'a')).toBe(false);
  });
});
