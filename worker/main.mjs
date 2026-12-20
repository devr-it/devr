import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import postgres from 'postgres';
import { installConsoleRedaction } from '../app/utils/redact.ts';
import { createTenancy, enforceRoleWhenReady, tenantRoleUsable } from '../apphost/tenancy.mjs';
import { createWorker, healthHandler, prepareSchema, runLoop } from './lib.mjs';

// Every log line goes through secret redaction (API keys, tokens, Bearer values, passwords in URLs).
installConsoleRedaction();

/*
 * Entry point: `node main.mjs`. Needs DATABASE_URL (the Studio's database) and
 * TEAM_SECRET_KEY (to read keys saved on the setup pages). RAILWAY_API_TOKEN,
 * RAILWAY_WORKSPACE_ID, GITHUB_TOKEN and DEVR_GITHUB_ORG may also be set
 * here; they win over saved keys, as in the Studio.
 */

const env = process.env;

if (!env.DATABASE_URL) {
  console.error('DATABASE_URL is not set: the worker needs the Studio database.');
  process.exit(1);
}

const concurrency = Math.min(Math.max(Number.parseInt(env.DEVR_WORKER_CONCURRENCY ?? '2', 10) || 2, 1), 8);
const owner = postgres(env.DATABASE_URL, { max: 1, onnotice: () => undefined, connect_timeout: 10 });
const workerId = `${hostname()}-${randomUUID().slice(0, 8)}`;
const controller = new AbortController();
const state = {};

await prepareSchema(owner);

/*
 * Organizations (docs/organizations.md, apphost/tenancy.mjs): claiming jobs and
 * heartbeats run on the system path; each job's own work runs on connections
 * scoped to the job's organization, so it reads only that organization's keys,
 * hosting settings and projects.
 */
const role = await tenantRoleUsable(owner);
await owner.end({ timeout: 2 }).catch(() => undefined);

if (!role) {
  console.warn('The devr_tenant role is not set up yet: connecting as the login role until the Studio has created it.');
}

const tenancy = createTenancy(
  (connection) =>
    postgres(env.DATABASE_URL, { max: concurrency + 1, onnotice: () => undefined, connect_timeout: 10, connection }),
  { role, maxOrgPools: 8, name: 'devr-worker' },
);

const stopLooking = role ? () => undefined : enforceRoleWhenReady(tenancy);

const sql = tenancy.sql;

const worker = createWorker({ sql, env, workerId, tenancy });

const loops = Array.from({ length: concurrency }, () =>
  runLoop({ tick: worker.tick, heartbeat: worker.heartbeat, signal: controller.signal, state }),
);

const server = createServer(healthHandler(state));
server.listen(Number(env.PORT) || 8080, () => {
  console.log(`Devr worker ${workerId} running ${concurrency} job loop(s)`);
});

async function shutdown(signal) {
  console.log(`${signal}: finishing the current job, then stopping`);
  stopLooking();
  controller.abort();
  server.close();

  // A job still running after this is picked up again by another worker once its lock expires.
  await Promise.race([Promise.allSettled(loops), new Promise((resolve) => setTimeout(resolve, 25_000))]);
  await tenancy.end({ timeout: 5 }).catch(() => undefined);
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
