import type { TeamUser } from './auth';
import { encryptSecret, hasSecretKey, maskSecret } from './secrets';
import { audit, type RequestMeta } from './security';
import type { Sql, TeamEnv } from './sql';
import { getProjectAccess } from './store';
import { editionName } from '~/lib/edition';
import {
  MAX_SECRET_LENGTH,
  SECRET_NAME,
  secretContext,
  type ProjectSecret,
  type SecretEnv,
} from '~/lib/team/connectors';

/*
 * Project secrets: API keys and other values a built app needs, kept
 * encrypted per project and per environment (Dev, Prod). Devr only ever
 * returns a short hint; the app host decrypts a value when a connector call
 * needs it. Nobody, the AI included, reads a value back.
 */

export class SecretError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

async function resolve(sql: Sql, user: TeamUser, key: unknown, needed: 'view' | 'edit') {
  if (typeof key !== 'string' || !key || key.length > 200) {
    throw new SecretError('Unknown project.', 404);
  }

  const [project] = await sql<{ id: string }[]>`
    select id from team_projects where id = ${key} or url_id = ${key}
    order by (id = ${key}) desc limit 1`;

  if (!project) {
    throw new SecretError('Unknown project.', 404);
  }

  const access = await getProjectAccess(sql, user, project.id);
  const allowed = needed === 'view' ? access !== 'none' : access === 'owner' || access === 'edit';

  if (!allowed) {
    throw new SecretError(
      access === 'none' ? 'You do not have access to this project.' : 'Only editors can change secrets.',
      403,
    );
  }

  return project.id;
}

function parseEnv(value: unknown): SecretEnv {
  if (value !== 'dev' && value !== 'prod') {
    throw new SecretError('Choose Dev or Prod.');
  }

  return value;
}

function parseName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';

  if (!SECRET_NAME.test(name)) {
    throw new SecretError('Use a name in capitals, digits and _, like STRIPE_SECRET_KEY.');
  }

  return name;
}

export async function listProjectSecrets(sql: Sql, user: TeamUser, key: unknown): Promise<ProjectSecret[]> {
  const projectId = await resolve(sql, user, key, 'view');

  const rows = await sql<{ name: string; env: SecretEnv; hint: string; updated_at: string; email: string | null }[]>`
    select s.name, s.env, s.hint, s.updated_at, u.email
    from team_project_secrets s left join team_users u on u.id::text = s.updated_by
    where s.project_id = ${projectId} order by s.name, s.env`;

  return rows.map((row) => ({
    name: row.name,
    env: row.env,
    hint: row.hint,
    updatedAt: new Date(row.updated_at).toISOString(),
    updatedBy: row.email,
  }));
}

export async function setProjectSecret(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  input: { project?: unknown; env?: unknown; name?: unknown; value?: unknown },
  meta: RequestMeta,
) {
  if (!hasSecretKey(env)) {
    throw new SecretError(
      editionName(env) === 'cloud'
        ? 'Devr can’t save secrets right now. Try again later.'
        : 'Secrets are not set up on this server yet (TEAM_SECRET_KEY is missing).',
      503,
    );
  }

  const projectId = await resolve(sql, user, input.project, 'edit');
  const scope = parseEnv(input.env);
  const name = parseName(input.name);
  const value = typeof input.value === 'string' ? input.value.trim() : '';

  if (!value) {
    throw new SecretError('Enter a value.');
  }

  if (value.length > MAX_SECRET_LENGTH) {
    throw new SecretError('That value is too long.');
  }

  const sealed = await encryptSecret(env, value, secretContext(projectId, scope, name));

  await sql`
    insert into team_project_secrets (project_id, env, name, sealed, hint, updated_by)
    values (${projectId}, ${scope}, ${name}, ${sealed}, ${maskSecret(value)}, ${user.id})
    on conflict (project_id, env, name) do update
      set sealed = excluded.sealed, hint = excluded.hint, updated_by = excluded.updated_by, updated_at = now()`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'project.secret',
    target: projectId,
    ip: meta.ip,
    detail: { op: 'set', env: scope, name },
  });

  return { ok: true };
}

export async function deleteProjectSecret(
  sql: Sql,
  user: TeamUser,
  input: { project?: unknown; env?: unknown; name?: unknown },
  meta: RequestMeta,
) {
  const projectId = await resolve(sql, user, input.project, 'edit');
  const scope = parseEnv(input.env);
  const name = parseName(input.name);

  await sql`delete from team_project_secrets where project_id = ${projectId} and env = ${scope} and name = ${name}`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'project.secret',
    target: projectId,
    ip: meta.ip,
    detail: { op: 'delete', env: scope, name },
  });

  return { ok: true };
}
