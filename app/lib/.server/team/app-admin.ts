import { AppError, type AppEnv } from './apps';
import type { TeamUser } from './auth';
import { hashPassword } from './password';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import { getProjectAccess, type ProjectAccess } from './store';
import type { BackendConfig } from '~/lib/team/backend-config';

/*
 * Studio-side management of an app's built-in backend (Apps → Users & data).
 * Anyone who can edit the project manages Dev; Prod (real customers' users, data
 * and files) is seen and managed only by the project owner and admins.
 */

export interface AppAdminUser {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;

  /** Signs in with Devr (no app password). */
  viaDevr: boolean;
}

export interface AppAdminState {
  app: { id: string; slug: string; name: string; projectRef: string };
  env: AppEnv;
  canManage: boolean;

  /** May see and change Prod (its tab is shown only then). */
  canManageProd: boolean;
  config: BackendConfig | null;
  users: AppAdminUser[];
  collections: { name: string; count: number }[];
  records: {
    collection: string;
    total: number;
    offset: number;
    items: { id: string; owner: string | null; data: Record<string, unknown>; createdAt: string; updatedAt: string }[];
  } | null;
  files: {
    enabled: boolean;

    /** Bytes used by this app, Dev and Prod together, against quotaBytes. */
    usedBytes: number;
    quotaBytes: number;
    total: number;
    items: AppAdminFile[];
  };
}

export interface AppAdminFile {
  id: string;
  name: string;
  type: string;
  size: number;
  public: boolean;
  owner: string | null;
  createdAt: string;
}

export const FILE_QUOTA_BYTES = 500 * 1024 * 1024;

const fileQuota = (quotaMb?: string) => (Number(quotaMb) || 0) * 1024 * 1024 || FILE_QUOTA_BYTES;

export async function loadApp(sql: Sql, slug: unknown) {
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) {
    throw new AppError('Unknown app.', 404);
  }

  const [app] = await sql<
    {
      id: string;
      slug: string;
      name: string;
      project_ref: string;
      owner_id: string | null;
      description: string | null;
      project_id: string;
    }[]
  >`
    select a.id, a.slug, a.name, coalesce(p.url_id, p.id) as project_ref, p.owner_id, p.description, p.id as project_id
    from studio_apps a join team_projects p on p.id = a.project_id where a.slug = ${slug}`;

  if (!app) {
    throw new AppError('Unknown app.', 404);
  }

  return app;
}

/** Dev: anyone who can edit the project. Prod: the project owner or an admin. */
function managesEnv(access: ProjectAccess, env: AppEnv) {
  return env === 'dev' ? access === 'owner' || access === 'edit' : access === 'owner';
}

async function canManage(sql: Sql, user: TeamUser, app: { project_id: string }, env: AppEnv) {
  return managesEnv(await getProjectAccess(sql, user, app.project_id), env);
}

export const PROD_DATA_FORBIDDEN = 'Only the project owner or an admin can see Prod’s users and data.';

/*
 * Who may look at an environment's users, records and files. Dev: anyone with
 * access to the project. Prod holds real customers' data, so only those who may
 * manage Prod see it (the same rule as changing it).
 */
async function requireDataAccess(sql: Sql, user: TeamUser, app: { project_id: string }, env: AppEnv) {
  const access = await getProjectAccess(sql, user, app.project_id);

  if (access === 'none') {
    return null;
  }

  if (env === 'prod' && !managesEnv(access, 'prod')) {
    throw new AppError(PROD_DATA_FORBIDDEN, 403);
  }

  return access;
}

export async function loadConfig(sql: Sql, appId: string, env: AppEnv): Promise<BackendConfig | null> {
  const [row] =
    env === 'dev'
      ? await sql<{ config: BackendConfig }[]>`select config from studio_app_backends where app_id = ${appId}`
      : await sql<{ config: BackendConfig | null }[]>`
          select r.backend as config from studio_app_envs e join studio_app_releases r on r.id = e.release_id
          where e.app_id = ${appId} and e.env = 'prod'`;

  return row?.config ?? null;
}

export async function getAppAdmin(
  sql: Sql,
  user: TeamUser,
  slug: unknown,
  envInput: unknown,
  collection?: string | null,
  offset = 0,
  quotaMb?: string,
): Promise<AppAdminState> {
  const env: AppEnv = envInput === 'prod' ? 'prod' : 'dev';
  const app = await loadApp(sql, slug);

  const access = await requireDataAccess(sql, user, app, env);

  if (!access) {
    throw new AppError('Unknown app.', 404);
  }

  const config = await loadConfig(sql, app.id, env);

  const users = await sql<
    {
      id: string;
      email: string;
      name: string;
      role: string;
      disabled: boolean;
      created_at: string;
      last_login_at: string | null;
      via_devr: boolean;
    }[]
  >`
    select id, email, name, role, disabled, created_at, last_login_at, password_hash = 'devr' as via_devr
    from app_users
    where app_id = ${app.id} and env = ${env} order by created_at`;

  const counts = await sql<{ collection: string; count: number }[]>`
    select collection, count(*)::int as count from app_records
    where app_id = ${app.id} and env = ${env} group by collection`;

  const names = [...new Set([...Object.keys(config?.collections ?? {}), ...counts.map((row) => row.collection)])];

  const collections = names.map((name) => ({
    name,
    count: counts.find((row) => row.collection === name)?.count ?? 0,
  }));

  let records: AppAdminState['records'] = null;

  const selected = collection && names.includes(collection) ? collection : names[0];

  if (selected) {
    const rows = await sql<
      {
        id: string;
        owner: string | null;
        data: Record<string, unknown>;
        created_at: string;
        updated_at: string;
        total: string;
      }[]
    >`
      select r.id, u.email as owner, r.data, r.created_at, r.updated_at, count(*) over() as total
      from app_records r left join app_users u on u.id = r.owner_id
      where r.app_id = ${app.id} and r.env = ${env} and r.collection = ${selected}
      order by r.created_at desc
      limit 50 offset ${Math.max(0, offset)}`;

    records = {
      collection: selected,
      total: Number(rows[0]?.total ?? 0),
      offset,
      items: rows.map((row) => ({
        id: row.id,
        owner: row.owner,
        data: row.data,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    };
  }

  // Newest 100 files; the table may not exist yet on a database the host has not set up.
  const fileRows = await sql<(AppAdminFile & { created_at: string; total: string })[]>`
    select f.id, f.name, f.type, f.size, f.public, u.email as owner, f.created_at, count(*) over() as total
    from app_files f left join app_users u on u.id = f.owner_id
    where f.app_id = ${app.id} and f.env = ${env}
    order by f.created_at desc limit 100`.catch(() => []);
  const [usage] = await sql<{ used: string }[]>`
    select coalesce(sum(size), 0)::bigint as used from app_files where app_id = ${app.id}`.catch(() => [{ used: '0' }]);

  return {
    files: {
      enabled: Boolean(config?.files),
      usedBytes: Number(usage?.used ?? 0),
      quotaBytes: fileQuota(quotaMb),
      total: Number(fileRows[0]?.total ?? 0),
      items: fileRows.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        size: Number(row.size),
        public: row.public,
        owner: row.owner,
        createdAt: row.created_at,
      })),
    },
    app: { id: app.id, slug: app.slug, name: app.description || app.name, projectRef: app.project_ref },
    env,
    canManage: managesEnv(access, env),
    canManageProd: managesEnv(access, 'prod'),
    config,
    users: users.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      disabled: row.disabled,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
      viaDevr: row.via_devr,
    })),
    collections,
    records,
  };
}

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf']);

/**
 * One file's bytes for Studio (preview and download). Served from Studio's own
 * origin, so only images and PDFs open in the browser, and under a sandbox.
 */
export async function getAppFile(sql: Sql, user: TeamUser, slug: unknown, envInput: unknown, fileId: unknown) {
  const env: AppEnv = envInput === 'prod' ? 'prod' : 'dev';
  const app = await loadApp(sql, slug);

  if (!(await requireDataAccess(sql, user, app, env)) || typeof fileId !== 'string') {
    throw new AppError('File not found.', 404);
  }

  const [file] = /^[0-9a-f-]{36}$/i.test(fileId)
    ? await sql<{ name: string; type: string; data: Uint8Array }[]>`
        select name, type, data from app_files where id = ${fileId} and app_id = ${app.id} and env = ${env}`
    : [];

  if (!file) {
    throw new AppError('File not found.', 404);
  }

  const inline = INLINE_TYPES.has(file.type);
  const ascii = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');

  return new Response(new Uint8Array(file.data), {
    headers: {
      'Content-Type': inline ? file.type : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'Content-Security-Policy': `${file.type === 'application/pdf' ? '' : 'sandbox; '}default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function runAppAdminAction(
  sql: Sql,
  user: TeamUser,
  slug: unknown,
  envInput: unknown,
  form: Record<string, unknown>,
  meta?: RequestMeta,
): Promise<string> {
  const env: AppEnv = envInput === 'prod' ? 'prod' : 'dev';
  const app = await loadApp(sql, slug);

  if (!(await canManage(sql, user, app, env))) {
    throw new AppError(
      env === 'prod'
        ? 'Only the project owner or an admin can change Prod users and data.'
        : 'You need edit access to this project to change its users and data.',
      403,
    );
  }

  const config = await loadConfig(sql, app.id, env);
  const roles = config?.roles ?? [];
  const id = typeof form.id === 'string' && /^[0-9a-f-]{36}$/i.test(form.id) ? form.id : null;

  const record = async (detail: string) =>
    audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'app.backend',
      target: `${app.slug} ${env}: ${detail}`,
      ip: meta?.ip,
    });

  switch (form.intent) {
    case 'create-user': {
      const email = String(form.email ?? '')
        .trim()
        .toLowerCase();

      const password = String(form.password ?? '');
      const role = String(form.role ?? '');

      const name = String(form.name ?? '')
        .trim()
        .slice(0, 80);

      if (!EMAIL.test(email)) {
        throw new AppError('Enter a valid email address.');
      }

      if (password.length < 8 || password.length > 256) {
        throw new AppError('Use a password of at least 8 characters.');
      }

      if (!roles.includes(role)) {
        throw new AppError('Pick one of the app’s roles.');
      }

      const [created] = await sql<{ id: string }[]>`
        insert into app_users (app_id, env, email, name, password_hash, role)
        values (${app.id}, ${env}, ${email}, ${name}, ${await hashPassword(password)}, ${role})
        on conflict (app_id, env, email) do nothing returning id`;

      if (!created) {
        throw new AppError('A user with this email already exists.');
      }

      await record(`added user ${email} (${role})`);

      return `Added ${email}.`;
    }
    case 'set-role': {
      const role = String(form.role ?? '');

      if (!id || !roles.includes(role)) {
        throw new AppError('Pick one of the app’s roles.');
      }

      const [row] = await sql<{ email: string }[]>`
        update app_users set role = ${role} where id = ${id} and app_id = ${app.id} and env = ${env} returning email`;

      if (row) {
        await record(`${row.email} → ${role}`);
      }

      return row ? `${row.email} is now ${role}.` : 'User not found.';
    }
    case 'toggle-user': {
      const [row] = await sql<{ email: string; disabled: boolean }[]>`
        update app_users set disabled = not disabled where id = ${id} and app_id = ${app.id} and env = ${env}
        returning email, disabled`;

      if (!row) {
        return 'User not found.';
      }

      if (row.disabled) {
        await sql`delete from app_sessions where user_id = ${id}`;
      }

      await record(`${row.disabled ? 'disabled' : 'enabled'} ${row.email}`);

      return `${row.email} ${row.disabled ? 'can no longer sign in' : 'can sign in again'}.`;
    }
    case 'set-password': {
      const password = String(form.password ?? '');

      if (password.length < 8 || password.length > 256) {
        throw new AppError('Use a password of at least 8 characters.');
      }

      const [row] = await sql<{ email: string }[]>`
        update app_users set password_hash = ${await hashPassword(password)}
        where id = ${id} and app_id = ${app.id} and env = ${env} returning email`;

      if (row) {
        await sql`delete from app_sessions where user_id = ${id}`;
        await record(`reset password for ${row.email}`);
      }

      return row ? `New password set for ${row.email}. They were signed out everywhere.` : 'User not found.';
    }
    case 'delete-user': {
      const [row] = await sql<{ email: string }[]>`
        delete from app_users where id = ${id} and app_id = ${app.id} and env = ${env} returning email`;

      if (row) {
        await record(`deleted user ${row.email}`);
      }

      return row ? `Deleted ${row.email}. Their records stay, without an owner.` : 'User not found.';
    }
    case 'delete-file': {
      const [row] = await sql<{ name: string }[]>`
        delete from app_files where id = ${id} and app_id = ${app.id} and env = ${env} returning name`;

      if (row) {
        await record(`deleted file ${row.name}`);
      }

      return row ? `Deleted ${row.name}.` : 'File not found.';
    }
    case 'delete-record': {
      const [row] = await sql<{ collection: string }[]>`
        delete from app_records where id = ${id} and app_id = ${app.id} and env = ${env} returning collection`;

      if (row) {
        await record(`deleted a ${row.collection} record`);
      }

      return row ? 'Record deleted.' : 'Record not found.';
    }
    default:
      throw new AppError('Unknown action.');
  }
}
