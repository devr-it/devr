import type { TeamUser } from './auth';
import { decryptSecret, encryptSecret, hasSecretKey } from './secrets';
import { audit, type RequestMeta } from './security';
import { isTeamModeConfigured, withSql, withSystem, type Sql, type TeamEnv } from './sql';
import { currentOrgId } from './tenant';
import { getEdition } from '~/lib/.server/edition';
import { editionName } from '~/lib/edition';
import { PROVIDER_LIST } from '~/lib/models/catalog';
import { isAdminRole } from '~/lib/team/roles';
import {
  AI_KEY_NAMES,
  hasUsableValue,
  isWorkspaceKeyName,
  MAX_WORKSPACE_KEY_LENGTH,
  WORKSPACE_KEY_NAMES,
  type WorkspaceKeyStatus,
} from '~/lib/team/workspace-keys';

/*
 * Workspace keys saved from the browser, encrypted with TEAM_SECRET_KEY in the
 * workspace_settings table. They are merged into the server environment for
 * every request (workers/app.ts), so code that reads env.ANTHROPIC_API_KEY,
 * env.GITHUB_TOKEN and so on picks them up without knowing where they came
 * from. A real environment variable always wins over a saved value.
 */

const STORED_TTL_MS = 30_000;
const STATUS_TTL_COMPLETE_MS = 60_000;
const STATUS_TTL_INCOMPLETE_MS = 3_000;

const context = (name: string) => `workspace:${name}`;

/* ---------- precedence ---------- */

/*
 * Devr Cloud runs AI on the platform's keys from the server environment only:
 * AI provider keys saved on the Workspace keys page are never merged in, used
 * or saved there. Other workspace keys (GitHub, Railway, ...) work as usual.
 */
export function platformAiOnly(env: Record<string, unknown>): boolean {
  return editionName(env) === 'cloud';
}

export function isAiKeyName(name: string): boolean {
  return AI_KEY_NAMES.includes(name);
}

/*
 * The request environment carries a hidden note of which names were filled in
 * from saved keys, so later code can still tell "set on the server" apart
 * from "saved in the browser".
 */
const FILLED = Symbol.for('devr.workspaceKeysFilled');

function filledNames(env: Record<string, unknown>): Set<string> {
  return ((env as Record<symbol, unknown>)[FILLED] as Set<string> | undefined) ?? new Set();
}

/** True when the server's own environment (not a saved key) sets this name. */
export function setByEnvironment(env: Record<string, unknown>, name: string): boolean {
  return hasUsableValue(env[name]) && !filledNames(env).has(name);
}

/**
 * The environment the server code sees: every environment variable as is, plus
 * saved keys only where the environment has no usable value of its own.
 */
export function mergeWorkspaceKeys<T extends Record<string, unknown>>(env: T, stored: Record<string, string>): T {
  const merged: Record<string, unknown> = { ...env };
  const filled = new Set<string>();
  const platformAi = platformAiOnly(env);

  for (const [name, value] of Object.entries(stored)) {
    if (!isWorkspaceKeyName(name) || !hasUsableValue(value) || (platformAi && isAiKeyName(name))) {
      continue;
    }

    if (!setByEnvironment(env, name)) {
      merged[name] = value;
      filled.add(name);
    }
  }

  Object.defineProperty(merged, FILLED, { value: filled, enumerable: false });

  return merged as T;
}

/** Status for the setup pages: where each key comes from, never the value. */
export function describeKeys(env: Record<string, unknown>, hints: Record<string, string>): WorkspaceKeyStatus[] {
  const platformAi = platformAiOnly(env);

  return WORKSPACE_KEY_NAMES.map((name) => {
    if (setByEnvironment(env, name)) {
      return { name, source: 'environment' as const, hint: '' };
    }

    // Devr Cloud: a saved AI key is never used, so it doesn't count.
    if (name in hints && !(platformAi && isAiKeyName(name))) {
      return { name, source: 'saved' as const, hint: hints[name] };
    }

    return { name, source: 'none' as const, hint: '' };
  });
}

/** Last 4 characters, and only for values long enough that 4 characters give nothing away. */
export function keyHint(value: string): string {
  return value.length >= 12 ? value.slice(-4) : '';
}

/** Any AI model the Studio could use: a provider key, or a local model server, from the environment. */
export function environmentHasAiKey(env: Record<string, unknown>): boolean {
  for (const provider of PROVIDER_LIST) {
    const tokenKey = provider.config?.apiTokenKey;

    if (tokenKey && setByEnvironment(env, tokenKey)) {
      return true;
    }
  }

  return ['OLLAMA_API_BASE_URL', 'LMSTUDIO_API_BASE_URL', 'OPENAI_LIKE_API_BASE_URL'].some(
    (name) => hasUsableValue(env[name]) && String(env[name]).startsWith('http'),
  );
}

/* ---------- storage ---------- */

/*
 * Saved keys and setup status are cached briefly per organization (the key is the
 * request's organization; no organization has its own empty entry), never shared.
 */
const storedCache = new Map<string, { at: number; secret: string; values: Record<string, string> }>();
const statusCache = new Map<string, { at: number; ttl: number; value: SetupStatus }>();

const cacheKey = () => currentOrgId() ?? '';

/** Drop cached keys and setup status after a change (this server instance; others catch up within a minute). */
export function invalidateWorkspaceCache() {
  storedCache.clear();
  statusCache.clear();
}

async function readStored(sql: Sql, env: TeamEnv): Promise<Record<string, string>> {
  const rows = await sql<{ name: string; value_encrypted: string }[]>`
    select name, value_encrypted from workspace_settings`;

  const values: Record<string, string> = {};

  for (const row of rows) {
    const name = row.name;

    if (!isWorkspaceKeyName(name)) {
      continue;
    }

    try {
      values[name] = await decryptSecret(env, row.value_encrypted, context(row.name));
    } catch {
      // Saved with a different TEAM_SECRET_KEY: treat as missing; the setup page shows it can be saved again.
      console.warn(`Workspace key ${row.name} could not be decrypted (was TEAM_SECRET_KEY changed?)`);
    }
  }

  return values;
}

export async function loadStoredKeys(env: TeamEnv): Promise<Record<string, string>> {
  if (!isTeamModeConfigured(env) || !hasSecretKey(env)) {
    return {};
  }

  const secret = env.TEAM_SECRET_KEY as string;

  const key = cacheKey();

  if (!key) {
    return {};
  }

  const cached = storedCache.get(key);

  if (cached && cached.secret === secret && Date.now() - cached.at < STORED_TTL_MS) {
    return cached.values;
  }

  const values = await withSql(env, (sql) => readStored(sql, env));
  storedCache.set(key, { at: Date.now(), secret, values });

  return values;
}

/** The request environment with saved keys filled in. Never fails a request: on error, the plain environment. */
export async function withWorkspaceKeys<T extends Record<string, unknown>>(env: T): Promise<T> {
  // An edition that runs services on the platform's own accounts (Devr Cloud) ignores saved keys.
  const platform = (await getEdition(env)).platformSettings(env);

  if (platform) {
    return platform as T;
  }

  try {
    const stored = await loadStoredKeys(env as TeamEnv);

    return Object.keys(stored).length > 0 ? mergeWorkspaceKeys(env, stored) : env;
  } catch (error) {
    console.error('Could not load workspace keys', error);
    return env;
  }
}

export async function listWorkspaceKeys(env: TeamEnv): Promise<WorkspaceKeyStatus[]> {
  const hints: Record<string, string> = {};

  if (isTeamModeConfigured(env)) {
    const rows = await withSql(
      env,
      (sql) => sql<{ name: string; hint: string }[]>`
      select name, hint from workspace_settings`,
    );

    for (const row of rows) {
      hints[row.name] ??= row.hint;
    }
  }

  return describeKeys(env, hints);
}

export type SaveKeyResult = { ok: true } | { ok: false; error: string };

export async function saveWorkspaceKey(
  env: TeamEnv,
  admin: TeamUser,
  name: unknown,
  valueInput: unknown,
  meta?: RequestMeta,
): Promise<SaveKeyResult> {
  if (!isAdminRole(admin.role)) {
    return { ok: false, error: 'Only admins can change workspace keys.' };
  }

  if (!isWorkspaceKeyName(name)) {
    return { ok: false, error: 'Unknown key.' };
  }

  if (platformAiOnly(env) && isAiKeyName(name)) {
    return { ok: false, error: 'Devr Cloud includes AI, so AI keys aren’t saved here.' };
  }

  if (!hasSecretKey(env)) {
    return { ok: false, error: 'This server has no TEAM_SECRET_KEY, so keys can’t be saved safely. See TEAM_MODE.md.' };
  }

  const value = typeof valueInput === 'string' ? valueInput.trim() : '';

  if (!value) {
    return { ok: false, error: 'Paste the key first.' };
  }

  if (value.length > MAX_WORKSPACE_KEY_LENGTH || /\s/.test(value)) {
    return { ok: false, error: 'That doesn’t look like a key. Copy it again without spaces or line breaks.' };
  }

  const sealed = await encryptSecret(env, value, context(name));

  await withSql(env, async (sql) => {
    await sql`
      insert into workspace_settings (name, value_encrypted, hint, updated_by, updated_at)
      values (${name}, ${sealed}, ${keyHint(value)}, ${admin.id}, now())
      on conflict (org_id, name) do update
        set value_encrypted = excluded.value_encrypted, hint = excluded.hint,
            updated_by = excluded.updated_by, updated_at = now()`;
    await audit(sql, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'workspace.key',
      target: name,
      ip: meta?.ip,
      detail: { change: 'saved', overriddenByEnvironment: setByEnvironment(env, name) },
    });
  });

  invalidateWorkspaceCache();

  return { ok: true };
}

export async function removeWorkspaceKey(
  env: TeamEnv,
  admin: TeamUser,
  name: unknown,
  meta?: RequestMeta,
): Promise<SaveKeyResult> {
  if (!isAdminRole(admin.role)) {
    return { ok: false, error: 'Only admins can change workspace keys.' };
  }

  if (!isWorkspaceKeyName(name)) {
    return { ok: false, error: 'Unknown key.' };
  }

  await withSql(env, async (sql) => {
    const removed = await sql`delete from workspace_settings where name = ${name} returning name`;

    if (removed.length > 0) {
      await audit(sql, {
        actorId: admin.id,
        actorEmail: admin.email,
        action: 'workspace.key',
        target: name,
        ip: meta?.ip,
        detail: { change: 'removed' },
      });
    }
  });

  invalidateWorkspaceCache();

  return { ok: true };
}

/** The value a test should use: the environment's, else the saved one. Server-side only. */
export async function effectiveKey(env: TeamEnv, name: string): Promise<string> {
  if (setByEnvironment(env, name)) {
    return env[name] as string;
  }

  if (platformAiOnly(env) && isAiKeyName(name)) {
    return '';
  }

  const stored = await loadStoredKeys(env);

  return stored[name] ?? '';
}

/* ---------- setup status ---------- */

export interface SetupStatus {
  hasAdmin: boolean;

  /** AI is ready: the team has a key, each person connects their own (Settings → Models), or Devr Cloud includes it. */
  hasAiKey: boolean;

  /** The admin chose “Everyone connects their own AI”. */
  aiPerPerson?: boolean;
}

/**
 * Whether first-run setup is finished. Cached briefly: a finished workspace is
 * re-checked once a minute, an unfinished one every few seconds.
 */
export async function getSetupStatus(env: TeamEnv): Promise<SetupStatus> {
  const key = cacheKey();
  const cached = statusCache.get(key);

  if (cached && Date.now() - cached.at < cached.ttl) {
    return cached.value;
  }

  // Whether anyone has set this server up yet: a yes/no across organizations, nothing more.
  const admin = await withSystem(env, 'auth.setup', async (sql) => {
    const [row] = await sql<{ admin: boolean }[]>`
      select exists (select 1 from team_users where role in ('owner', 'admin')) as admin`;

    return row.admin;
  });

  const value = await withSql(env, async (sql) => {
    // Devr Cloud: AI runs on the platform's keys, so it is always ready and nobody brings their own.
    if (editionName(env) === 'cloud') {
      return { hasAdmin: admin, hasAiKey: true, aiPerPerson: false };
    }

    const [{ perPerson }] = await sql<{ perPerson: boolean }[]>`
      select exists (select 1 from workspace_prefs where ai_keys_policy in ('byok', 'own-required')) as "perPerson"`;

    if (environmentHasAiKey(env)) {
      return { hasAdmin: admin, hasAiKey: true, aiPerPerson: perPerson };
    }

    const [{ saved }] = await sql<{ saved: boolean }[]>`
      select exists (select 1 from workspace_settings where name in ${sql(AI_KEY_NAMES)}) as saved`;

    return { hasAdmin: admin, hasAiKey: (saved && hasSecretKey(env)) || perPerson, aiPerPerson: perPerson };
  });

  const complete = value.hasAdmin && value.hasAiKey;
  statusCache.set(key, { at: Date.now(), ttl: complete ? STATUS_TTL_COMPLETE_MS : STATUS_TTL_INCOMPLETE_MS, value });

  return value;
}
