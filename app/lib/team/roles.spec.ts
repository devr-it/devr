import { describe, expect, it } from 'vitest';
import { canDeleteProject } from './roles';

describe('canDeleteProject', () => {
  it('is for admins and the project’s own owner', () => {
    expect(canDeleteProject({ id: 'a', role: 'owner' }, 'x')).toBe(true);
    expect(canDeleteProject({ id: 'a', role: 'admin' }, null)).toBe(true);
    expect(canDeleteProject({ id: 'a', role: 'member' }, 'a')).toBe(true);
    expect(canDeleteProject({ id: 'a', role: 'member' }, 'x')).toBe(false);
  });

  it('never matches a member to a project without an owner, or nobody to anything', () => {
    expect(canDeleteProject({ id: 'a', role: 'member' }, null)).toBe(false);
    expect(canDeleteProject({ id: '', role: 'member' }, '')).toBe(false);
    expect(canDeleteProject(null, 'a')).toBe(false);
  });
});
