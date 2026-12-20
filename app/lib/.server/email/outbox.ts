import { isValidAddress, maskAddress } from './mime';
import { sanitizeError, type Transport } from './transport';
import { decryptSecret, encryptSecret, hasSecretKey } from '~/lib/.server/team/secrets';
import type { Sql, TeamEnv } from '~/lib/.server/team/sql';

/*
 * The outbox: every email is a row first, then a delivery attempt. A failed
 * attempt is retried later with backoff (sweepDue, run on later requests);
 * after MAX_ATTEMPTS, or a refusal that retrying cannot fix, the row is marked
 * failed. dedupe_key is unique per organization, so the same notice is never queued twice.
 *
 * Bodies are sealed with TEAM_SECRET_KEY while they wait (when the key is
 * set) and emptied once a row is sent or failed, so invite and reset links do
 * not linger in the database.
 */

export const MAX_ATTEMPTS = 6;

/** Minutes to wait after attempt n (1-based) fails before trying again. */
export const BACKOFF_MINUTES = [1, 5, 30, 120, 360];

export function backoffMinutes(attempts: number): number {
  return BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), BACKOFF_MINUTES.length) - 1];
}

/** A delivery claimed this long ago is assumed lost (the request ended) and may be claimed again. */
const CLAIM_TIMEOUT_MINUTES = 3;

export type OutboxStatus = 'queued' | 'sent' | 'failed';

export interface OutboxInput {
  kind: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  dedupeKey: string;
  headers?: Record<string, string>;

  /** The organization the email belongs to; by default the connection's (set it on the system path). */
  orgId?: string;
}

export type EnqueueResult = { status: 'queued'; id: string } | { status: 'duplicate' } | { status: 'invalid' };

const sealContext = (dedupeKey: string, part: 'html' | 'text') => `email:${part}:${dedupeKey}`;

export async function enqueueEmail(sql: Sql, env: TeamEnv, input: OutboxInput): Promise<EnqueueResult> {
  const to = input.to.trim().toLowerCase();
  const dedupeKey = input.dedupeKey.trim().slice(0, 300);

  if (!isValidAddress(to) || !dedupeKey) {
    return { status: 'invalid' };
  }

  const sealed = hasSecretKey(env);
  const html = sealed ? await encryptSecret(env, input.html, sealContext(dedupeKey, 'html')) : input.html;
  const text = sealed ? await encryptSecret(env, input.text, sealContext(dedupeKey, 'text')) : input.text;
  const headers = input.headers && Object.keys(input.headers).length ? sql.json(input.headers as never) : null;

  const rows = await sql<{ id: string }[]>`
    insert into email_outbox (org_id, kind, to_address, subject, body_html, body_text, headers, sealed, dedupe_key)
    values (
      coalesce(${input.orgId ?? null}::text, nullif(current_setting('devr.org_id', true), '')),
      ${input.kind.slice(0, 60)}, ${to}, ${input.subject.slice(0, 500)}, ${html}, ${text}, ${headers}, ${sealed}, ${dedupeKey}
    )
    on conflict (org_id, dedupe_key) do nothing
    returning id::text as id`;

  return rows[0] ? { status: 'queued', id: rows[0].id } : { status: 'duplicate' };
}

interface ClaimedRow {
  id: string;
  kind: string;
  to_address: string;
  subject: string;
  body_html: string;
  body_text: string;
  headers: Record<string, string> | null;
  sealed: boolean;
  dedupe_key: string;
  attempts: number;
}

export type DeliveryResult = 'sent' | 'retry' | 'failed' | 'skipped';

/**
 * Tries to send one queued row. Claims it first, so two requests never send
 * the same row at once; a row that is not due or already sent is skipped.
 */
export async function deliverQueued(sql: Sql, env: TeamEnv, id: string, transport: Transport): Promise<DeliveryResult> {
  const [row] = await sql<ClaimedRow[]>`
    update email_outbox set claimed_at = now(), attempts = attempts + 1
    where id = ${id} and status = 'queued' and next_attempt_at <= now()
      and (claimed_at is null or claimed_at < now() - make_interval(mins => ${CLAIM_TIMEOUT_MINUTES}))
    returning id::text as id, kind, to_address, subject, body_html, body_text, headers, sealed, dedupe_key, attempts`;

  if (!row) {
    return 'skipped';
  }

  let html = row.body_html;
  let text = row.body_text;

  try {
    if (row.sealed) {
      html = await decryptSecret(env, row.body_html, sealContext(row.dedupe_key, 'html'));
      text = await decryptSecret(env, row.body_text, sealContext(row.dedupe_key, 'text'));
    }
  } catch {
    await sql`
      update email_outbox set status = 'failed', claimed_at = null, body_html = '', body_text = '',
        last_error = 'The message could not be opened (TEAM_SECRET_KEY changed).'
      where id = ${row.id}`;

    return 'failed';
  }

  let outcome: Awaited<ReturnType<Transport['send']>>;

  try {
    outcome = await transport.send({
      to: row.to_address,
      subject: row.subject,
      html,
      text,
      headers: row.headers ?? undefined,
    });
  } catch (error) {
    outcome = { ok: false, detail: sanitizeError(error) };
  }

  if (outcome.ok) {
    await sql`
      update email_outbox set status = 'sent', sent_at = now(), claimed_at = null, last_error = null,
        body_html = '', body_text = ''
      where id = ${row.id}`;

    return 'sent';
  }

  const error = sanitizeError(new Error(outcome.detail));

  if (outcome.permanent || row.attempts >= MAX_ATTEMPTS) {
    await sql`
      update email_outbox set status = 'failed', claimed_at = null, last_error = ${error},
        body_html = '', body_text = ''
      where id = ${row.id}`;

    return 'failed';
  }

  await sql`
    update email_outbox set claimed_at = null, last_error = ${error},
      next_attempt_at = now() + make_interval(mins => ${backoffMinutes(row.attempts)})
    where id = ${row.id}`;

  return 'retry';
}

/** Rows whose next attempt is due, oldest first. */
export async function dueRows(sql: Sql, limit = 10): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select id::text as id from email_outbox
    where status = 'queued' and next_attempt_at <= now()
      and (claimed_at is null or claimed_at < now() - make_interval(mins => ${CLAIM_TIMEOUT_MINUTES}))
    order by next_attempt_at
    limit ${limit}`;

  return rows.map((row) => row.id);
}

/** Delivers what is due; also forgets sent rows after 90 days. Returns how each row went. */
export async function sweepDue(
  sql: Sql,
  env: TeamEnv,
  transport: Transport,
  limit = 10,
): Promise<Record<DeliveryResult, number>> {
  const counts: Record<DeliveryResult, number> = { sent: 0, retry: 0, failed: 0, skipped: 0 };

  for (const id of await dueRows(sql, limit)) {
    counts[await deliverQueued(sql, env, id, transport)] += 1;
  }

  await sql`delete from email_outbox where status = 'sent' and sent_at < now() - interval '90 days'`;

  return counts;
}

export interface OutboxRow {
  id: string;
  kind: string;

  /** Masked, e.g. "a•••@example.com". */
  to: string;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

interface RecentRow {
  id: string;
  kind: string;
  to_address: string;
  status: OutboxStatus;
  attempts: number;
  last_error: string | null;
  created_at: string | Date;
  sent_at: string | Date | null;
}

const iso = (value: string | Date | null) => (value ? new Date(value).toISOString() : null);

function toOutboxRow(row: RecentRow): OutboxRow {
  return {
    id: row.id,
    kind: row.kind,
    to: maskAddress(row.to_address),
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: iso(row.created_at) as string,
    sentAt: iso(row.sent_at),
  };
}

/** The newest rows, for admins (addresses masked, never a body). */
export async function recentOutbox(sql: Sql, limit = 20): Promise<OutboxRow[]> {
  const rows = await sql<RecentRow[]>`
    select id::text as id, kind, to_address, status, attempts, last_error, created_at, sent_at
    from email_outbox order by created_at desc, id desc limit ${Math.min(Math.max(limit, 1), 100)}`;

  return rows.map(toOutboxRow);
}

/** Rows that failed for good, or are still retrying after an error, newest first (for whoever runs the server). */
export async function outboxProblems(sql: Sql, limit = 20): Promise<OutboxRow[]> {
  const rows = await sql<RecentRow[]>`
    select id::text as id, kind, to_address, status, attempts, last_error, created_at, sent_at
    from email_outbox
    where status = 'failed' or (status = 'queued' and last_error is not null)
    order by created_at desc, id desc limit ${Math.min(Math.max(limit, 1), 100)}`;

  return rows.map(toOutboxRow);
}
