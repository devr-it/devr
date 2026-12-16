import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InfraError } from '../app/lib/.server/infra/errors.ts';
import { backoffMs, memoryJobQueue, runNext } from '../app/lib/.server/infra/jobs.ts';
import { createWorker, githubFrom, healthHandler, providersFrom, runLoop } from './lib.mjs';

const quiet = { warn() {}, error() {} };

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
}

test('backoff grows, is capped and jittered', () => {
  assert.equal(
    backoffMs(1, () => 1),
    15_000,
  );
  assert.equal(
    backoffMs(2, () => 1),
    30_000,
  );
  assert.equal(
    backoffMs(3, () => 1),
    60_000,
  );
  assert.equal(
    backoffMs(30, () => 1),
    15 * 60_000,
  );
  assert.equal(
    backoffMs(1, () => 0),
    7_500,
  );
});

test('a retryable failure goes back to the queue with backoff, then succeeds', async () => {
  const time = clock();
  const queue = memoryJobQueue(time);
  const job = queue.add('sync-dev', 'p1');

  let calls = 0;

  const handlers = {
    'sync-dev': async () => {
      calls += 1;

      if (calls === 1) {
        throw new InfraError('temporary', 'GitHub is busy right now.');
      }
    },
  };

  assert.equal(await runNext(queue, handlers, { workerId: 'w', logger: quiet, random: () => 1 }), true);
  assert.equal(job.status, 'queued');
  assert.equal(job.lastError, 'GitHub is busy right now.');
  assert.equal(job.runAfter, time.now() + 15_000);

  // Not ready before the backoff ends.
  assert.equal(await runNext(queue, handlers, { workerId: 'w', logger: quiet }), false);

  time.advance(15_000);
  assert.equal(await runNext(queue, handlers, { workerId: 'w', logger: quiet }), true);
  assert.equal(job.status, 'done');
  assert.equal(job.attempts, 2);
  assert.equal(calls, 2);
});

test('a definite failure is not retried and is recorded once', async () => {
  const queue = memoryJobQueue(clock());
  const job = queue.add('provision', 'p1');
  const failures = [];

  await runNext(
    queue,
    {
      provision: async () => {
        throw new InfraError('reconciliation_required', 'An admin needs to check it.');
      },
    },
    { workerId: 'w', logger: quiet, onFailed: async (failed, message) => failures.push([failed.id, message]) },
  );

  assert.equal(job.status, 'failed');
  assert.deepEqual(failures, [[job.id, 'An admin needs to check it.']]);
});

test('unexpected errors are retried with a generic message, never the raw error', async () => {
  const queue = memoryJobQueue(clock());
  const job = queue.add('publish', 'p1');

  await runNext(
    queue,
    {
      publish: async () => {
        throw new Error('connect ECONNREFUSED token=secret');
      },
    },
    { workerId: 'w', logger: quiet },
  );

  assert.equal(job.status, 'queued');
  assert.ok(!job.lastError.includes('secret'));
});

test('gives up after the last attempt', async () => {
  const time = clock();
  const queue = memoryJobQueue(time);
  const job = queue.add('redeploy', 'p1', {}, 2);

  const handlers = {
    redeploy: async () => {
      throw new InfraError('temporary', 'Busy.');
    },
  };

  await runNext(queue, handlers, { workerId: 'w', logger: quiet });
  time.advance(60 * 60_000);
  await runNext(queue, handlers, { workerId: 'w', logger: quiet });

  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 2);
});

test('rescheduling (waiting for a deployment) does not use up attempts', async () => {
  const time = clock();
  const queue = memoryJobQueue(time);
  const job = queue.add('watch-deploy', 'p1', {}, 1);

  for (let index = 0; index < 5; index++) {
    await runNext(queue, { 'watch-deploy': async () => ({ rescheduleMs: 1000 }) }, { workerId: 'w', logger: quiet });
    time.advance(1000);
  }

  assert.equal(job.status, 'queued');
  assert.equal(job.attempts, 0);
});

test('one job per project at a time; a dead worker’s job is picked up after its lock expires', async () => {
  const time = clock();
  const queue = memoryJobQueue(time);
  const first = queue.add('sync-dev', 'p1');
  queue.add('publish', 'p1');

  const other = queue.add('sync-dev', 'p2');

  const claimed = await queue.claim('w1', 60_000);
  assert.equal(claimed.id, first.id);

  // p1 is busy, so the next claim takes p2's job.
  assert.equal((await queue.claim('w2', 60_000)).id, other.id);
  assert.equal(await queue.claim('w3', 60_000), null);

  // w1 dies; after the lock expires its job is claimed again.
  time.advance(61_000);

  const again = await queue.claim('w3', 60_000);
  assert.equal(again.id, first.id);
  assert.equal(again.attempts, 2);
});

test('unknown job kinds fail instead of looping', async () => {
  const queue = memoryJobQueue(clock());
  const job = queue.add('add-domain', 'p1');
  await runNext(queue, {}, { workerId: 'w', logger: quiet });
  assert.equal(job.status, 'failed');
});

test('the loop runs jobs back to back, sleeps when idle and stops on abort', async () => {
  const controller = new AbortController();
  const results = [true, true, false, true, false];
  const sleeps = [];

  let heartbeats = 0;

  await runLoop({
    tick: async () => {
      const next = results.shift();

      if (next === undefined) {
        controller.abort();
        return false;
      }

      return next;
    },
    heartbeat: async () => {
      heartbeats += 1;
    },
    signal: controller.signal,
    pollMs: 50,
    heartbeatMs: 1_000_000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    logger: quiet,
  });

  assert.deepEqual(sleeps, [50, 50, 50]);
  assert.equal(heartbeats, 1);
});

test('the loop backs off when the database is unreachable', async () => {
  const controller = new AbortController();
  const sleeps = [];

  let calls = 0;

  await runLoop({
    tick: async () => {
      calls += 1;

      if (calls > 3) {
        controller.abort();
        return false;
      }

      throw new Error('connection refused');
    },
    heartbeat: async () => undefined,
    signal: controller.signal,
    errorBackoffMs: 100,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    logger: quiet,
  });

  assert.deepEqual(sleeps.slice(0, 3), [100, 200, 400]);
});

test('health check reports a stalled loop', () => {
  const state = {};

  const respond = (url) => {
    const out = {};
    healthHandler(state)(
      { url },
      {
        writeHead(status) {
          out.status = status;
          return this;
        },
        end(body) {
          out.body = body;
        },
      },
    );

    return out;
  };

  assert.equal(respond('/healthz').status, 503);
  state.lastTick = Date.now();
  assert.equal(respond('/healthz').status, 200);
  assert.equal(respond('/other').status, 404);
});

test('without Railway and GitHub keys, jobs fail with a clear message', async () => {
  const providers = providersFrom(null, { RAILWAY_API_TOKEN: '', GITHUB_TOKEN: '' });
  await assert.rejects(providers(), (error) => error instanceof InfraError && error.code === 'configuration');
});

test('the worker runs "save code to GitHub" jobs, and needs only the GitHub token for them', async () => {
  const sql = () => Promise.resolve([]);
  sql.json = (value) => value;

  const worker = createWorker({ sql, env: {}, workerId: 'w', logger: quiet });
  assert.equal(typeof worker.handlers['github-export'], 'function');
  assert.equal(typeof worker.handlers.provision, 'function');

  await assert.rejects(githubFrom(sql, {})(), /GitHub is not connected/);
  assert.ok(await githubFrom(sql, { GITHUB_TOKEN: 'gh' })());
});
