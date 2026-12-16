import { snapshotProd, type BackupSummary } from './app-backups-sql';
import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import type { Sql, TeamEnv } from './sql';
import { getProjectAccess as getProjectAccessSafe, requireProjectAccess, StoreError } from './store';
import { appAddress, appAddressConfig, appApiUrl } from '~/lib/team/app-address';
import { parseBackendConfig, type BackendConfig } from '~/lib/team/backend-config';
import { CONNECTIONS_FILE, parseManifest } from '~/lib/team/connections';
import { isAdminRole } from '~/lib/team/roles';
import { buildReport, type SecurityReport } from '~/lib/team/security-scan';

/*
 * Published apps. Studio stores immutable releases (built files) in Postgres and
 * points each app's dev and prod environment at one of them. The app host
 * service (apphost/) serves those files on its own domain. Addresses come from
 * ~/lib/team/app-address (apphost/app-address.mjs):
 *   APP_HOST_DOMAIN set: https://<slug>.<domain>/ and https://<slug>--dev.<domain>/
 *   otherwise:           <APP_HOST_URL>/<slug>/ and <APP_HOST_URL>/_dev/<slug>/
 */

export class AppError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type AppEnv = 'dev' | 'prod';

export const PUBLISH_LIMITS = {
  maxFiles: 3000,
  maxTotalBytes: 60 * 1024 * 1024,
  maxFileBytes: 20 * 1024 * 1024,
  keepReleases: 20,
} as const;

const RESERVED_SLUGS = new Set(['_dev', '_api', 'api', 'healthz', 'assets', 'static', 'admin', 'login', 'www']);

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');

  return slug && !RESERVED_SLUGS.has(slug) ? slug : `app-${slug || 'new'}`.slice(0, 40);
}

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json',
  txt: 'text/plain; charset=utf-8',
  xml: 'application/xml',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
};

export function contentTypeFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

/** "dist/./a/../b.js" style paths are rejected; returns a clean relative path. */
export function normalizePublishPath(raw: string): string {
  const path = raw.replace(/\\/g, '/').replace(/^\/+/, '');

  if (!path || path.length > 500 || path.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    throw new AppError(`Invalid file path: ${raw.slice(0, 120)}`);
  }

  return path;
}

export interface PublishFile {
  path: string;
  data: string; // base64
}

export function decodePublishFiles(files: unknown): { path: string; bytes: Uint8Array; type: string }[] {
  if (!Array.isArray(files) || files.length === 0) {
    throw new AppError('Nothing to publish: the build produced no files.');
  }

  if (files.length > PUBLISH_LIMITS.maxFiles) {
    throw new AppError(`Too many files (${files.length}). The limit is ${PUBLISH_LIMITS.maxFiles}.`);
  }

  let total = 0;

  const seen = new Set<string>();

  const decoded = files.map((file) => {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || typeof file.data !== 'string') {
      throw new AppError('Malformed file list.');
    }

    const path = normalizePublishPath(file.path);

    if (seen.has(path)) {
      throw new AppError(`Duplicate file: ${path}`);
    }

    seen.add(path);

    let bytes: Uint8Array;

    try {
      bytes = Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0));
    } catch {
      throw new AppError(`File is not valid base64: ${path}`);
    }

    if (bytes.byteLength > PUBLISH_LIMITS.maxFileBytes) {
      throw new AppError(`${path} is larger than ${PUBLISH_LIMITS.maxFileBytes / 1024 / 1024} MB.`);
    }

    total += bytes.byteLength;

    return { path, bytes, type: contentTypeFor(path) };
  });

  if (total > PUBLISH_LIMITS.maxTotalBytes) {
    throw new AppError(`The build is ${(total / 1024 / 1024).toFixed(1)} MB; the limit is 60 MB.`);
  }

  if (!seen.has('index.html')) {
    throw new AppError('The build has no index.html at its root, so there is nothing to open.');
  }

  return decoded;
}

/* ---------- state ---------- */

export interface AppReleaseInfo {
  id: string;
  number: number;
  note: string | null;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  createdBy: string | null;
}

export interface AppState {
  app: { id: string; slug: string; name: string } | null;
  envs: Partial<Record<AppEnv, { releaseId: string; number: number; updatedAt: string; url: string | null }>>;
  releases: AppReleaseInfo[];
  canManageProd: boolean;
  hostConfigured: boolean;
  backend: { configured: boolean; devApi: string | null; prodHasBackend: boolean };

  /** Security check of the release on Dev: what promoting would put on Prod. */
  devSecurity: SecurityReport | null;
  isAdmin: boolean;
}

/** The public address of an app (null when no app host is set). */
export function appUrl(env: TeamEnv, slug: string, appEnv: AppEnv): string | null {
  return appAddress(appAddressConfig(env), slug, appEnv);
}

/** Whether published apps have an address at all (APP_HOST_URL or APP_HOST_DOMAIN). */
export function appHostConfigured(env: TeamEnv): boolean {
  return Boolean(appAddressConfig(env).base);
}

/** Publishing, promoting and backend changes need edit access to the project. */
async function requireEdit(sql: Sql, user: TeamUser, projectId: string) {
  try {
    await requireProjectAccess(sql, user, projectId, 'edit');
  } catch (error) {
    if (error instanceof StoreError) {
      throw new AppError(error.message, error.status);
    }

    throw error;
  }
}

export async function resolveProject(sql: Sql, projectKey: unknown) {
  if (typeof projectKey !== 'string' || !projectKey || projectKey.length > 200) {
    throw new AppError('Unknown project.');
  }

  const [project] = await sql<{ id: string; description: string | null; owner_id: string | null }[]>`
    select id, description, owner_id from team_projects where id = ${projectKey} or url_id = ${projectKey}
    order by (id = ${projectKey}) desc limit 1`;

  if (!project) {
    throw new AppError('Save the project first (send at least one message), then publish.', 404);
  }

  return project;
}

function canManageProd(user: TeamUser, ownerId: string | null) {
  return isAdminRole(user.role) || ownerId === user.id || ownerId === null;
}

export async function getAppState(sql: Sql, env: TeamEnv, user: TeamUser, projectKey: unknown): Promise<AppState> {
  const project = await resolveProject(sql, projectKey);

  if ((await getProjectAccessSafe(sql, user, project.id)) === 'none') {
    throw new AppError('Unknown project.', 404);
  }

  const [app] = await sql<{ id: string; slug: string; name: string }[]>`
    select id, slug, name from studio_apps where project_id = ${project.id}`;

  const state: AppState = {
    app: app ?? null,
    envs: {},
    releases: [],
    canManageProd: canManageProd(user, project.owner_id),
    hostConfigured: appHostConfigured(env),
    backend: { configured: false, devApi: null, prodHasBackend: false },
    devSecurity: null,
    isAdmin: isAdminRole(user.role),
  };

  if (!app) {
    return state;
  }

  const [backend] = await sql<{ configured: boolean; prod_has_backend: boolean }[]>`
    select exists (select 1 from studio_app_backends where app_id = ${app.id}) as configured,
      exists (
        select 1 from studio_app_envs e join studio_app_releases r on r.id = e.release_id
        where e.app_id = ${app.id} and e.env = 'prod' and r.backend is not null
      ) as prod_has_backend`;

  state.backend = {
    configured: backend.configured,
    devApi: appApiUrl(appAddressConfig(env), app.slug, 'dev'),
    prodHasBackend: backend.prod_has_backend,
  };

  const [devRelease] = await sql<{ id: string }[]>`
    select release_id as id from studio_app_envs where app_id = ${app.id} and env = 'dev'`;

  if (devRelease) {
    state.devSecurity = await releaseSecurity(sql, devRelease.id);
  }

  const envs = await sql<{ env: AppEnv; release_id: string; number: number; updated_at: string }[]>`
    select e.env, e.release_id, r.number, e.updated_at
    from studio_app_envs e join studio_app_releases r on r.id = e.release_id
    where e.app_id = ${app.id}`;

  for (const row of envs) {
    state.envs[row.env] = {
      releaseId: row.release_id,
      number: row.number,
      updatedAt: row.updated_at,
      url: appUrl(env, app.slug, row.env),
    };
  }

  const releases = await sql<
    {
      id: string;
      number: number;
      note: string | null;
      file_count: number;
      total_bytes: string;
      created_at: string;
      created_by: string | null;
    }[]
  >`
    select r.id, r.number, r.note, r.file_count, r.total_bytes, r.created_at, u.name as created_by
    from studio_app_releases r left join team_users u on u.id = r.created_by
    where r.app_id = ${app.id}
    order by r.number desc
    limit ${PUBLISH_LIMITS.keepReleases}`;

  state.releases = releases.map((row) => ({
    id: row.id,
    number: row.number,
    note: row.note,
    fileCount: row.file_count,
    totalBytes: Number(row.total_bytes),
    createdAt: row.created_at,
    createdBy: row.created_by,
  }));

  return state;
}

/* ---------- security check ---------- */

/** The stored report of a release; releases from before the check are scanned once now. */
async function releaseSecurity(sql: Sql, releaseId: string): Promise<SecurityReport> {
  const [row] = await sql<{ security: SecurityReport | null; backend: BackendConfig | null }[]>`
    select security, backend from studio_app_releases where id = ${releaseId}`;

  if (row?.security) {
    return row.security;
  }

  const files = await sql<{ path: string; content: Uint8Array }[]>`
    select path, content from studio_app_files where release_id = ${releaseId}`;
  const report = buildReport(
    files.map((file) => ({ path: file.path, bytes: new Uint8Array(file.content) })),
    row?.backend,
  );

  await sql`update studio_app_releases set security = ${sql.json(report as unknown as Parameters<Sql['json']>[0])} where id = ${releaseId}`;

  return report;
}

/* ---------- publish / promote / rollback ---------- */

/**
 * Before Prod runs another release: keep a copy of its data (users, records,
 * file details), restorable from the app's page. If the copy fails, Prod is
 * not changed.
 */
async function backupBeforeProdChange(
  sql: Sql,
  user: TeamUser,
  appId: string,
  reason: 'publish' | 'rollback',
): Promise<BackupSummary | null> {
  const [current] = await sql<{ number: number }[]>`
    select r.number from studio_app_envs e join studio_app_releases r on r.id = e.release_id
    where e.app_id = ${appId} and e.env = 'prod'`;

  try {
    return await snapshotProd(sql, {
      appId,
      reason,
      releaseNumber: current?.number ?? null,
      userId: user.id,
      userName: user.name,
    });
  } catch (error) {
    console.error('Prod backup failed', error instanceof Error ? error.message : error);
    throw new AppError('Devr couldn’t back up the live data first, so nothing was changed. Try again.', 503);
  }
}

export async function ensureApp(sql: Sql, user: TeamUser, project: { id: string; description: string | null }) {
  const [existing] = await sql<{ id: string; slug: string }[]>`
    select id, slug from studio_apps where project_id = ${project.id}`;

  if (existing) {
    return existing;
  }

  const name = (project.description || 'Untitled app').slice(0, 120);
  const base = slugify(name);

  for (let attempt = 0; attempt < 50; attempt++) {
    // No "--" from a cut at a hyphen: "<slug>--dev" is how a Dev address is spelled.
    const slug = attempt === 0 ? base : `${base.slice(0, 36).replace(/-+$/, '')}-${attempt + 1}`;

    const [created] = await sql<{ id: string; slug: string }[]>`
      insert into studio_apps (project_id, slug, name, created_by)
      values (${project.id}, ${slug}, ${name}, ${user.id})
      on conflict do nothing
      returning id, slug`;

    if (created) {
      return created;
    }

    const [raced] = await sql<{ id: string; slug: string }[]>`
      select id, slug from studio_apps where project_id = ${project.id}`;

    if (raced) {
      return raced;
    }
  }

  throw new AppError('Could not pick a unique address for this app.');
}

export async function publishToDev(
  sql: Sql,
  user: TeamUser,
  projectKey: unknown,
  files: unknown,
  note: unknown,
  meta?: RequestMeta,
) {
  const decoded = decodePublishFiles(files);
  const project = await resolveProject(sql, projectKey);
  await requireEdit(sql, user, project.id);

  const app = await ensureApp(sql, user, project);
  const totalBytes = decoded.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 200) || null : null;

  const release = await sql.begin(async (tx) => {
    // Serializes release numbering per app.
    await tx`select 1 from studio_apps where id = ${app.id} for update`;

    const [{ next }] = await tx<{ next: number }[]>`
      select coalesce(max(number), 0) + 1 as next from studio_app_releases where app_id = ${app.id}`;

    const [backendRow] = await tx<{ config: BackendConfig }[]>`
      select config from studio_app_backends where app_id = ${app.id}`;

    const security = buildReport(decoded, backendRow?.config);

    const [created] = await tx<{ id: string; number: number }[]>`
      insert into studio_app_releases (app_id, number, note, file_count, total_bytes, created_by, backend, security)
      values (${app.id}, ${next}, ${cleanNote}, ${decoded.length}, ${totalBytes}, ${user.id},
        ${backendRow ? tx.json(backendRow.config as unknown as Parameters<Sql['json']>[0]) : null},
        ${tx.json(security as unknown as Parameters<Sql['json']>[0])})
      returning id, number`;

    for (let index = 0; index < decoded.length; index += 50) {
      const chunk = decoded.slice(index, index + 50).map((file) => ({
        release_id: created.id,
        path: file.path,
        content_type: file.type,
        content: Buffer.from(file.bytes),
      }));

      await tx`insert into studio_app_files ${tx(chunk)}`;
    }

    await tx`
      insert into studio_app_envs (app_id, env, release_id, updated_by)
      values (${app.id}, 'dev', ${created.id}, ${user.id})
      on conflict (app_id, env) do update set release_id = excluded.release_id,
        updated_by = excluded.updated_by, updated_at = now()`;

    return created;
  });

  await pruneReleases(sql, app.id);
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'app.publish',
    target: `${app.slug} #${release.number}`,
    ip: meta?.ip,
  });

  return release;
}

export async function promoteToProd(
  sql: Sql,
  user: TeamUser,
  projectKey: unknown,
  meta?: RequestMeta,
  overrideSecurity = false,
) {
  const project = await resolveProject(sql, projectKey);

  if (!canManageProd(user, project.owner_id)) {
    throw new AppError('Only the project owner or an admin can promote to Prod.', 403);
  }

  const [dev] = await sql<{ app_id: string; slug: string; release_id: string; number: number }[]>`
    select a.id as app_id, a.slug, e.release_id, r.number
    from studio_apps a
    join studio_app_envs e on e.app_id = a.id and e.env = 'dev'
    join studio_app_releases r on r.id = e.release_id
    where a.project_id = ${project.id}`;

  if (!dev) {
    throw new AppError('Publish to Dev first. Prod always receives the exact release tested on Dev.');
  }

  const security = await releaseSecurity(sql, dev.release_id);
  const overridden = security.critical > 0 && overrideSecurity && isAdminRole(user.role);

  if (security.critical > 0 && !overridden) {
    throw new AppError(
      `The security check found ${security.critical} critical problem${security.critical === 1 ? '' : 's'} in release #${dev.number}. ` +
        'Fix them and publish again' +
        (isAdminRole(user.role)
          ? ', or promote anyway as an admin (recorded in the audit log).'
          : '. An admin can override.'),
      422,
    );
  }

  const backup = await backupBeforeProdChange(sql, user, dev.app_id, 'publish');

  await sql`
    insert into studio_app_envs (app_id, env, release_id, updated_by)
    values (${dev.app_id}, 'prod', ${dev.release_id}, ${user.id})
    on conflict (app_id, env) do update set release_id = excluded.release_id,
      updated_by = excluded.updated_by, updated_at = now()`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'app.promote',
    target: `${dev.slug} #${dev.number}${overridden ? ` (security override: ${security.critical} critical)` : ''}`,
    ip: meta?.ip,
    detail: backup ? { backup: backup.id, users: backup.users, records: backup.records } : null,
  });

  return { number: dev.number };
}

export async function rollback(
  sql: Sql,
  user: TeamUser,
  projectKey: unknown,
  appEnv: unknown,
  releaseId: unknown,
  meta?: RequestMeta,
  overrideSecurity = false,
) {
  if (appEnv !== 'dev' && appEnv !== 'prod') {
    throw new AppError('Unknown environment.');
  }

  if (typeof releaseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(releaseId)) {
    throw new AppError('Unknown release.');
  }

  const project = await resolveProject(sql, projectKey);
  await requireEdit(sql, user, project.id);

  if (appEnv === 'prod' && !canManageProd(user, project.owner_id)) {
    throw new AppError('Only the project owner or an admin can change Prod.', 403);
  }

  const [release] = await sql<{ app_id: string; slug: string; number: number }[]>`
    select a.id as app_id, a.slug, r.number
    from studio_app_releases r join studio_apps a on a.id = r.app_id
    where r.id = ${releaseId} and a.project_id = ${project.id}`;

  if (!release) {
    throw new AppError('Unknown release.', 404);
  }

  let overridden = false;

  // Prod never goes back to a release with a leaked secret unless an admin insists.
  if (appEnv === 'prod') {
    const security = await releaseSecurity(sql, releaseId);
    overridden = security.critical > 0 && overrideSecurity && isAdminRole(user.role);

    if (security.critical > 0 && !overridden) {
      throw new AppError(
        `Release #${release.number} failed the security check (${security.critical} critical). ` +
          (isAdminRole(user.role) ? 'Confirm the override to use it anyway.' : 'An admin can override.'),
        422,
      );
    }
  }

  const backup = appEnv === 'prod' ? await backupBeforeProdChange(sql, user, release.app_id, 'rollback') : null;

  await sql`
    insert into studio_app_envs (app_id, env, release_id, updated_by)
    values (${release.app_id}, ${appEnv}, ${releaseId}, ${user.id})
    on conflict (app_id, env) do update set release_id = excluded.release_id,
      updated_by = excluded.updated_by, updated_at = now()`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'app.rollback',
    target: `${release.slug} ${appEnv} → #${release.number}${overridden ? ' (security override)' : ''}`,
    ip: meta?.ip,
    detail: backup ? { backup: backup.id, users: backup.users, records: backup.records } : null,
  });

  return { number: release.number };
}

/** Keeps the newest releases plus whatever dev/prod point at; files cascade. */
async function pruneReleases(sql: Sql, appId: string) {
  await sql`
    delete from studio_app_releases r
    where r.app_id = ${appId}
      and r.id not in (select release_id from studio_app_envs where app_id = ${appId})
      and r.id not in (
        select id from studio_app_releases where app_id = ${appId}
        order by number desc limit ${PUBLISH_LIMITS.keepReleases}
      )`;
}

/* ---------- all apps (Apps page) ---------- */

export interface AppSummary {
  id: string;
  slug: string;
  name: string;
  projectRef: string;
  projectName: string | null;
  createdBy: string | null;
  releases: number;
  dev: { number: number; updatedAt: string; url: string | null } | null;
  prod: { number: number; updatedAt: string; url: string | null } | null;
}

export async function listApps(sql: Sql, env: TeamEnv, user: TeamUser): Promise<AppSummary[]> {
  const rows = await sql<
    {
      id: string;
      slug: string;
      name: string;
      project_ref: string;
      project_name: string | null;
      created_by: string | null;
      releases: number;
      dev_number: number | null;
      dev_at: string | null;
      prod_number: number | null;
      prod_at: string | null;
    }[]
  >`
    select a.id, a.slug, a.name, coalesce(p.url_id, p.id) as project_ref, p.description as project_name,
      u.name as created_by,
      (select count(*)::int from studio_app_releases r where r.app_id = a.id) as releases,
      dev.number as dev_number, dev.updated_at as dev_at, prod.number as prod_number, prod.updated_at as prod_at
    from studio_apps a
    join team_projects p on p.id = a.project_id
    left join team_users u on u.id = a.created_by
    left join team_project_members m on m.project_id = p.id and m.user_id = ${user.id}
    left join lateral (
      select r.number, e.updated_at from studio_app_envs e join studio_app_releases r on r.id = e.release_id
      where e.app_id = a.id and e.env = 'dev') dev on true
    left join lateral (
      select r.number, e.updated_at from studio_app_envs e join studio_app_releases r on r.id = e.release_id
      where e.app_id = a.id and e.env = 'prod') prod on true
    where ${isAdminRole(user.role)} or p.owner_id = ${user.id} or p.owner_id is null
      or p.team_access <> 'none' or m.user_id is not null
    order by greatest(dev.updated_at, prod.updated_at) desc nulls last, a.created_at desc`;

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.project_name || row.name,
    projectRef: row.project_ref,
    projectName: row.project_name,
    createdBy: row.created_by,
    releases: row.releases,
    dev: row.dev_number ? { number: row.dev_number, updatedAt: row.dev_at!, url: appUrl(env, row.slug, 'dev') } : null,
    prod: row.prod_number
      ? { number: row.prod_number, updatedAt: row.prod_at!, url: appUrl(env, row.slug, 'prod') }
      : null,
  }));
}

/* ---------- built-in backend config (studio.backend.json) ---------- */

export async function syncBackend(sql: Sql, env: TeamEnv, user: TeamUser, projectKey: unknown, text: unknown) {
  if (typeof text !== 'string' || text.length > 100_000) {
    throw new AppError('studio.backend.json is missing or too large.');
  }

  const parsed = parseBackendConfig(text);

  if ('error' in parsed) {
    throw new AppError(parsed.error, 422);
  }

  const project = await resolveProject(sql, projectKey);
  await requireEdit(sql, user, project.id);

  const app = await ensureApp(sql, user, project);

  await sql`
    insert into studio_app_backends (app_id, config, updated_by)
    values (${app.id}, ${sql.json(parsed.config as never)}, ${user.id})
    on conflict (app_id) do update set config = excluded.config, updated_by = excluded.updated_by, updated_at = now()`;

  return { slug: app.slug, devApi: appApiUrl(appAddressConfig(env), app.slug, 'dev') };
}

/* ---------- app manifest (devr.json, apps with their own server) ---------- */

/**
 * Stores what an app with its own server declares (its connections). The app
 * host only lets that app use the tools listed here.
 */
export async function syncManifest(sql: Sql, user: TeamUser, projectKey: unknown, text: unknown) {
  if (typeof text !== 'string' || text.length > 100_000) {
    throw new AppError(`${CONNECTIONS_FILE} is missing or too large.`);
  }

  const parsed = parseManifest(text);

  if ('error' in parsed) {
    throw new AppError(parsed.error, 422);
  }

  const project = await resolveProject(sql, projectKey);
  await requireEdit(sql, user, project.id);

  const app = await ensureApp(sql, user, project);

  await sql`
    insert into studio_app_manifests (app_id, manifest, updated_by)
    values (${app.id}, ${sql.json({ connections: parsed.manifest.connections } as never)}, ${user.id})
    on conflict (app_id) do update set manifest = excluded.manifest, updated_by = excluded.updated_by, updated_at = now()`;

  return { slug: app.slug, connections: parsed.manifest.connections.length };
}
