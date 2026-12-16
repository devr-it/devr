import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import postgres from 'postgres';
import { installConsoleRedaction } from '../app/utils/redact.ts';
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
const sql = postgres(env.DATABASE_URL, { max: concurrency + 1, onnotice: () => undefined, connect_timeout: 10 });
const workerId = `${hostname()}-${randomUUID().slice(0, 8)}`;
const controller = new AbortController();
const state = {};

await prepareSchema(sql);

const worker = createWorker({ sql, env, workerId });

const loops = Array.from({ length: concurrency }, () =>
  runLoop({ tick: worker.tick, heartbeat: worker.heartbeat, signal: controller.signal, state }),
);

const server = createServer(healthHandler(state));
server.listen(Number(env.PORT) || 8080, () => {
  console.log(`Devr worker ${workerId} running ${concurrency} job loop(s)`);
});

async function shutdown(signal) {
  console.log(`${signal}: finishing the current job, then stopping`);
  controller.abort();
  server.close();

  // A job still running after this is picked up again by another worker once its lock expires.
  await Promise.race([Promise.allSettled(loops), new Promise((resolve) => setTimeout(resolve, 25_000))]);
  await sql.end({ timeout: 5 }).catch(() => undefined);
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
