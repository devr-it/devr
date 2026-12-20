import { renderEmail, type RenderedEmail } from './layout';

/*
 * The words of each email Devr sends in both editions. Short, plain, US
 * English. Every function returns the subject, the HTML and the plain text.
 * Devr Cloud's own emails live with the Cloud code (app/cloud).
 */

const roleWord = (role: string) => (role === 'admin' ? 'an admin' : role === 'owner' ? 'the owner' : 'a member');

const first = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] || 'there';

export function teamInviteEmail(input: {
  inviterName: string;
  role: string;
  link: string;
  expiresDays: number;
}): RenderedEmail {
  const who = input.inviterName.trim() || 'Your team';

  return renderEmail({
    subject: `${who} invited you to Devr`,
    preheader: `Join your team on Devr as ${roleWord(input.role)}.`,
    heading: 'You’re invited to Devr',
    blocks: [
      {
        type: 'p',
        text: `${who} invited you to join their team on Devr as ${roleWord(input.role)}. Devr builds apps from plain words, with your whole team.`,
        strong: [who],
      },
      { type: 'button', label: 'Accept the invite', url: input.link },
      { type: 'link', label: 'Or paste this link into your browser:', url: input.link },
      {
        type: 'small',
        text: `The link works once and expires in ${input.expiresDays} days. If you weren’t expecting this, you can ignore this email.`,
      },
    ],
  });
}

export function welcomeEmail(input: { name: string; studioUrl: string }): RenderedEmail {
  return renderEmail({
    subject: 'Welcome to Devr',
    preheader: 'Your account is ready. Describe an app and Devr builds it.',
    heading: `Welcome, ${first(input.name)}`,
    blocks: [
      {
        type: 'p',
        text: 'Your Devr account is ready. Describe the app you want in plain words, and Devr plans, builds and previews it for you.',
      },
      { type: 'button', label: 'Open Devr', url: input.studioUrl },
      {
        type: 'small',
        text: 'Tip: start small (“a sign-up form that saves to a table”), then ask for changes one at a time.',
      },
    ],
  });
}

export function passwordResetEmail(input: { link: string; minutes: number }): RenderedEmail {
  return renderEmail({
    subject: 'Reset your Devr password',
    preheader: `This link works once in the next ${input.minutes} minutes.`,
    heading: 'Reset your password',
    blocks: [
      {
        type: 'p',
        text: 'Someone asked to reset the password for your Devr account. If it was you, choose a new password here:',
      },
      { type: 'button', label: 'Choose a new password', url: input.link },
      { type: 'link', label: 'Or paste this link into your browser:', url: input.link },
      {
        type: 'small',
        text: `The link works once and expires in ${input.minutes} minutes. If you didn’t ask for it, ignore this email: your password stays the same.`,
      },
    ],
  });
}

export function passwordChangedEmail(input: { name: string; when: string; forgotUrl: string }): RenderedEmail {
  return renderEmail({
    subject: 'Your Devr password was changed',
    preheader: 'If this was you, there’s nothing to do.',
    heading: 'Your password was changed',
    blocks: [
      {
        type: 'p',
        text: `Hi ${first(input.name)}, the password for your Devr account was changed on ${input.when}. Other devices were signed out.`,
      },
      { type: 'p', text: 'If this was you, there’s nothing to do.' },
      {
        type: 'p',
        text: 'If it wasn’t you, reset your password now and tell your team’s admin.',
        strong: ['reset your password now'],
      },
      { type: 'button', label: 'Reset my password', url: input.forgotUrl },
    ],
  });
}

export function memberRemovedEmail(input: { name: string; studioUrl: string }): RenderedEmail {
  return renderEmail({
    siteUrl: input.studioUrl,
    subject: 'Your access to Devr was removed',
    preheader: 'An admin removed your access to your team’s Devr.',
    heading: 'Your access was removed',
    blocks: [
      {
        type: 'p',
        text: `Hi ${first(input.name)}, an admin removed your access to your team’s Devr, and you were signed out.`,
      },
      { type: 'small', text: 'If you think this is a mistake, ask your team’s admin.' },
    ],
  });
}

export function roleChangedEmail(input: { name: string; role: string; studioUrl: string }): RenderedEmail {
  const word = roleWord(input.role);

  return renderEmail({
    subject: `You’re now ${word} on Devr`,
    preheader: `An admin changed your role to ${input.role}.`,
    heading: `You’re now ${word}`,
    blocks: [
      {
        type: 'p',
        text:
          input.role === 'admin'
            ? `Hi ${first(input.name)}, an admin made you an admin of your team’s Devr. You can now invite people and manage the team.`
            : `Hi ${first(input.name)}, an admin changed your role to member on your team’s Devr.`,
      },
      { type: 'button', label: 'Open Devr', url: input.studioUrl },
      { type: 'small', text: 'If you have questions, ask your team’s admin.' },
    ],
  });
}

export function appInviteEmail(input: {
  appName: string;
  inviterName: string;
  role: string;
  link: string;
  expiresDays: number;

  /** This Devr's address; the link leads to the app. */
  studioUrl: string;
}): RenderedEmail {
  const who = input.inviterName.trim() || 'Someone';

  return renderEmail({
    siteUrl: input.studioUrl,
    subject: `${who} invited you to ${input.appName}`,
    preheader: `Join ${input.appName} as ${input.role}.`,
    heading: `Join ${input.appName}`,
    blocks: [
      {
        type: 'p',
        text: `${who} invited you to ${input.appName} as ${input.role}.`,
        strong: [input.appName, input.role],
      },
      { type: 'button', label: `Join ${input.appName}`, url: input.link },
      { type: 'link', label: 'Or paste this link into your browser:', url: input.link },
      {
        type: 'small',
        text: `The link works once and expires in ${input.expiresDays} days. If you weren’t expecting this, you can ignore this email.`,
      },
    ],
  });
}

export function testEmail(input: { name: string; transport: string; from: string; studioUrl: string }): RenderedEmail {
  return renderEmail({
    siteUrl: input.studioUrl,
    subject: 'Devr test email',
    preheader: 'Email from Devr is working.',
    heading: 'Email works',
    blocks: [
      {
        type: 'p',
        text: `Hi ${first(input.name)}, this is the test email you asked for. If you’re reading it, Devr can send email.`,
      },
      {
        type: 'facts',
        rows: [
          ['Sent with', input.transport],
          ['From', input.from],
        ],
      },
      { type: 'small', text: 'You can delete this email.' },
    ],
  });
}
