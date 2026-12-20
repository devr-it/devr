import { validateGithubConfig } from '../../team/hosting.ts';
import { decryptSecret, hasSecretKey } from '../team/secrets.ts';
import type { Sql, TeamEnv } from '../team/sql.ts';
import { DEFAULT_GITHUB_ORG } from './github.ts';

/*
 * Which keys infrastructure needs, and where they come from.
 *
 * Studio: the request environment already has saved workspace keys merged in
 * (workers/app.ts → withWorkspaceKeys), so infraConfig(env) is enough.
 * Worker: it reads the same encrypted workspace_settings rows itself
 * (withStoredKeys), with the same rule: a real environment variable wins.
 */

export const INFRA_KEY_NAMES = [
  'RAILWAY_API_TOKEN',
  'RAILWAY_WORKSPACE_ID',
  'GITHUB_TOKEN',
  'DEVR_GITHUB_ORG',
] as const;

export const DEFAULT_MAX_APPS = 20;

export interface InfraConfig {
  railwayToken: string;
  railwayWorkspaceId: string;
  githubToken: string;
  githubOrg: string;

  /** 'user': repositories go on the token's own account (githubOrg then holds that account's name). */
  githubOwnerKind: 'org' | 'user';
  maxApps: number;
}

/** Same rule as the setup pages: empty values and `your_..._here` placeholders do not count. */
function usable(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.trim().endsWith('_here')
  );
}

function maxApps(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_APPS;
}

export function infraConfig(env: Record<string, unknown>): InfraConfig {
  const org = usable(env.DEVR_GITHUB_ORG) ? env.DEVR_GITHUB_ORG.trim() : DEFAULT_GITHUB_ORG;

  return {
    railwayToken: usable(env.RAILWAY_API_TOKEN) ? env.RAILWAY_API_TOKEN.trim() : '',
    railwayWorkspaceId: usable(env.RAILWAY_WORKSPACE_ID) ? env.RAILWAY_WORKSPACE_ID.trim() : '',
    githubToken: usable(env.GITHUB_TOKEN) ? env.GITHUB_TOKEN.trim() : '',
    githubOrg: /^[A-Za-z0-9-]{1,39}$/.test(org) ? org : DEFAULT_GITHUB_ORG,
    githubOwnerKind: 'org',
    maxApps: maxApps(env.DEVR_MAX_APPS),
  };
}

/** Own hosting is available when Railway (token + workspace) and GitHub are connected. */
export function infraAvailable(config: InfraConfig): boolean {
  return Boolean(config.railwayToken && config.railwayWorkspaceId && config.githubToken);
}

/** What is missing, in product language, for admins. */
export function missingKeys(config: InfraConfig): string[] {
  const missing: string[] = [];

  if (!config.railwayToken || !config.railwayWorkspaceId) {
    missing.push('Railway');
  }

  if (!config.githubToken) {
    missing.push('GitHub');
  }

  return missing;
}

/**
 * Worker only: the environment plus saved workspace keys (decrypted with
 * TEAM_SECRET_KEY), environment variables first. Keys that can't be
 * decrypted are skipped, as in the Studio.
 */
export async function withStoredKeys(sql: Sql, env: TeamEnv): Promise<Record<string, unknown>> {
  const merged: Record<string, unknown> = { ...env };

  if (!hasSecretKey(env)) {
    return merged;
  }

  const rows = await sql<{ name: string; value_encrypted: string }[]>`
    select name, value_encrypted from workspace_settings where name in ${sql([...INFRA_KEY_NAMES])}`.catch(
    () => [] as { name: string; value_encrypted: string }[],
  );

  for (const row of rows) {
    if (usable(env[row.name])) {
      continue;
    }

    try {
      merged[row.name] = await decryptSecret(env, row.value_encrypted, `workspace:${row.name}`);
    } catch {
      console.warn(`Workspace key ${row.name} could not be decrypted (was TEAM_SECRET_KEY changed?)`);
    }
  }

  return merged;
}

/**
 * Where app repositories go, from the admin's “Whose GitHub” choice in Settings → Where your apps go.
 * That choice wins over the older DEVR_GITHUB_ORG key, so both kinds of publishing use the same place.
 */
export async function withGithubDestination(
  config: InfraConfig,
  storedGithub: unknown,
  tokenLogin: () => Promise<string>,
): Promise<InfraConfig> {
  const validated = validateGithubConfig(storedGithub);

  if (!validated.ok) {
    return config;
  }

  const { ownerKind, owner } = validated.config;

  if (ownerKind === 'user') {
    return { ...config, githubOwnerKind: 'user', githubOrg: owner || (await tokenLogin()) };
  }

  return { ...config, githubOwnerKind: 'org', githubOrg: owner };
}
