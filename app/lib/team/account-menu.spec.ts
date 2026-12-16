import { describe, expect, it } from 'vitest';
import { accountMenuItems } from './account-menu';

describe('accountMenuItems', () => {
  it('gives admins and the owner the Team page', () => {
    for (const role of ['owner', 'admin']) {
      expect(accountMenuItems(role).map((item) => item.label)).toEqual(['Settings', 'Team and access', 'Hub']);
    }
  });

  it('leaves Team out for members and without a team account', () => {
    expect(accountMenuItems('member').map((item) => item.id)).toEqual(['settings', 'hub']);
    expect(accountMenuItems(null).map((item) => item.id)).toEqual(['settings', 'hub']);
  });
});
