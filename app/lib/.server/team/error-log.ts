import { isTeamModeConfigured, withSystem, type Sql, type TeamEnv } from './sql';
import { currentOrgId } from './tenant';
import type { HelpError } from '~/lib/team/help';
import { redactSecrets } from '~/utils/redact';

/*
 * The last server errors, for Settings → Help. Errors are noted in memory as
 * they happen (redacted and shortened), then written after the response in
 * one small batch to devr_error_log, which never holds more than
 * KEEP_ERRORS rows. Nothing here can fail a request: a write that fails is
 * dropped with a warning.
 */

export const KEEP_ERRORS = 20;

const MAX_MESSAGE = 500;

interface PendingError {
  at: Date;
  source: string;
  message: string;

  /** The organization of the request it happened in; errors outside one are only logged. */
  orgId: string | null;
}

const pending: PendingError[] = [];

/** One line, at most MAX_MESSAGE characters, with anything secret-looking removed. */
export function cleanErrorMessage(text: string): string {
  const single = redactSecrets(String(text)).replace(/\s+/g, ' ').trim();
  return single.length > MAX_MESSAGE ? `${single.slice(0, MAX_MESSAGE)}…` : single;
}

/** Notes an error for the ring. Keeps only the newest KEEP_ERRORS waiting to be written. */
export function noteServerError(source: string, message: string): void {
  const cleaned = cleanErrorMessage(message);

  if (!cleaned) {
    return;
  }

  pending.push({ at: new Date(), source: source.slice(0, 40), message: cleaned, orgId: currentOrgId() });

  if (pending.length > KEEP_ERRORS) {
    pending.splice(0, pending.length - KEEP_ERRORS);
  }
}

/** Errors waiting to be written (tests and the flush check). */
export function pendingServerErrors(): readonly PendingError[] {
  return pending;
}

/** The path of a failed request, without its query string (which can carry tokens). */
export function describeFailedRequest(request: Request, status: number): string {
  let path = '/';

  try {
    path = new URL(request.url).pathname;
  } catch {
    // keep '/'
  }

  return `${request.method} ${path.slice(0, 200)} answered ${status}`;
}

function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) {
        return `${arg.name}: ${arg.message}`;
      }

      if (typeof arg === 'string') {
        return arg;
      }

      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

const CAPTURING = Symbol.for('devr.error-capture');

/** Every console.error on the server is also noted for the ring. Safe to call more than once. */
export function installErrorCapture(target: Console = console): void {
  const marked = target as Console & { [CAPTURING]?: boolean };

  if (marked[CAPTURING]) {
    return;
  }

  const original = target.error.bind(target);

  target.error = (...args: unknown[]) => {
    original(...args);

    try {
      noteServerError('server', formatArgs(args));
    } catch {
      // never let error capture break logging
    }
  };
  marked[CAPTURING] = true;
}

/** Writes noted errors and trims the ring to KEEP_ERRORS rows. */
export async function writeServerErrors(sql: Sql, entries: readonly PendingError[]): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  // Each organization's admins see only errors from their own organization's requests.
  const rows = entries
    .filter((entry) => entry.orgId)
    .map((entry) => ({ org_id: entry.orgId, at: entry.at, source: entry.source, message: entry.message }));

  if (rows.length === 0) {
    return;
  }

  await sql`insert into devr_error_log ${sql(rows, 'org_id', 'at', 'source', 'message')}`;
  await sql`
    delete from devr_error_log
    where id in (
      select id from (
        select id, row_number() over (partition by org_id order by at desc, id desc) as n from devr_error_log
      ) ranked
      where n > ${KEEP_ERRORS}
    )`;
}

let flushing = false;

/** Called after a response (ctx.waitUntil): writes whatever was noted. Never throws. */
export async function flushServerErrors(env: TeamEnv): Promise<void> {
  if (pending.length === 0 || flushing || !isTeamModeConfigured(env)) {
    if (!isTeamModeConfigured(env)) {
      pending.length = 0;
    }

    return;
  }

  flushing = true;

  const batch = pending.splice(0, pending.length);

  try {
    // The batch can hold errors of several organizations' requests: each row names its own.
    await withSystem(env, 'errors.log', (sql) => writeServerErrors(sql, batch));
  } catch (error) {
    // console.warn, not console.error: a failed write must not note itself again.
    console.warn('Recent errors could not be saved for Settings → Help', error instanceof Error ? error.message : '');
  } finally {
    flushing = false;
  }
}

export async function recentServerErrors(sql: Sql): Promise<HelpError[]> {
  const rows = await sql<{ at: Date; source: string; message: string }[]>`
    select at, source, message from devr_error_log order by at desc, id desc limit ${KEEP_ERRORS}`;

  return rows.map((row) => ({
    at: new Date(row.at).toISOString(),
    source: row.source,
    message: cleanErrorMessage(row.message),
  }));
}
