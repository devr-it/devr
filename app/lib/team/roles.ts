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

/*
 * Who may reset someone's password or sign them out everywhere: either hands over
 * their account, so an admin must not be able to do it to someone above them.
 *  - nobody does it to themselves here (Settings → Account has the normal ways),
 *  - nobody does it to the owner,
 *  - only the owner does it to an admin,
 *  - admins (and the owner) do it to members.
 * Returns why not, or null when allowed. The Team page shows only what this allows.
 */
export function accountTakeoverRefusal(
  actor: { id: string; role: string | null | undefined },
  target: { id: string; role: string | null | undefined },
): string | null {
  if (!isAdminRole(actor.role)) {
    return 'Only an admin can do this.';
  }

  if (actor.id === target.id) {
    return 'This is your own account. Change your password or sign out your other devices from Settings → Account.';
  }

  if (isOwnerRole(target.role)) {
    return 'This is the organization’s owner. Only they can change their password or sign themselves out.';
  }

  if (isAdminRole(target.role) && !isOwnerRole(actor.role)) {
    return 'Only the owner can reset an admin’s password or sign them out.';
  }

  return null;
}

/**
 * Who may delete a project: its owner, or an admin. A project without an owner (its owner's
 * account is gone) is open to everyone to change, but only an admin deletes it.
 */
export function canDeleteProject(
  user: { id: string; role: string | null | undefined } | null | undefined,
  ownerId: string | null | undefined,
): boolean {
  return Boolean(user && (isAdminRole(user.role) || (ownerId && ownerId === user.id)));
}
