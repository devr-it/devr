import { loadWorkspaceConnectors } from './connectors';
import { recentServerErrors } from './error-log';
import { isTeamModeConfigured, withSql, type Sql, type TeamEnv } from './sql';
import { setByEnvironment } from './workspace-keys';
import { connectionStatuses } from '~/lib/.server/hosting/service';
import { infraAvailable, infraConfig } from '~/lib/.server/infra/config';
import { editionName } from '~/lib/edition';
import { appAddressConfig, appAddressSummary } from '~/lib/team/app-address';
import type { HelpCheck, HelpConnection, HelpProvider, HelpReport } from '~/lib/team/help';
import { CONNECTIONS } from '~/lib/team/hosting';
import { hasUsableValue, WORKSPACE_SERVICES } from '~/lib/team/workspace-keys';

/*
 * The Studio's own health for Settings → Help. Everyone sees the parts
 * (database, app host, worker) and which AI services have a key; admins also
 * see connectors, hosting connections and the last server errors. Answers
 * carry names and statuses only, never a key, token or connection string.
 * On Devr Cloud the platform runs all of that, so a customer gets only whether
 * Devr and their published apps answer.
 */

const APP_HOST_TIMEOUT_MS = 3_000;
const WORKER_FRESH_MS = 2 * 60_000;

declare const __APP_VERSION: string;
declare const __COMMIT_HASH: string;

export function buildInfo(): { version: string; commit: string } {
  return {
    version: typeof __APP_VERSION === 'string' && __APP_VERSION ? __APP_VERSION : 'development',
    commit: typeof __COMMIT_HASH === 'string' && __COMMIT_HASH ? __COMMIT_HASH : 'unknown',
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The address the Studio itself uses to reach the app host (inside Docker that is not the public one). */
export function appHostProbeUrl(env: TeamEnv): string | null {
  const candidates = [env.APP_HOST_INTERNAL_URL, appAddressConfig(env).base];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim().replace(/\/+$/, '');
    }
  }

  return null;
}

export async function checkAppHost(env: TeamEnv, fetcher: Fetch = fetch): Promise<HelpCheck> {
  const base = appHostProbeUrl(env);
  const label = 'App host';

  if (!base) {
    return {
      id: 'apphost',
      label,
      status: env.DATABASE_URL ? 'problem' : 'off',
      detail: env.DATABASE_URL
        ? 'APP_HOST_DOMAIN and APP_HOST_URL are not set, so published apps have nowhere to go. Set APP_HOST_DOMAIN (each app its own address) or APP_HOST_URL.'
        : 'Not used in single-person mode.',
    };
  }

  try {
    const response = await fetcher(`${base}/healthz`, {
      signal: AbortSignal.timeout(APP_HOST_TIMEOUT_MS),
      redirect: 'manual',
    });

    if (response.ok) {
      return { id: 'apphost', label, status: 'ok', detail: 'Answering. Published apps can be served.' };
    }

    return {
      id: 'apphost',
      label,
      status: 'problem',
      detail: `Answered with status ${response.status}. Check that the app host service is running.`,
    };
  } catch {
    return {
      id: 'apphost',
      label,
      status: 'problem',
      detail:
        'Not reachable from the Studio. Check that the app host is running (docker compose ps). In Docker, set APP_HOST_INTERNAL_URL=http://apphost:8080.',
    };
  }
}

/** Own address per app, or one shared origin (only for trusted apps). */
export function checkAppAddresses(env: TeamEnv): HelpCheck {
  const summary = appAddressSummary(env);
  const label = 'App addresses';

  if (summary.mode === 'own') {
    return {
      id: 'appaddresses',
      label,
      status: 'ok',
      detail: `Each app has its own address (${summary.example}), so apps can’t reach each other’s sign-ins or data.`,
    };
  }

  if (summary.mode === 'shared') {
    return {
      id: 'appaddresses',
      label,
      status: 'problem',
      detail: `Shared origin — only for trusted apps. Every app lives under one address (${summary.example}), so one app’s code could act as its visitors in another app. Set APP_HOST_DOMAIN with a wildcard domain to give each app its own address (TEAM_MODE.md, “Give each app its own address”).`,
    };
  }

  return { id: 'appaddresses', label, status: 'off', detail: 'No app host address is set yet.' };
}

export async function checkDatabase(sql: Sql): Promise<HelpCheck> {
  const started = Date.now();

  try {
    await sql`select 1`;
    return {
      id: 'database',
      label: 'Studio database',
      status: 'ok',
      detail: `Answering (${Date.now() - started} ms).`,
    };
  } catch {
    return {
      id: 'database',
      label: 'Studio database',
      status: 'problem',
      detail: 'Not answering. Check that Postgres is running and DATABASE_URL is right.',
    };
  }
}

/** Last heartbeat from the background worker; it is only needed for own hosting (Railway + GitHub). */
export function describeWorker(lastSeen: Date | null, needed: boolean, now = Date.now()): HelpCheck {
  const label = 'Background worker';

  if (lastSeen && now - lastSeen.getTime() <= WORKER_FRESH_MS) {
    return { id: 'worker', label, status: 'ok', detail: `Running (last heartbeat ${ago(now - lastSeen.getTime())}).` };
  }

  const when = lastSeen ? `Last heartbeat ${ago(now - lastSeen.getTime())}.` : 'No heartbeat yet.';

  return needed
    ? {
        id: 'worker',
        label,
        status: 'problem',
        detail: `${when} Own hosting is connected, so publishing waits until the worker runs (docker compose up -d worker).`,
      }
    : {
        id: 'worker',
        label,
        status: 'off',
        detail: `${when} Only needed for own hosting on Railway and GitHub.`,
      };
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));

  if (seconds < 90) {
    return `${seconds} s ago`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 90) {
    return `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

async function lastWorkerHeartbeat(sql: Sql): Promise<Date | null> {
  const [row] = await sql<{ seen_at: Date | null }[]>`select max(seen_at) as seen_at from devr_workers`;
  return row?.seen_at ? new Date(row.seen_at) : null;
}

/** Which AI services have a key, by name. Admins also learn whether it is set on the server or saved here. */
export function aiProviders(env: Record<string, unknown>, isAdmin: boolean): HelpProvider[] {
  return WORKSPACE_SERVICES.filter((service) => service.group === 'ai').map((service) => {
    const field = service.fields[0];
    const configured = hasUsableValue(env[field.name]);
    const provider: HelpProvider = { name: service.name, configured };

    if (isAdmin) {
      provider.source = !configured ? 'none' : setByEnvironment(env, field.name) ? 'environment' : 'saved';
    }

    return provider;
  });
}

export function hostingConnections(env: Record<string, unknown>): HelpConnection[] {
  return connectionStatuses(env)
    .filter((status) => !CONNECTIONS.find((info) => info.id === status.id)?.comingSoon)
    .map((status) => ({
      label: CONNECTIONS.find((info) => info.id === status.id)?.label ?? status.id,
      connected: status.connected,
      missing: status.missing,
    }));
}

async function connectorCounts(env: TeamEnv): Promise<{ enabled: number; disabled: number } | null> {
  try {
    const connectors = await loadWorkspaceConnectors(env);

    return {
      enabled: Object.keys(connectors.mcpConfig.mcpServers ?? {}).length,
      disabled: Object.keys(connectors.disabledServers ?? {}).length,
    };
  } catch {
    return null;
  }
}

const NOT_ANSWERING = 'Not answering right now. Try again in a few minutes.';

/** What each check means to a Devr Cloud customer; the other parts are the platform's own business. */
const CUSTOMER_CHECKS: Partial<Record<HelpCheck['id'], { label: string; ok: string }>> = {
  database: { label: 'Your projects', ok: 'Devr can open and save them.' },
  apphost: { label: 'Your published apps', ok: 'People can open them.' },
};

function customerChecks(checks: HelpCheck[]): HelpCheck[] {
  return checks.flatMap(({ id, status }) => {
    const words = CUSTOMER_CHECKS[id];

    return words ? [{ id, label: words.label, status, detail: status === 'ok' ? words.ok : NOT_ANSWERING }] : [];
  });
}

export async function helpReport(
  env: TeamEnv,
  options: { isAdmin: boolean; fetcher?: Fetch; now?: Date },
): Promise<HelpReport> {
  if (editionName(env) !== 'cloud') {
    return fullReport(env, options);
  }

  // Without the admin parts: server errors, connections and keys belong to the platform.
  const report = await fullReport(env, { ...options, isAdmin: false });

  return { ...report, cloud: true, isAdmin: options.isAdmin, checks: customerChecks(report.checks), aiProviders: [] };
}

async function fullReport(
  env: TeamEnv,
  options: { isAdmin: boolean; fetcher?: Fetch; now?: Date },
): Promise<HelpReport> {
  const teamMode = isTeamModeConfigured(env);
  const isAdmin = teamMode && options.isAdmin;
  const now = options.now ?? new Date();
  const appHost = checkAppHost(env, options.fetcher);

  let checks: HelpCheck[];
  let recentErrors: HelpReport['recentErrors'] = null;

  if (teamMode) {
    const needed = infraAvailable(infraConfig(env));

    const fromDb = await withSql(env, async (sql) => {
      const database = await checkDatabase(sql);

      if (database.status !== 'ok') {
        return { database, worker: describeWorker(null, needed, now.getTime()), errors: null };
      }

      const worker = describeWorker(await lastWorkerHeartbeat(sql).catch(() => null), needed, now.getTime());

      const errors = isAdmin ? await recentServerErrors(sql).catch(() => []) : null;

      return { database, worker, errors };
    }).catch(() => ({
      database: {
        id: 'database',
        label: 'Studio database',
        status: 'problem',
        detail: 'Not answering. Check that Postgres is running and DATABASE_URL is right.',
      } satisfies HelpCheck,
      worker: describeWorker(null, needed, now.getTime()),
      errors: isAdmin ? [] : null,
    }));

    checks = [fromDb.database, await appHost, checkAppAddresses(env), fromDb.worker];
    recentErrors = fromDb.errors;
  } else {
    checks = [
      { id: 'database', label: 'Studio database', status: 'off', detail: 'Not used in single-person mode.' },
      await appHost,
      { id: 'worker', label: 'Background worker', status: 'off', detail: 'Not used in single-person mode.' },
    ];
  }

  return {
    ...buildInfo(),
    teamMode,
    isAdmin,
    checkedAt: now.toISOString(),
    checks,
    aiProviders: aiProviders(env, isAdmin),
    connectors: isAdmin ? await connectorCounts(env) : null,
    hosting: isAdmin ? hostingConnections(env) : null,
    recentErrors,
  };
}
