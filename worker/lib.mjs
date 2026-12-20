/*
 * The Devr worker: runs the background jobs the Studio queues in
 * devr_jobs (set up an app's own hosting, commit build turns to dev,
 * publish, redeploy, roll back, add domains, archive and remove apps).
 *
 * The provisioning logic itself is the TypeScript library in
 * app/lib/.server/infra/, loaded directly by Node's built-in type stripping
 * (see README.md), so the Studio and the worker share one source of truth.
 */

import { connectionVariables } from '../app/lib/.server/connections/app-key.ts';
import { infraAvailable, infraConfig, withGithubDestination, withStoredKeys } from '../app/lib/.server/infra/config.ts';
import { InfraError } from '../app/lib/.server/infra/errors.ts';
import { createGithubExportHandler, recordExportFailure } from '../app/lib/.server/infra/github-export.ts';
import { GitHubClient, tokenAuth } from '../app/lib/.server/infra/github.ts';
import { sqlHostingStore } from '../app/lib/.server/infra/hosting-store.ts';
import { runNext, sqlJobQueue } from '../app/lib/.server/infra/jobs.ts';
import { sqlOperationStore } from '../app/lib/.server/infra/operations.ts';
import { createProvisionHandlers, recordJobFailure } from '../app/lib/.server/infra/provision.ts';
import { RailwayProvider } from '../app/lib/.server/infra/railway.ts';
import { ensureInfraSchema } from '../app/lib/.server/infra/schema.ts';
import { sqlInfraStore } from '../app/lib/.server/infra/store.ts';
import { appAddressConfig } from '../apphost/app-address.mjs';
import { DEFAULT_ORG_ID, singleTenancy } from '../apphost/tenancy.mjs';

export const VERSION = '1';

const sleepFor = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** Same advisory lock as the Studio's schema setup, so whichever starts first creates the tables. */
export async function prepareSchema(sql) {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727001)`;
    await ensureInfraSchema(tx);
  });
}

/** Railway and GitHub clients from the current keys (an admin may change them at any time). */
export function providersFrom(sql, env, transport) {
  return async () => {
    const config = infraConfig(await withStoredKeys(sql, env));

    if (!infraAvailable(config)) {
      throw new InfraError(
        'configuration',
        'Railway and GitHub must both be connected before apps can get their own hosting. An admin can add them in Workspace keys.',
      );
    }

    const github = new GitHubClient({ auth: tokenAuth(config.githubToken), transport });
    const saved = await sqlHostingStore(sql).loadWorkspace();
    const resolved = await withGithubDestination(config, saved.github, async () => (await github.whoAmI()).login);

    return {
      config: resolved,
      railway: new RailwayProvider({ token: config.railwayToken, workspaceId: config.railwayWorkspaceId, transport }),
      github,
    };
  };
}

/** GitHub client for saving code (the "code" slot): only the GitHub token is needed. */
export function githubFrom(sql, env, transport) {
  return async () => {
    const config = infraConfig(await withStoredKeys(sql, env));

    if (!config.githubToken) {
      throw new InfraError(
        'configuration',
        'GitHub is not connected. An admin can connect it in Settings → Where your apps go.',
      );
    }

    return new GitHubClient({ auth: tokenAuth(config.githubToken), transport });
  };
}

/**
 * DEVR_CONNECTIONS_URL and DEVR_APP_KEY for an app with its own server
 * that declares connections (devr.json); {} otherwise.
 */
export function connectionVariablesFrom(sql, env) {
  return async (projectId, appEnv) => {
    const masterKey = env.TEAM_SECRET_KEY ?? '';

    // The bare app host (APP_HOST_URL, or https://<APP_HOST_DOMAIN>): where app servers call connections.
    const appHostUrl = appAddressConfig(env).base;

    if (masterKey.length < 32 || !appHostUrl) {
      return {};
    }

    const [row] = await sql`
      select a.id from studio_apps a join studio_app_manifests m on m.app_id = a.id
      where a.project_id = ${projectId}`.catch(() => []);

    return row ? connectionVariables({ masterKey, appId: row.id, env: appEnv, appHostUrl }) : {};
  };
}

/**
 * @param sql the job's connection: with `tenancy` (tenancy.mjs) it is scoped to the organization of the job
 *   running now, so a job reads only its organization's keys, hosting and projects
 * @param tenancy createTenancy(...) or singleTenancy(sql); claiming jobs and heartbeats use its system path
 */
export function createWorker({ sql, env, workerId, transport, logger = console, tenancy = singleTenancy(sql) }) {
  const store = sqlInfraStore(sql);
  const queue = sqlJobQueue(tenancy.system);
  const hosting = sqlHostingStore(sql);

  const handlers = {
    ...createProvisionHandlers({
      store,
      operations: sqlOperationStore(sql),
      providers: providersFrom(sql, env, transport),
      connectionVariables: connectionVariablesFrom(sql, env),
    }),
    'github-export': createGithubExportHandler({
      hosting,
      snapshot: (projectId) => store.snapshot(projectId),
      github: githubFrom(sql, env, transport),
    }),
  };

  return {
    queue,
    handlers,
    tick: () =>
      runNext(queue, handlers, {
        workerId,
        logger: { warn: (m, d) => logger.warn(m, d ?? {}), error: (m, d) => logger.error(m, d ?? {}) },

        // Before the Studio added organizations a job has none: everything is the one organization.
        inScope: (job, fn) => tenancy.run(job.orgId ?? DEFAULT_ORG_ID, fn),
        onFailed: async (job, message) => {
          if (job.kind === 'github-export') {
            await recordExportFailure(hosting, job, message);
          } else {
            await recordJobFailure(store, job, message);
          }
        },
      }),
    heartbeat: async () => {
      const system = tenancy.system;
      await system`
        insert into devr_workers (id, seen_at, version) values (${workerId}, now(), ${VERSION})
        on conflict (id) do update set seen_at = now(), version = excluded.version`;
      await system`delete from devr_workers where seen_at < now() - interval '1 day'`;
    },
  };
}

/**
 * Polls for jobs until the signal aborts. Runs jobs back to back while there is
 * work, sleeps `pollMs` when there is none, and backs off when the database is
 * unreachable. `state.lastTick` feeds the health check.
 */
export async function runLoop({
  tick,
  heartbeat,
  signal,
  pollMs = 2000,
  heartbeatMs = 30_000,
  errorBackoffMs = 5000,
  sleep = sleepFor,
  logger = console,
  state = {},
}) {
  let lastHeartbeat = 0;
  let failures = 0;

  while (!signal?.aborted) {
    state.lastTick = Date.now();

    try {
      if (Date.now() - lastHeartbeat >= heartbeatMs) {
        await heartbeat();
        lastHeartbeat = Date.now();
      }

      const ran = await tick();
      failures = 0;

      if (!ran) {
        await sleep(pollMs, signal);
      }
    } catch (error) {
      failures += 1;
      logger.error('Worker loop error', { error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' });
      await sleep(Math.min(errorBackoffMs * 2 ** Math.min(failures - 1, 5), 120_000), signal);
    }
  }
}

/** /healthz: healthy while the loop has ticked recently. */
export function healthHandler(state, staleMs = 180_000) {
  return (request, response) => {
    if (request.url !== '/healthz' && request.url !== '/') {
      response.writeHead(404).end();
      return;
    }

    const fresh = typeof state.lastTick === 'number' && Date.now() - state.lastTick < staleMs;
    response.writeHead(fresh ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ ok: fresh, service: 'devr-worker' }));
  };
}
