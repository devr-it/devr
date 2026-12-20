import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import postgres from 'postgres';
import { InfraError } from '../app/lib/.server/infra/errors.ts';
import { enqueueJob, runNext, sqlJobQueue } from '../app/lib/.server/infra/jobs.ts';
import { once, sqlOperationStore } from '../app/lib/.server/infra/operations.ts';
import { prepareSchema } from './lib.mjs';

/*
 * The Postgres queue against a real database. Runs only with TEST_DATABASE_URL
 * pointing at a throwaway database (its devr tables are emptied):
 *   TEST_DATABASE_URL=postgres://localhost/devr_worker_test node --test
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the Postgres queue tests';
const quiet = { warn() {}, error() {} };

let sql;

before(async () => {
  if (!url) {
    return;
  }

  sql = postgres(url, { max: 4, onnotice: () => undefined });
  await prepareSchema(sql);
  await prepareSchema(sql); // idempotent
  await sql`truncate devr_jobs, infra_operations`;
});

after(async () => {
  await sql?.end({ timeout: 2 });
});

test('claims skip locked jobs and keep one job per project running', { skip }, async () => {
  await sql`truncate devr_jobs`;

  const a = await enqueueJob(sql, { kind: 'sync-dev', projectId: 'p1' });
  await enqueueJob(sql, { kind: 'publish', projectId: 'p1' });

  const c = await enqueueJob(sql, { kind: 'sync-dev', projectId: 'p2' });
  const queue = sqlJobQueue(sql);

  const [first, second, third] = await Promise.all([
    queue.claim('w1', 60_000),
    queue.claim('w2', 60_000),
    queue.claim('w3', 60_000),
  ]);

  const ids = [first, second, third].filter(Boolean).map((job) => job.id);

  // Two different projects run in parallel; p1's second job waits.
  assert.equal(ids.length, 2);
  assert.ok(ids.includes(a));
  assert.ok(ids.includes(c));
});

test('dedupe folds repeated requests into the waiting job', { skip }, async () => {
  await sql`truncate devr_jobs`;

  const one = await enqueueJob(sql, {
    kind: 'sync-dev',
    projectId: 'p1',
    dedupeKey: 'sync:p1',
    payload: { messageId: 'a' },
    delayMs: 20_000,
  });
  const two = await enqueueJob(sql, {
    kind: 'sync-dev',
    projectId: 'p1',
    dedupeKey: 'sync:p1',
    payload: { messageId: 'b' },
    delayMs: 20_000,
  });

  assert.equal(one, two);

  const [row] = await sql`select payload, count(*) over () as total from devr_jobs`;
  assert.equal(row.payload.messageId, 'b');
  assert.equal(Number(row.total), 1);
});

test('retry puts the job back with backoff; a newer waiting duplicate replaces it', { skip }, async () => {
  await sql`truncate devr_jobs`;
  await enqueueJob(sql, { kind: 'sync-dev', projectId: 'p1', dedupeKey: 'sync:p1' });

  const failing = {
    'sync-dev': async () => {
      throw new InfraError('temporary', 'Busy.');
    },
  };
  assert.equal(await runNext(sqlJobQueue(sql), failing, { workerId: 'w', logger: quiet }), true);

  const [queued] = await sql`select status, attempts, last_error, run_after > now() as later from devr_jobs`;
  assert.deepEqual([queued.status, queued.attempts, queued.last_error, queued.later], ['queued', 1, 'Busy.', true]);

  // While a job runs, a new request with the same key waits separately...
  await sql`update devr_jobs set run_after = now()`;

  const queue = sqlJobQueue(sql);
  const running = await queue.claim('w', 60_000);
  await enqueueJob(sql, { kind: 'sync-dev', projectId: 'p1', dedupeKey: 'sync:p1' });

  // ...and when the running one fails, the newer one covers it.
  await queue.retry(running, 1000, 'Busy.');

  const statuses = await sql`select status from devr_jobs order by created_at`;
  assert.deepEqual(
    statuses.map((row) => row.status),
    ['cancelled', 'queued'],
  );
});

test('stale running jobs are reclaimed; heartbeats keep them owned', { skip }, async () => {
  await sql`truncate devr_jobs`;
  await enqueueJob(sql, { kind: 'provision', projectId: 'p9' });

  const queue = sqlJobQueue(sql);
  const job = await queue.claim('w1', 60_000);

  assert.equal(await queue.claim('w2', 60_000), null);
  await queue.heartbeat(job, 60_000);
  assert.equal(await queue.claim('w2', 60_000), null);

  await sql`update devr_jobs set locked_until = now() - interval '1 second'`;

  const again = await queue.claim('w2', 60_000);
  assert.equal(again.id, job.id);
  assert.equal(again.attempts, 2);
});

test('once() over infra_operations: done steps are skipped, interrupted ones reconciled', { skip }, async () => {
  await sql`truncate infra_operations`;

  const store = sqlOperationStore(sql);

  let created = 0;

  const first = await once(store, 'p1', 'repo', async () => {
    created += 1;
    return 'org/app';
  });
  const second = await once(store, 'p1', 'repo', async () => {
    created += 1;
    return 'other';
  });
  assert.deepEqual([first, second, created], ['org/app', 'org/app', 1]);

  // Interrupted after the intent: recovery adopts what exists.
  await sql`insert into infra_operations (project_id, step, status) values ('p1', 'railway-project', 'intent')`;

  const recovered = await once(
    store,
    'p1',
    'railway-project',
    async () => 'new',
    async () => 'found',
  );
  assert.equal(recovered, 'found');

  // Nothing found: a person must reconcile.
  await sql`insert into infra_operations (project_id, step, status) values ('p1', 'database', 'intent')`;
  await assert.rejects(
    once(
      store,
      'p1',
      'database',
      async () => 'new',
      async () => null,
    ),
    (error) => error instanceof InfraError && error.code === 'reconciliation_required',
  );
});
