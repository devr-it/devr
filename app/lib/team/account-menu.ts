import { isAdminRole } from './roles';

/*
 * The links in the top-right account menu, by who is signed in: admins also get
 * the Team page; members manage their own password and devices in Settings.
 * Without a team account (one person on this computer) there is no Team page.
 */

export interface AccountMenuItem {
  id: 'settings' | 'team' | 'hub';
  label: string;
  href: string;
}

export function accountMenuItems(role: string | null): AccountMenuItem[] {
  return [
    { id: 'settings', label: 'Settings', href: '/settings' },
    ...(isAdminRole(role) ? [{ id: 'team' as const, label: 'Team and access', href: '/team' }] : []),
    { id: 'hub', label: 'Hub', href: '/hub' },
  ];
}
