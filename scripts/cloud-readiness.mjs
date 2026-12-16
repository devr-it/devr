#!/usr/bin/env node
/*
 * Devr Cloud readiness: which required environment variables are set in the
 * current environment. Prints names and present/missing only, never a value,
 * and makes no network calls.
 *
 *   DEVR_EDITION=cloud node scripts/cloud-readiness.mjs
 *
 * Exits 1 when something required is missing. The names match
 * app/lib/.server/cloud-readiness.ts (a test keeps them equal).
 */

import { pathToFileURL } from 'node:url';

/** At least one of these: the platform's AI keys. */
export const PLATFORM_AI_KEY_NAMES = ['ANTHROPIC_API_KEY', 'OPEN_ROUTER_API_KEY', 'OPENAI_API_KEY'];

const isSet = (value) =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.trim().endsWith('_here');

/** The Stripe names for the active mode: DEVR_STRIPE_MODE=test → STRIPE_TEST_*, otherwise STRIPE_*. */
export function stripeNames(env) {
  const test = typeof env.DEVR_STRIPE_MODE === 'string' && env.DEVR_STRIPE_MODE.trim().toLowerCase() === 'test';
  const prefix = test ? 'STRIPE_TEST_' : 'STRIPE_';

  return { mode: test ? 'test' : 'live', secretKey: `${prefix}SECRET_KEY`, webhookSecret: `${prefix}WEBHOOK_SECRET` };
}

/**
 * Email (optional, both editions): SMTP when SMTP_USER and SMTP_PASSWORD are set (or
 * SMTP_HOST alone, for a relay without sign-in), else Resend when RESEND_API_KEY is set.
 * Mirrors transportKind() in app/lib/.server/email/transport.ts (a test keeps them equal).
 * A Resend key saved on the Workspace keys page is not visible here.
 */
export function emailTransport(env) {
  const user = typeof env.SMTP_USER === 'string' ? env.SMTP_USER.trim() : '';

  if ((isSet(env.SMTP_USER) && isSet(env.SMTP_PASSWORD)) || (isSet(env.SMTP_HOST) && !user)) {
    return 'smtp';
  }

  return isSet(env.RESEND_API_KEY) ? 'resend' : 'none';
}

/** Presence of every name Devr Cloud reads at startup. Values are never returned. */
export function readiness(env) {
  const stripe = stripeNames(env);
  const ai = PLATFORM_AI_KEY_NAMES.map((name) => ({ name, present: isSet(env[name]) }));
  const required = [stripe.secretKey, stripe.webhookSecret].map((name) => ({ name, present: isSet(env[name]) }));
  const cloud = typeof env.DEVR_EDITION === 'string' && env.DEVR_EDITION.trim().toLowerCase() === 'cloud';
  const ready = ai.some((entry) => entry.present) && required.every((entry) => entry.present);

  const email = emailTransport(env);

  return { cloud, stripeMode: stripe.mode, ai, required, ready, email: email !== 'none', emailTransport: email };
}

/** The report as lines of text. */
export function report(env) {
  const result = readiness(env);
  const mark = (present) => (present ? 'present' : 'missing');

  const lines = [
    `DEVR_EDITION: ${result.cloud ? 'cloud' : 'community (Cloud checks below are for DEVR_EDITION=cloud)'}`,
    `Stripe mode: ${result.stripeMode} (DEVR_STRIPE_MODE)`,
    '',
    'AI keys (at least one required):',
    ...result.ai.map((entry) => `  ${entry.name}: ${mark(entry.present)}`),
    '',
    'Stripe (required):',
    ...result.required.map((entry) => `  ${entry.name}: ${mark(entry.present)}`),
    '',
    'Email (optional; invites, password resets, billing notices):',
    `  email: ${
      result.email
        ? `configured (${result.emailTransport === 'smtp' ? 'SMTP' : 'Resend'})`
        : 'not configured (set SMTP_USER and SMTP_PASSWORD, or RESEND_API_KEY)'
    }`,
    '',
    result.ready ? 'Ready: everything Devr Cloud needs is set.' : 'Not ready: set the missing names above.',
  ];

  return { lines, ready: result.ready };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { lines, ready } = report(process.env);
  console.log(lines.join('\n'));
  process.exitCode = ready ? 0 : 1;
}
