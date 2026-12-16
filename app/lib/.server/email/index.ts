import type { RenderedEmail } from './layout';
import { maskAddress } from './mime';
import { deliverQueued, enqueueEmail, sweepDue, type DeliveryResult, type OutboxInput } from './outbox';
import { unsubscribeToken, wantsEmail, type EmailCategory } from './preferences';
import { createTransport, type Transport } from './transport';
import { isTeamModeConfigured, withSql, withSystem, type TeamEnv } from '~/lib/.server/team/sql';
import { currentOrgId, currentScope, inOrg } from '~/lib/.server/team/tenant';
import { createScopedLogger } from '~/utils/logger';

/*
 * Devr's mailer, for both editions. One call, sendEmail(), queues the
 * message in the outbox and tries to deliver it right away (after the
 * response when the runtime lets work continue, via waitUntil). A failure is
 * retried later by kickOutbox(), which runs on later requests. Sending never
 * throws and never fails the request that asked for it.
 *
 * notifyPerson() is the usual entry point for mail to a Devr user: it
 * respects their email preferences for optional mail and adds the one-click
 * unsubscribe link (and List-Unsubscribe headers) to it.
 */

const logger = createScopedLogger('email');

export type { EmailCategory } from './preferences';
export type { RenderedEmail } from './layout';
export { emailConfigured } from './transport';

export interface MailContext {
  env: TeamEnv;

  /** Lets delivery continue after the response (Cloudflare's ctx.waitUntil). Without it, delivery is awaited. */
  waitUntil?: (promise: Promise<unknown>) => void;

  /** Tests hand in a transport; otherwise the environment chooses one. */
  transport?: Transport;
}

export type SendEmailStatus = DeliveryResult | 'queued' | 'duplicate' | 'invalid' | 'not_configured' | 'opted_out';

export interface SendEmailResult {
  status: SendEmailStatus;
  id?: string;
}

/** The mail context for a route: the request's environment and its waitUntil. */
export function mailContext(context: unknown): MailContext {
  const cloudflare = (context as { cloudflare?: { env?: TeamEnv; ctx?: ExecutionContext } } | undefined)?.cloudflare;
  const ctx = cloudflare?.ctx;

  return {
    env: (cloudflare?.env ?? {}) as TeamEnv,
    waitUntil: ctx && typeof ctx.waitUntil === 'function' ? (promise) => ctx.waitUntil(promise) : undefined,
  };
}

let warnedNotConfigured = false;

/** Test hook. */
export function resetEmailWarnings() {
  warnedNotConfigured = false;
}

function transportOf(mail: MailContext): Transport {
  return mail.transport ?? createTransport(mail.env as Record<string, unknown>);
}

/**
 * Queues one email and tries to deliver it. Never throws. With message.orgId the
 * row is queued in that organization (a signed-out flow that found the person on
 * the system path); otherwise in the organization of the current work.
 */
export async function sendEmail(mail: MailContext, message: OutboxInput): Promise<SendEmailResult> {
  if (message.orgId && currentScope().kind !== 'system' && currentOrgId() !== message.orgId) {
    const orgId = message.orgId;
    return inOrg(orgId, () => sendEmail(mail, message));
  }

  const transport = transportOf(mail);

  if (transport.kind === 'none' || !isTeamModeConfigured(mail.env)) {
    if (!warnedNotConfigured) {
      warnedNotConfigured = true;
      logger.info('Email is not configured (set SMTP_USER and SMTP_PASSWORD, or RESEND_API_KEY); nothing is sent.');
    }

    return { status: 'not_configured' };
  }

  try {
    const queued = await withSql(mail.env, (sql) => enqueueEmail(sql, mail.env, message));

    if (queued.status !== 'queued') {
      if (queued.status === 'duplicate') {
        logger.debug(`Skipped ${message.kind}: already sent (${message.dedupeKey.slice(0, 40)})`);
      }

      return { status: queued.status };
    }

    logger.info(`Queued ${message.kind} to ${maskAddress(message.to)}`);

    const deliver = withSql(mail.env, (sql) => deliverQueued(sql, mail.env, queued.id, transport))
      .then((result) => {
        if (result !== 'sent' && result !== 'skipped') {
          logger.warn(`Email ${queued.id} (${message.kind}) not sent yet: ${result}`);
        }

        return result;
      })
      .catch((error: unknown) => {
        logger.error(`Email ${queued.id} delivery error`, error instanceof Error ? error.message : '');
        return 'retry' as const;
      });

    if (mail.waitUntil) {
      mail.waitUntil(deliver);
      return { status: 'queued', id: queued.id };
    }

    return { status: await deliver, id: queued.id };
  } catch (error) {
    logger.error(`Could not queue ${message.kind}`, error instanceof Error ? error.message : '');
    return { status: 'failed' };
  }
}

export interface Recipient {
  /** The Devr user, when the recipient has an account (preferences and unsubscribe need it). */
  id?: string | null;
  email: string;
  name?: string | null;
}

export interface NotifyInput {
  recipient: Recipient;
  kind: string;
  category: EmailCategory;
  dedupeKey: string;

  /** The Studio's public address, for the unsubscribe and preferences links. */
  baseUrl: string;
  render: (links: { unsubscribeUrl: string | null; preferencesUrl: string | null }) => RenderedEmail;
}

/** Mail to one person, respecting their preferences for optional kinds. Never throws. */
export async function notifyPerson(mail: MailContext, input: NotifyInput): Promise<SendEmailResult> {
  const { recipient, category } = input;

  let unsubscribeUrl: string | null = null;
  let preferencesUrl: string | null = null;

  if (category !== 'essential' && recipient.id && isTeamModeConfigured(mail.env)) {
    try {
      const decision = await withSql(mail.env, async (sql) => {
        if (!(await wantsEmail(sql, recipient.id, category))) {
          return null;
        }

        return unsubscribeToken(sql, recipient.id as string, category);
      });

      if (decision === null) {
        return { status: 'opted_out' };
      }

      unsubscribeUrl = `${input.baseUrl}/email/unsubscribe?t=${encodeURIComponent(decision)}`;
      preferencesUrl = `${input.baseUrl}/settings/account#email`;
    } catch (error) {
      logger.error('Could not read email preferences', error instanceof Error ? error.message : '');
      return { status: 'failed' };
    }
  }

  const rendered = input.render({ unsubscribeUrl, preferencesUrl });

  return sendEmail(mail, {
    kind: input.kind,
    to: recipient.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    dedupeKey: input.dedupeKey,
    headers: unsubscribeUrl
      ? { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
      : undefined,
  });
}

/* ---------- status ---------- */

export interface EmailStatus {
  configured: boolean;
  transport: Transport['kind'];
  label: string;
  from: string;
  problem: string | null;
}

/** For admins: which transport is in use and the sender (no secrets; no network). */
export function emailStatus(env: Record<string, unknown>): EmailStatus {
  const transport = createTransport(env);

  return {
    configured: transport.kind !== 'none',
    transport: transport.kind,
    label: transport.label,
    from: transport.from.name ? `${transport.from.name} <${transport.from.address}>` : transport.from.address,
    problem: transport.problem,
  };
}

/* ---------- retries ---------- */

const SWEEP_EVERY_MS = 60_000;

let lastSweep = 0;
let sweeping = false;

/** Test hook. */
export function resetOutboxSweep() {
  lastSweep = 0;
  sweeping = false;
}

/**
 * Retries due emails at most once a minute per server, on whichever request
 * comes along (there is no scheduler in this runtime). The work runs after
 * the response through waitUntil.
 */
export function kickOutbox(
  env: TeamEnv,
  waitUntil: (promise: Promise<unknown>) => void,
  now = Date.now(),
  transport?: Transport,
): boolean {
  if (sweeping || now - lastSweep < SWEEP_EVERY_MS || !isTeamModeConfigured(env)) {
    return false;
  }

  const chosen = transport ?? createTransport(env as Record<string, unknown>);

  if (chosen.kind === 'none') {
    return false;
  }

  lastSweep = now;
  sweeping = true;

  // Delivers what every organization queued: the outbox worker's system path.
  waitUntil(
    withSystem(env, 'email.outbox', (sql) => sweepDue(sql, env, chosen))
      .then((counts) => {
        if (counts.sent || counts.failed || counts.retry) {
          logger.info(`Outbox: ${counts.sent} sent, ${counts.retry} to retry, ${counts.failed} failed`);
        }
      })
      .catch((error: unknown) => logger.error('Outbox sweep failed', error instanceof Error ? error.message : ''))
      .finally(() => {
        sweeping = false;
      }),
  );

  return true;
}

/* ---------- links ---------- */

/**
 * The Studio's public address for links in email. PUBLIC_HOST wins; otherwise
 * the request's own Host (never X-Forwarded-Host, which a client can set, so a
 * forged header cannot point a reset link at another site).
 */
export function emailBaseUrl(env: Record<string, unknown>, request?: Request): string {
  const configured = typeof env.PUBLIC_HOST === 'string' ? env.PUBLIC_HOST.trim() : '';

  if (configured) {
    try {
      const url = new URL(configured.includes('://') ? configured : `https://${configured}`);
      return `https://${url.host}`;
    } catch {
      // fall through
    }
  }

  if (request) {
    const url = new URL(request.url);
    const host = request.headers.get('Host')?.trim() || url.host;
    const forwardedProto = request.headers.get('X-Forwarded-Proto')?.split(',')[0].trim();
    const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : url.protocol.slice(0, -1);

    if (/^[a-z0-9.-]+(:\d+)?$/i.test(host) || /^\[[0-9a-f:]+\](:\d+)?$/i.test(host)) {
      return `${proto}://${host}`;
    }
  }

  return 'https://devr.it';
}
