import { describe, expect, it } from 'vitest';
import { sandboxCall, sandboxIdFor } from './access';

const ID = '0b7c3a52-5a0e-4d7b-9b44-3f8f0d6a1c22';

describe('sandbox calls from the browser', () => {
  it('map to the runner with the access each needs', () => {
    expect(sandboxCall('GET', 'files')).toEqual({ target: '/agent/files', needed: 'view', stream: false });
    expect(sandboxCall('PUT', 'files')).toMatchObject({ target: '/agent/files', needed: 'edit' });
    expect(sandboxCall('POST', 'mkdir')).toMatchObject({ target: '/agent/mkdir', needed: 'edit' });
    expect(sandboxCall('PUT', 'file')).toEqual({ target: '/agent/file', needed: 'edit', stream: false });
    expect(sandboxCall('POST', 'exec')).toMatchObject({ needed: 'edit' });
    expect(sandboxCall('GET', `exec/${ID}/stream`)).toEqual({
      target: `/agent/exec/${ID}/stream`,
      needed: 'view',
      stream: true,
    });
    expect(sandboxCall('POST', 'start')).toEqual({ target: '/start', needed: 'edit', stream: false });
    expect(sandboxCall('POST', 'touch')).toEqual({ target: '/touch', needed: 'view', stream: false });
    expect(sandboxCall('GET', 'status')).toEqual({ target: '', needed: 'view', stream: false });
    expect(sandboxCall('POST', 'preview-link')).toMatchObject({ target: '/preview-link', needed: 'view' });
  });

  it('refuses everything else', () => {
    expect(sandboxCall('DELETE', '')).toBeNull();
    expect(sandboxCall('DELETE', 'status')).toBeNull();
    expect(sandboxCall('GET', 'health')).toBeNull();
    expect(sandboxCall('GET', 'exec/../../x')).toBeNull();
    expect(sandboxCall('POST', `exec/${ID}/stream`)).toBeNull();
    expect(sandboxCall('GET', 'agent/files')).toBeNull();
  });

  it('name sandboxes without revealing the project', async () => {
    const id = await sandboxIdFor('project-1');

    expect(id).toMatch(/^p[0-9a-f]{40}$/);
    expect(id).not.toContain('project');
    expect(await sandboxIdFor('project-2')).not.toBe(id);
  });
});
