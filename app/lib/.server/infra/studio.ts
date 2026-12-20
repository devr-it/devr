import { infraAvailable, infraConfig, missingKeys } from './config';
import { InfraError } from './errors';
import { opaqueRef } from './http';
import { cancelJobs, enqueueJob, type JobKind } from './jobs';
import { ARCHIVE_GRACE_MS, isValidDomain } from './provision';
import { RailwayProvider, type Deployment, type LogLine } from './railway';
import { rowToInfra, sqlInfraStore, type InfraRow } from './store';
import { AppError, ensureApp, resolveProject } from '~/lib/.server/team/apps';
import type { TeamUser } from '~/lib/.server/team/auth';
import { audit, type RequestMeta } from '~/lib/.server/team/security';
import type { Sql, TeamEnv } from '~/lib/.server/team/sql';
import { getProjectAccess, type ProjectAccess } from '~/lib/.server/team/store';
import {
  deployLabel,
  infraSteps,
  isDatabaseKind,
  TASK_LABELS,
  type InfraDeployment,
  type InfraDetails,
  type InfraSummary,
  type InfraTask,
  type InfraView,
} from '~/lib/team/infra';
import {
  checkMigrations,
  explainFinding,
  migrationFilesFrom,
  safeMigrationPrompt,
  type MigrationReview,
} from '~/lib/team/migration-safety';
import { isAdminRole } from '~/lib/team/roles';

/*
 * The Studio's side of own hosting: read status for the browser, and turn
 * requests into jobs for the worker. Nothing here waits on Railway or GitHub
 * except the read-only deployment list and logs on the app's page.
 *
 * The browser only ever receives statuses, addresses and wording: no provider
 * ids, tokens or raw provider messages (deployments are referred to by an
 * opaque reference).
 */

/** Debounce for build-turn commits: a burst of checkpoints becomes one commit. */
export const DEV_SYNC_DELAY_MS = 20_000;

const ACTIVE_STATUSES = ['queued', 'provisioning', 'live', 'needs_attention'];

/** Publishing on own hosting changes what customers see: owner or admin, like promoting to Prod. */
function canManage(user: TeamUser, access: ProjectAccess, ownerId: string | null) {
  return isAdminRole(user.role) || access === 'owner' || ownerId === user.id || ownerId === null;
}

export async function access(sql: Sql, user: TeamUser, projectKey: unknown) {
  const project = await resolveProject(sql, projectKey);
  const level = await getProjectAccess(sql, user, project.id);

  if (level === 'none') {
    throw new AppError('Unknown project.', 404);
  }

  return {
    project,
    level,
    canEdit: level === 'owner' || level === 'edit',
    canManage: canManage(user, level, project.owner_id),
  };
}

function requireManage(allowed: boolean) {
  if (!allowed) {
    throw new AppError('Only the project owner or an admin can change the live app.', 403);
  }
}

async function workerOnline(sql: Sql): Promise<boolean> {
  const [row] = await sql<{ online: boolean }[]>`
    select exists (select 1 from devr_workers where seen_at > now() - interval '2 minutes') as online`;

  return Boolean(row?.online);
}

async function liveCount(sql: Sql): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from project_infra where status in ${sql(ACTIVE_STATUSES)}`;

  return row?.count ?? 0;
}

async function loadRow(sql: Sql, projectId: string): Promise<InfraRow | null> {
  return sqlInfraStore(sql).load(projectId);
}

async function tasks(sql: Sql, projectId: string): Promise<InfraTask[]> {
  const rows = await sql<{ kind: string; status: string; last_error: string | null }[]>`
    select kind, status, last_error from devr_jobs
    where project_id = ${projectId}
      and (status in ('queued', 'running') or (status = 'failed' and finished_at > now() - interval '1 day'))
      and kind <> 'delete-project'
    order by created_at desc limit 5`;

  return rows.map((row) => ({
    kind: row.kind,
    label: TASK_LABELS[row.kind] ?? 'Working',
    state: row.status === 'running' ? 'running' : row.status === 'failed' ? 'failed' : 'waiting',
    message: row.status === 'failed' ? row.last_error : null,
  }));
}

export function summarize(row: InfraRow, taskList: InfraTask[] = []): InfraSummary {
  return {
    status: row.status,
    steps: infraSteps(row.status, row.stage),
    devUrl: row.devUrl,
    liveUrl: row.liveUrl,
    repoUrl: row.repoUrl,
    deploy: { status: row.deployStatus, ...deployLabel(row.deployStatus) },
    lastError: row.lastError,
    liveAt: row.liveAt,
    archivedAt: row.archivedAt,
    deleteAfter: row.deleteAfter,
    domains: row.customDomains.map((item) => ({ domain: item.domain, records: item.records })),
    tasks: taskList,
  };
}

export async function getInfraView(sql: Sql, env: TeamEnv, user: TeamUser, projectKey: unknown): Promise<InfraView> {
  const { project, canEdit, canManage: manage } = await access(sql, user, projectKey);
  const config = infraConfig(env);
  const row = await loadRow(sql, project.id);
  const visible = row && row.status !== 'deleted' ? row : null;

  return {
    available: infraAvailable(config),
    missing: isAdminRole(user.role) ? missingKeys(config) : [],
    workerOnline: await workerOnline(sql),
    canEdit,
    canManage: manage,
    isAdmin: isAdminRole(user.role),
    limit: { used: await liveCount(sql), max: config.maxApps },
    infra: visible ? summarize(visible, await tasks(sql, project.id)) : null,
  };
}

async function record(
  sql: Sql,
  user: TeamUser,
  action: 'infra.provision' | 'infra.change',
  target: string,
  meta?: RequestMeta,
  detail?: Record<string, unknown>,
) {
  await audit(sql, { actorId: user.id, actorEmail: user.email, action, target, ip: meta?.ip, detail });
}

/* ---------- data safety: database updates ---------- */

const NOTHING_TO_REVIEW: MigrationReview = { pending: [], baselineUnknown: false, findings: [], prompt: null };

/** Publishing stopped because a database update would lose data the person has not confirmed losing. */
export class MigrationBlockedError extends AppError {
  readonly review: MigrationReview;

  constructor(review: MigrationReview) {
    super(
      `${review.findings[0]?.explanation ?? 'This update would delete saved data.'} Ask the AI to make the update safe, or confirm that you want to publish anyway.`,
      409,
    );
    this.review = review;
  }
}

/**
 * The new database updates in the project's saved files, checked against what
 * already went to the live database. An app that never went live has an
 * empty database, so there is nothing to lose.
 */
async function reviewMigrations(sql: Sql, row: InfraRow | null): Promise<MigrationReview> {
  if (!row || row.status === 'deleted' || !row.liveAt) {
    return NOTHING_TO_REVIEW;
  }

  const [saved] = await sql<{ snapshot: unknown }[]>`
    select snapshot from team_project_snapshots where chat_id = ${row.projectId} and message_id = ''`;

  const check = checkMigrations(migrationFilesFrom(saved?.snapshot ?? null), row.appliedMigrations, row.liveAt);

  return {
    pending: check.pending,
    baselineUnknown: check.baselineUnknown,
    findings: check.findings.map((finding) => ({ ...finding, explanation: explainFinding(finding) })),
    prompt: check.findings.length > 0 ? safeMigrationPrompt(check.findings) : null,
  };
}

/** GET view=migrations: what Publish would do to the live database (call after saving the latest files). */
export type { MigrationReview };

export async function getMigrationReview(sql: Sql, user: TeamUser, projectKey: unknown): Promise<MigrationReview> {
  const { project } = await access(sql, user, projectKey);

  return reviewMigrations(sql, await loadRow(sql, project.id));
}

/**
 * Publish. The first time, the app gets its own hosting (a provision job);
 * afterwards the latest version is committed to dev and merged to main.
 */
export async function requestPublish(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  options: { note?: unknown; database?: unknown; acknowledged?: unknown },
  meta?: RequestMeta,
): Promise<InfraView> {
  const config = infraConfig(env);

  if (!infraAvailable(config)) {
    throw new AppError(
      'Own hosting is not connected for this workspace. An admin can add Railway and GitHub in Workspace keys.',
      409,
    );
  }

  const { project, canManage: manage } = await access(sql, user, projectKey);
  requireManage(manage);

  const existing = await loadRow(sql, project.id);
  const note = typeof options.note === 'string' ? options.note.trim().slice(0, 200) : '';

  if (existing && existing.status !== 'deleted') {
    if (existing.status === 'archived') {
      throw new AppError('This app is archived. Restore it first.', 409);
    }

    if (existing.status === 'queued' || existing.status === 'provisioning') {
      throw new AppError('This app is still being set up. It will be live in a few minutes.', 409);
    }

    if (existing.status === 'needs_attention') {
      // Setup stopped part-way: trying again resumes it (finished steps are skipped).
      await enqueueJob(sql, {
        kind: 'provision',
        projectId: project.id,
        dedupeKey: `provision:${project.id}`,
        createdBy: user.id,
      });
      await record(sql, user, 'infra.provision', existing.slug, meta, { retry: true });

      return getInfraView(sql, env, user, project.id);
    }

    requireRunning(existing);

    /*
     * A database update that would lose live data goes out only when the person
     * confirmed losing it (typed confirmation in Publish). The worker checks
     * again against the files it actually publishes.
     */
    const review = await reviewMigrations(sql, existing);

    const confirmed = new Set(
      Array.isArray(options.acknowledged)
        ? options.acknowledged.filter((item): item is string => typeof item === 'string')
        : [],
    );

    if (review.findings.some((finding) => !confirmed.has(finding.migration))) {
      throw new MigrationBlockedError(review);
    }

    const acknowledged = [...new Set(review.findings.map((finding) => finding.migration))];

    await enqueueJob(sql, {
      kind: 'publish',
      projectId: project.id,
      dedupeKey: `publish:${project.id}`,
      payload: { ...(note ? { note } : {}), ...(acknowledged.length > 0 ? { acknowledged } : {}) },
      createdBy: user.id,
    });
    await record(sql, user, 'infra.change', existing.slug, meta, {
      change: 'publish',
      ...(acknowledged.length > 0
        ? { dataLossConfirmed: review.findings.map((finding) => `${finding.migration}: ${finding.explanation}`) }
        : {}),
    });

    return getInfraView(sql, env, user, project.id);
  }

  const [snapshot] = await sql<{ ok: boolean }[]>`
    select true as ok from team_project_snapshots where chat_id = ${project.id} and message_id = ''`;

  if (!snapshot) {
    throw new AppError('This project has no saved files yet. Build something first, then publish.', 409);
  }

  const app = await ensureApp(sql, user, project);
  const dbKind = isDatabaseKind(options.database) ? options.database : 'postgres';

  await sql.begin(async (tx) => {
    // Serializes first publishes, so two at once can't both take the last free place.
    await tx`select pg_advisory_xact_lock(727002)`;

    const used = await liveCount(tx as unknown as Sql);

    if (used >= config.maxApps) {
      throw new AppError(
        `This workspace already has ${used} live app${used === 1 ? '' : 's'}, the most it allows. Archive one you no longer need, or ask an admin to raise the limit.`,
        429,
      );
    }

    await tx`
      insert into project_infra (project_id, slug, status, stage, db_kind, created_by)
      values (${project.id}, ${app.slug}, 'queued', 'repo', ${dbKind}, ${user.id})
      on conflict (project_id) do update set
        slug = excluded.slug, status = 'queued', stage = 'repo', db_kind = excluded.db_kind,
        created_by = excluded.created_by, repo_owner = null, repo_name = null, repo_url = null,
        railway_project_id = null, railway_prod_env_id = null, railway_dev_env_id = null,
        railway_app_service_id = null, railway_db_service_id = null, dev_url = null, live_url = null,
        custom_domains = '[]'::jsonb, dev_sha = null, live_sha = null, deploy_status = null, last_error = null,
        live_at = null, archived_at = null, delete_after = null, updated_at = now()`;

    await enqueueJob(tx as unknown as Sql, {
      kind: 'provision',
      projectId: project.id,
      dedupeKey: `provision:${project.id}`,
      createdBy: user.id,
    });
  });

  await record(sql, user, 'infra.provision', app.slug, meta, { database: dbKind });

  return getInfraView(sql, env, user, project.id);
}

/** After a finished build turn: one debounced commit to dev. A no-op until the app has its own hosting. */
export async function requestDevSync(
  sql: Sql,
  user: TeamUser,
  projectKey: unknown,
  messageId: unknown,
): Promise<boolean> {
  const { project, canEdit } = await access(sql, user, projectKey);

  if (!canEdit) {
    return false;
  }

  const row = await loadRow(sql, project.id);

  if (!row || !['provisioning', 'live', 'needs_attention'].includes(row.status) || !row.repoName) {
    return false;
  }

  await enqueueJob(sql, {
    kind: 'sync-dev',
    projectId: project.id,
    dedupeKey: `sync:${project.id}`,
    delayMs: DEV_SYNC_DELAY_MS,
    payload: typeof messageId === 'string' && /^[\w-]{1,120}$/.test(messageId) ? { messageId } : {},
    createdBy: user.id,
  });

  return true;
}

async function requireLive(sql: Sql, projectId: string): Promise<InfraRow> {
  const row = await loadRow(sql, projectId);

  if (!row || row.status === 'deleted') {
    throw new AppError('This app is not published on its own hosting yet.', 404);
  }

  return row;
}

/** A paused app (Devr Cloud) starts by itself; changing it now would start it early. */
function requireRunning(row: InfraRow) {
  if (row.pausedAt && row.status === 'live') {
    throw new AppError(row.lastError ?? 'This app is paused. It starts again by itself.', 409);
  }
}

export type InfraOperation = 'redeploy' | 'rollback' | 'add-domain' | 'archive' | 'restore' | 'retry';

export async function requestInfraChange(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  op: InfraOperation,
  body: Record<string, unknown>,
  meta?: RequestMeta,
): Promise<InfraView> {
  const { project, canManage: manage } = await access(sql, user, projectKey);
  requireManage(manage);

  const row = await requireLive(sql, project.id);

  const enqueue = (kind: JobKind, payload: Record<string, unknown> = {}, dedupeKey: string | null = null) =>
    enqueueJob(sql, { kind, projectId: project.id, payload, dedupeKey, createdBy: user.id });

  switch (op) {
    case 'redeploy': {
      requireRunning(row);

      const environment = body.environment === 'dev' ? 'dev' : 'production';
      await enqueue('redeploy', { environment }, `redeploy:${environment}:${project.id}`);
      break;
    }
    case 'rollback': {
      requireRunning(row);

      if (typeof body.ref !== 'string' || !/^[0-9a-f]{16}$/.test(body.ref)) {
        throw new AppError('Pick a version to go back to.');
      }

      await enqueue('rollback', { ref: body.ref });
      break;
    }
    case 'add-domain': {
      const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase().replace(/\.$/, '') : '';

      if (!isValidDomain(domain)) {
        throw new AppError('Enter a domain like app.example.com.');
      }

      if (row.customDomains.length >= 5) {
        throw new AppError('An app can have up to 5 custom domains.');
      }

      await enqueue('add-domain', { domain }, `domain:${domain}:${project.id}`);
      break;
    }
    case 'archive': {
      if (row.status === 'archived') {
        break;
      }

      const deleteAfter = new Date(Date.now() + ARCHIVE_GRACE_MS).toISOString();
      await sql`
        update project_infra set status = 'archived', archived_at = now(), delete_after = ${deleteAfter}, updated_at = now()
        where project_id = ${project.id}`;
      await cancelJobs(sql, project.id, 'sync-dev');
      await cancelJobs(sql, project.id, 'publish');
      await enqueue('archive', {}, `archive:${project.id}`);
      break;
    }
    case 'restore': {
      if (row.status !== 'archived') {
        throw new AppError('This app is not archived.');
      }

      await cancelJobs(sql, project.id, 'delete-project');
      await cancelJobs(sql, project.id, 'archive');

      // Back to how it was: live if it ever went live, otherwise waiting for setup to be retried.
      await sql`
        update project_infra set status = case when live_url is not null and dev_url is not null then 'live' else 'needs_attention' end,
          archived_at = null, delete_after = null, updated_at = now()
        where project_id = ${project.id}`;

      if (row.liveUrl && row.devUrl) {
        await enqueue('redeploy', { environment: 'production' }, `redeploy:production:${project.id}`);
        await enqueue('redeploy', { environment: 'dev' }, `redeploy:dev:${project.id}`);
      }

      break;
    }
    case 'retry': {
      if (row.status !== 'needs_attention') {
        throw new AppError('Nothing to retry.');
      }

      await enqueue('provision', {}, `provision:${project.id}`);
      break;
    }
    default:
      throw new AppError('Unknown operation.');
  }

  await record(sql, user, 'infra.change', row.slug, meta, { change: op });

  return getInfraView(sql, env, user, project.id);
}

/* ---------- live details for the app's page (read-only) ---------- */

async function describeDeployments(projectId: string, list: Deployment[]): Promise<InfraDeployment[]> {
  const currentIndex = list.findIndex((item) => item.status === 'SUCCESS');

  return Promise.all(
    list.map(async (item, index) => ({
      ref: await opaqueRef(projectId, item.id),
      status: item.status,
      ...deployLabel(item.status === 'REMOVED' ? 'REMOVED' : item.status),
      createdAt: item.createdAt,
      message: item.commitMessage,
      current: index === currentIndex,
    })),
  );
}

function railwayFor(env: TeamEnv): RailwayProvider {
  const config = infraConfig(env);

  return new RailwayProvider({
    token: config.railwayToken,
    workspaceId: config.railwayWorkspaceId,
    timeoutMs: 10_000,
    retries: 0,
  });
}

export async function getInfraDetails(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
): Promise<InfraDetails> {
  const { project } = await access(sql, user, projectKey);
  const row = await requireLive(sql, project.id);

  if (!row.railwayProjectId || !row.railwayAppServiceId || !row.railwayProdEnvId || !row.railwayDevEnvId) {
    return { production: [], dev: [] };
  }

  const railway = railwayFor(env);

  const scope = (environmentId: string) => ({
    projectId: row.railwayProjectId!,
    environmentId,
    serviceId: row.railwayAppServiceId!,
  });

  try {
    const [production, dev] = await Promise.all([
      railway.deployments(scope(row.railwayProdEnvId), 8),
      railway.deployments(scope(row.railwayDevEnvId), 5),
    ]);

    return {
      production: await describeDeployments(project.id, production),
      dev: await describeDeployments(project.id, dev),
    };
  } catch (error) {
    throw new AppError(error instanceof InfraError ? error.message : 'Could not reach the hosting provider.', 502);
  }
}

/** The last lines the app printed (owner or admin): what to show when a version didn't start. */
export async function getInfraLogs(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  environment: unknown,
): Promise<{ lines: LogLine[] }> {
  const { project, canManage: manage } = await access(sql, user, projectKey);
  requireManage(manage);

  const row = await requireLive(sql, project.id);
  const environmentId = environment === 'dev' ? row.railwayDevEnvId : row.railwayProdEnvId;

  if (!row.railwayProjectId || !row.railwayAppServiceId || !environmentId) {
    return { lines: [] };
  }

  const railway = railwayFor(env);

  try {
    const latest = await railway.latestDeployment({
      projectId: row.railwayProjectId,
      environmentId,
      serviceId: row.railwayAppServiceId,
    });

    if (!latest) {
      return { lines: [] };
    }

    const logs = await railway.logs(latest.id, 80);
    const failed = latest.status === 'FAILED';

    return { lines: (failed && logs.runtime.length === 0 ? logs.build : logs.runtime).slice(-80) };
  } catch (error) {
    throw new AppError(error instanceof InfraError ? error.message : 'Could not reach the hosting provider.', 502);
  }
}

/** Own-hosting status for the Apps list, keyed by app id: one query for all apps. */
export async function infraByApp(sql: Sql, appIds: string[]): Promise<Record<string, InfraSummary>> {
  if (appIds.length === 0) {
    return {};
  }

  const rows = await sql<Record<string, unknown>[]>`
    select a.id as app_id, i.* from studio_apps a join project_infra i on i.project_id = a.project_id
    where a.id in ${sql(appIds)} and i.status <> 'deleted'`;

  return Object.fromEntries(rows.map((row) => [String(row.app_id), summarize(rowToInfra(row))]));
}

/**
 * A deleted project's app is archived, not destroyed: its servers stop now and
 * its hosting is removed after 7 days by the worker.
 */
export async function archiveInfraForDeletedProjects(sql: Sql, projectIds: string[], user: TeamUser): Promise<void> {
  if (projectIds.length === 0) {
    return;
  }

  const deleteAfter = new Date(Date.now() + ARCHIVE_GRACE_MS).toISOString();

  const archived = await sql<{ project_id: string; slug: string }[]>`
    update project_infra set status = 'archived', archived_at = now(), delete_after = ${deleteAfter}, updated_at = now()
    where project_id in ${sql(projectIds)} and status in ${sql(ACTIVE_STATUSES)}
    returning project_id, slug`;

  for (const row of archived) {
    await enqueueJob(sql, {
      kind: 'archive',
      projectId: row.project_id,
      dedupeKey: `archive:${row.project_id}`,
      createdBy: user.id,
    });
    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'infra.change',
      target: row.slug,
      detail: { change: 'archive', reason: 'project deleted' },
    });
  }
}
