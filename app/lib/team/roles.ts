/*
 * Roles in an organization. The owner (the first person to sign up) has every admin
 * power, plus the decisions only one person should make: how AI is paid for and who
 * owns the organization next. Shared by server and browser code.
 */
export type TeamRole = 'owner' | 'admin' | 'member';

export function isAdminRole(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export function isOwnerRole(role: string | null | undefined): boolean {
  return role === 'owner';
}

export function roleLabel(role: string | null | undefined): string {
  return role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Member';
}
