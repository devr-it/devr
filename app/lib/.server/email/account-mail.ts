import { memberRemovedEmail, passwordChangedEmail, roleChangedEmail, teamInviteEmail, welcomeEmail } from './templates';
import { notifyPerson, sendEmail, type MailContext, type SendEmailResult } from './index';
import type { MemberChange, NewAccount } from '~/lib/.server/team/auth';
import { sha256Hex } from '~/lib/.server/team/password';

/*
 * The account emails both editions send: the team invite, the welcome after
 * an account is created, the "password changed" notice, and short notices
 * when an admin removes someone or changes their role. All essential (they
 * ignore email preferences). Each has a dedupe key, so a retried request
 * never sends the same one twice.
 */

/** "December 16, 2026 at 9:30 AM UTC" */
export function formatWhen(date: Date): string {
  return `${date.toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })} UTC`.replace(/, (\d{1,2}:\d{2})/, ' at $1');
}

export async function sendTeamInvite(
  mail: MailContext,
  input: { email: string; role: string; inviterName: string; link: string; token: string; expiresDays: number },
): Promise<SendEmailResult> {
  const rendered = teamInviteEmail(input);

  return sendEmail(mail, {
    kind: 'team_invite',
    to: input.email,
    ...rendered,
    dedupeKey: `team-invite:${await sha256Hex(input.token)}`,
  });
}

export function sendWelcome(mail: MailContext, user: NewAccount, baseUrl: string): Promise<SendEmailResult> {
  return notifyPerson(mail, {
    recipient: user,
    kind: 'welcome',
    category: 'essential',
    dedupeKey: `welcome:${user.id}`,
    baseUrl,
    render: () => welcomeEmail({ name: user.name, studioUrl: `${baseUrl}/` }),
  });
}

export function sendPasswordChanged(
  mail: MailContext,
  user: NewAccount,
  baseUrl: string,
  at: Date = new Date(),
): Promise<SendEmailResult> {
  return notifyPerson(mail, {
    recipient: user,
    kind: 'password_changed',
    category: 'essential',
    dedupeKey: `password-changed:${user.id}:${at.getTime()}`,
    baseUrl,
    render: () => passwordChangedEmail({ name: user.name, when: formatWhen(at), forgotUrl: `${baseUrl}/forgot` }),
  });
}

/** The notices for what an admin changed about a member (access removed, role changed). */
export async function sendMemberChange(
  mail: MailContext,
  change: MemberChange,
  baseUrl: string,
  at: Date = new Date(),
): Promise<SendEmailResult[]> {
  const results: SendEmailResult[] = [];
  const { member } = change;

  if (change.disabled === true) {
    results.push(
      await notifyPerson(mail, {
        recipient: member,
        kind: 'member_removed',
        category: 'essential',
        dedupeKey: `member-removed:${member.id}:${at.getTime()}`,
        baseUrl,
        render: () => memberRemovedEmail({ name: member.name, studioUrl: baseUrl }),
      }),
    );
  }

  if (change.role && change.disabled !== true) {
    const role = change.role;

    results.push(
      await notifyPerson(mail, {
        recipient: member,
        kind: 'role_changed',
        category: 'essential',
        dedupeKey: `role-changed:${member.id}:${role}:${at.getTime()}`,
        baseUrl,
        render: () => roleChangedEmail({ name: member.name, role, studioUrl: `${baseUrl}/` }),
      }),
    );
  }

  return results;
}
