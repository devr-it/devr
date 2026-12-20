import type { Sql } from '../team/sql.ts';
import { InfraError, safeMessage } from './errors.ts';
import { consoleLogger, type InfraLogger } from './http.ts';

/*
 * Background jobs. The Studio only enqueues (a request never waits on Railway
 * or GitHub); the worker service (worker/) claims jobs with
 * `for update skip locked`, runs them, and retries with backoff.
 *
 * - One job per project runs at a time, so two jobs never race on one repo.
 * - A job whose worker died is picked up again once its lock expires.
 * - Retries never repeat a side effect blindly: handlers go through once(),
 *   which reconciles uncertain steps.
 * - Jobs with a dedupe key fold into the one already waiting (debounce).
 */

export const JOB_KINDS = [
  'provision',
  'sync-dev',
  'publish',
  'watch-deploy',
  'redeploy',
  'rollback',
  'add-domain',
  'archive',
  'pause',
  'delete-project',
  'github-export',
] as const;

export type JobKind = (typeof JOB_KINDS)[number];

export interface Job {
  id: string;
  kind: JobKind;
  projectId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  createdBy: string | null;

  /** The organization the job belongs to (docs/organizations.md); its work runs scoped to it. */
  orgId?: string | null;
}

export type JobResult = void | { rescheduleMs: number };

export interface JobContext {
  /** Extends the job's lock; long steps call it so no other worker picks the job up. */
  heartbeat(): Promise<void>;
}

export type JobHandler = (job: Job, context: JobContext) => Promise<JobResult>;

export type JobHandlers = Partial<Record<JobKind, JobHandler>>;

export interface JobQueue {
  claim(workerId: string, lockMs: number): Promise<Job | null>;
  complete(job: Job): Promise<void>;

  /** Back to the queue after a failure; counts as an attempt. */
  retry(job: Job, delayMs: number, message: string): Promise<void>;

  /** Back to the queue on purpose (waiting for a deployment); does not count as an attempt. */
  reschedule(job: Job, delayMs: number): Promise<void>;
  fail(job: Job, message: string): Promise<void>;
  heartbeat(job: Job, lockMs: number): Promise<void>;
}

/** 15 s, 30 s, 1 min, 2 min ... capped at 15 min, with jitter so workers don't retry in lockstep. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(15_000 * 2 ** Math.max(0, attempt - 1), 15 * 60_000);

  return Math.round(base * (0.5 + random() * 0.5));
}

export interface RunOptions {
  workerId: string;
  lockMs?: number;
  logger?: InfraLogger;
  random?: () => number;

  /** Called once when a job fails for good (marks the app as needing attention). */
  onFailed?: (job: Job, message: string, error: unknown) => Promise<void>;

  /**
   * Runs the job's own work (its handler, onFailed) inside the job's organization.
   * The queue itself (claim, complete, retry) stays on the worker's system path.
   */
  inScope?: <T>(job: Job, fn: () => Promise<T>) => Promise<T>;
}

/** Claims and runs one job. Returns false when nothing was ready. */
export async function runNext(queue: JobQueue, handlers: JobHandlers, options: RunOptions): Promise<boolean> {
  const lockMs = options.lockMs ?? 120_000;
  const logger = options.logger ?? consoleLogger;
  const inScope = options.inScope ?? (<T>(_job: Job, fn: () => Promise<T>) => fn());
  const job = await queue.claim(options.workerId, lockMs);

  if (!job) {
    return false;
  }

  const giveUp = async (message: string, error: unknown) => {
    await queue.fail(job, message);
    await inScope(job, async () => options.onFailed?.(job, message, error)).catch((cause) => {
      logger.error('Could not record a failed job', { kind: job.kind, id: job.id, error: String(cause).slice(0, 200) });
    });
  };

  if (job.attempts > job.maxAttempts) {
    await giveUp('Devr tried several times and could not finish. An admin can try again.', null);
    return true;
  }

  const handler = handlers[job.kind];

  if (!handler) {
    await giveUp('Unknown task.', null);
    return true;
  }

  const timer = setInterval(
    () => {
      void queue.heartbeat(job, lockMs).catch(() => undefined);
    },
    Math.max(Math.floor(lockMs / 3), 10),
  );
  (timer as { unref?: () => void }).unref?.();

  try {
    const result = await inScope(job, () => handler(job, { heartbeat: () => queue.heartbeat(job, lockMs) }));

    if (result && typeof result === 'object' && result.rescheduleMs >= 0) {
      await queue.reschedule(job, result.rescheduleMs);
    } else {
      await queue.complete(job);
    }
  } catch (error) {
    const message = safeMessage(error);
    const retryable = error instanceof InfraError ? error.retryable : true;

    if (!(error instanceof InfraError)) {
      // Our own bugs and database errors: name and message only, never request data.
      logger.error('Job failed unexpectedly', {
        kind: job.kind,
        id: job.id,
        error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : 'unknown',
      });
    }

    if (retryable && job.attempts < job.maxAttempts) {
      await queue.retry(job, backoffMs(job.attempts, options.random), message);
    } else {
      await giveUp(message, error);
    }
  } finally {
    clearInterval(timer);
  }

  return true;
}

/* ---------- Postgres queue ---------- */

interface JobRow {
  id: string;
  kind: JobKind;
  project_id: string | null;
  payload: Record<string, unknown> | null;
  attempts: number;
  max_attempts: number;
  created_by: string | null;
  org_id?: string | null;
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind,
    projectId: row.project_id,
    payload: row.payload ?? {},
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    createdBy: row.created_by,
    orgId: row.org_id ?? null,
  };
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string } | null)?.code === '23505';
}

export function sqlJobQueue(sql: Sql): JobQueue {
  /*
   * Putting a job back can collide with a newer waiting job that has the same
   * dedupe key; the newer one covers it (it reads the latest files), so this
   * one is cancelled instead.
   */
  const requeue = async (job: Job, delayMs: number, message: string | null, countAttempt: boolean) => {
    try {
      await sql`
        update devr_jobs set status = 'queued',
          run_after = now() + make_interval(secs => ${delayMs / 1000}),
          attempts = attempts - ${countAttempt ? 0 : 1},
          locked_until = null, locked_by = null,
          last_error = coalesce(${message}, last_error), updated_at = now()
        where id = ${job.id}`;
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      await sql`
        update devr_jobs set status = 'cancelled', locked_until = null, finished_at = now(), updated_at = now(),
          last_error = 'Replaced by a newer request.'
        where id = ${job.id}`;
    }
  };

  return {
    async claim(workerId, lockMs) {
      const [row] = await sql<JobRow[]>`
        update devr_jobs j set status = 'running', attempts = j.attempts + 1,
          locked_until = now() + make_interval(secs => ${lockMs / 1000}), locked_by = ${workerId}, updated_at = now()
        where j.id = (
          select c.id from devr_jobs c
          where ((c.status = 'queued' and c.run_after <= now()) or (c.status = 'running' and c.locked_until < now()))
            and (c.project_id is null or not exists (
              select 1 from devr_jobs r
              where r.project_id = c.project_id and r.id <> c.id and r.status = 'running' and r.locked_until >= now()))
          order by c.run_after, c.created_at
          limit 1
          for update skip locked)
        returning j.id, j.kind, j.project_id, j.payload, j.attempts, j.max_attempts, j.created_by,
          to_jsonb(j) ->> 'org_id' as org_id`;

      return row ? toJob(row) : null;
    },

    async complete(job) {
      await sql`
        update devr_jobs set status = 'done', locked_until = null, finished_at = now(), updated_at = now(),
          last_error = null
        where id = ${job.id}`;
    },

    retry: (job, delayMs, message) => requeue(job, delayMs, message, true),

    reschedule: (job, delayMs) => requeue(job, delayMs, null, false),

    async fail(job, message) {
      await sql`
        update devr_jobs set status = 'failed', locked_until = null, finished_at = now(), updated_at = now(),
          last_error = ${message}
        where id = ${job.id}`;
    },

    async heartbeat(job, lockMs) {
      await sql`
        update devr_jobs set locked_until = now() + make_interval(secs => ${lockMs / 1000}), updated_at = now()
        where id = ${job.id} and status = 'running'`;
    },
  };
}

export interface EnqueueInput {
  kind: JobKind;
  projectId?: string | null;
  payload?: Record<string, unknown>;

  /** Folds into a waiting job with the same key (its payload and start time are replaced). */
  dedupeKey?: string | null;
  delayMs?: number;
  maxAttempts?: number;
  createdBy?: string | null;
}

export async function enqueueJob(sql: Sql, input: EnqueueInput): Promise<string> {
  const delaySeconds = Math.max(0, input.delayMs ?? 0) / 1000;
  const payload = sql.json((input.payload ?? {}) as Parameters<Sql['json']>[0]);

  const [row] = input.dedupeKey
    ? await sql<{ id: string }[]>`
        insert into devr_jobs (kind, project_id, dedupe_key, payload, run_after, max_attempts, created_by)
        values (${input.kind}, ${input.projectId ?? null}, ${input.dedupeKey}, ${payload},
          now() + make_interval(secs => ${delaySeconds}), ${input.maxAttempts ?? 8}, ${input.createdBy ?? null})
        on conflict (dedupe_key) where status = 'queued' and dedupe_key is not null
        do update set payload = excluded.payload, run_after = excluded.run_after, updated_at = now(),
          created_by = coalesce(excluded.created_by, devr_jobs.created_by)
        returning id`
    : await sql<{ id: string }[]>`
        insert into devr_jobs (kind, project_id, payload, run_after, max_attempts, created_by)
        values (${input.kind}, ${input.projectId ?? null}, ${payload},
          now() + make_interval(secs => ${delaySeconds}), ${input.maxAttempts ?? 8}, ${input.createdBy ?? null})
        returning id`;

  return row.id;
}

/** Cancels waiting jobs (for example the delayed delete, when an archived app is restored). */
export async function cancelJobs(sql: Sql, projectId: string, kind: JobKind): Promise<number> {
  const rows = await sql`
    update devr_jobs set status = 'cancelled', finished_at = now(), updated_at = now()
    where project_id = ${projectId} and kind = ${kind} and status = 'queued'
    returning id`;

  return rows.length;
}

/* ---------- in-memory queue (tests) ---------- */

export interface MemoryJob extends Job {
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  runAfter: number;
  lockedUntil: number;
  lastError: string | null;
}

/** Same semantics as the Postgres queue, on a clock you control. */
export function memoryJobQueue(clock: { now: () => number } = { now: Date.now }) {
  const jobs: MemoryJob[] = [];

  let next = 1;

  const queue: JobQueue & {
    jobs: MemoryJob[];
    add(kind: JobKind, projectId?: string | null, payload?: Record<string, unknown>, maxAttempts?: number): MemoryJob;
  } = {
    jobs,
    add(kind, projectId = null, payload = {}, maxAttempts = 8) {
      const job: MemoryJob = {
        id: String(next++),
        kind,
        projectId,
        payload,
        attempts: 0,
        maxAttempts,
        createdBy: null,
        status: 'queued',
        runAfter: clock.now(),
        lockedUntil: 0,
        lastError: null,
      };
      jobs.push(job);

      return job;
    },
    async claim(_workerId, lockMs) {
      const now = clock.now();

      const busy = new Set(
        jobs.filter((job) => job.status === 'running' && job.lockedUntil >= now).map((job) => job.projectId),
      );
      const ready = jobs
        .filter(
          (job) =>
            ((job.status === 'queued' && job.runAfter <= now) || (job.status === 'running' && job.lockedUntil < now)) &&
            (job.projectId === null || !busy.has(job.projectId)),
        )
        .sort((a, b) => a.runAfter - b.runAfter)[0];

      if (!ready) {
        return null;
      }

      ready.status = 'running';
      ready.attempts += 1;
      ready.lockedUntil = now + lockMs;

      return { ...ready };
    },
    async complete(job) {
      Object.assign(find(job), { status: 'done', lockedUntil: 0, lastError: null });
    },
    async retry(job, delayMs, message) {
      Object.assign(find(job), {
        status: 'queued',
        runAfter: clock.now() + delayMs,
        lockedUntil: 0,
        lastError: message,
      });
    },
    async reschedule(job, delayMs) {
      const stored = find(job);
      Object.assign(stored, {
        status: 'queued',
        runAfter: clock.now() + delayMs,
        lockedUntil: 0,
        attempts: stored.attempts - 1,
      });
    },
    async fail(job, message) {
      Object.assign(find(job), { status: 'failed', lockedUntil: 0, lastError: message });
    },
    async heartbeat(job, lockMs) {
      find(job).lockedUntil = clock.now() + lockMs;
    },
  };

  function find(job: Job): MemoryJob {
    const stored = jobs.find((item) => item.id === job.id);

    if (!stored) {
      throw new Error(`Unknown job ${job.id}`);
    }

    return stored;
  }

  return queue;
}
