import { loadApp } from './app-admin';
import {
  BackupNotFoundError,
  listBackups,
  restoreBackup,
  type BackupSummary,
  type RestoreResult,
} from './app-backups-sql';
import { AppError } from './apps';
import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import { getProjectAccess } from './store';
import { isAdminRole } from '~/lib/team/roles';

/*
 * Backups of a published app's Prod data (Apps → app → Backups). The built-in
 * backend is backed up before every promote and roll back; apps on their own
 * server (Railway) are not backed up by Devr yet, and the page says so.
 */

export type { BackupSummary };

export interface AppBackupsState {
  backups: BackupSummary[];
  canRestore: boolean;

  /** The app runs on its own server with its own database, which Devr can't back up yet. */
  ownServer: boolean;
}

async function canRestore(sql: Sql, user: TeamUser, projectId: string) {
  return isAdminRole(user.role) || (await getProjectAccess(sql, user, projectId)) === 'owner';
}

export async function getAppBackups(sql: Sql, user: TeamUser, slug: unknown): Promise<AppBackupsState> {
  const app = await loadApp(sql, slug);
  const access = await getProjectAccess(sql, user, app.project_id);

  if (access === 'none') {
    throw new AppError('Unknown app.', 404);
  }

  const [infra] = await sql<{ live: boolean }[]>`
    select exists (
      select 1 from project_infra where project_id = ${app.project_id} and status not in ('deleted')
    ) as live`.catch(() => [{ live: false }]);

  return {
    backups: await listBackups(sql, app.id),
    canRestore: isAdminRole(user.role) || access === 'owner',
    ownServer: Boolean(infra?.live),
  };
}

export async function restoreAppBackup(
  sql: Sql,
  user: TeamUser,
  slug: unknown,
  backupId: unknown,
  meta?: RequestMeta,
): Promise<RestoreResult> {
  const app = await loadApp(sql, slug);

  if (!(await canRestore(sql, user, app.project_id))) {
    throw new AppError('Only the project owner or an admin can restore Prod data.', 403);
  }

  if (typeof backupId !== 'string' || !/^[0-9a-f-]{36}$/i.test(backupId)) {
    throw new AppError('Unknown backup.', 404);
  }

  let result: RestoreResult;

  try {
    result = await restoreBackup(sql, { appId: app.id, backupId, userId: user.id, userName: user.name });
  } catch (error) {
    if (error instanceof BackupNotFoundError) {
      throw new AppError(error.message, 404);
    }

    throw error;
  }

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'app.restore',
    target: `${app.slug} prod: data restored from a backup`,
    ip: meta?.ip,
    detail: {
      backup: backupId,
      users: result.users,
      records: result.records,
      files: result.files,
      missingFiles: result.missingFiles,
      safetyBackup: result.safetyBackup?.id ?? null,
    },
  });

  return result;
}
