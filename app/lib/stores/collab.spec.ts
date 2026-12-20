import { beforeEach, describe, expect, it } from 'vitest';
import { canEditProject, canEditProjectId, projectAccess, rememberAccess, showAccessFor } from './collab';

describe('access to the open project', () => {
  beforeEach(() => showAccessFor(undefined));

  it('is the open project’s own, whatever else is loaded meanwhile', () => {
    rememberAccess({ chatId: 'shared', access: 'view', ownerName: 'Mona' });
    expect(projectAccess.get()).toBeNull();

    showAccessFor('shared');
    expect(canEditProject(projectAccess.get())).toBe(false);

    // Hovering another row in the sidebar reads that project too.
    rememberAccess({ chatId: 'mine', access: 'owner' });
    expect(projectAccess.get()).toEqual({ chatId: 'shared', access: 'view', ownerName: 'Mona' });

    showAccessFor('mine');
    expect(canEditProject(projectAccess.get())).toBe(true);

    // Opened again from the cache, without another request.
    showAccessFor('shared');
    expect(canEditProject(projectAccess.get())).toBe(false);
  });

  it('follows a change to the open project', () => {
    showAccessFor('p');
    rememberAccess({ chatId: 'p', access: 'view' });
    expect(canEditProject(projectAccess.get())).toBe(false);
    rememberAccess({ chatId: 'p', access: 'edit' });
    expect(canEditProject(projectAccess.get())).toBe(true);
  });

  it('leaves new chats and local projects to the person', () => {
    showAccessFor('local-1');
    expect(canEditProject(projectAccess.get())).toBe(true);
    expect(canEditProjectId('local-1')).toBe(true);
  });
});
