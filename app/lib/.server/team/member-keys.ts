import type { TeamUser } from './auth';
import { testKey } from './key-test';
import { decryptSecret, encryptSecret, hasSecretKey } from './secrets';
import { audit, type RequestMeta } from './security';
import type { Sql, TeamEnv } from './sql';
import { keyHint } from './workspace-keys';
import { parseAiKeysPolicy, type AiKeysPolicy, type MemberKeyStatus } from '~/lib/team/member-keys';
import { ROUTED_PROVIDERS, type RoutedProvider } from '~/lib/team/model-catalog';
import { isOwnerRole } from '~/lib/team/roles';

/*
 * A member's own AI keys. Each key is used only for that person's builds and is billed to their
 * own account with the provider. Stored encrypted (TEAM_SECRET_KEY), bound to the person and the
 * service, and never sent back: the page only learns that a key is saved and its last characters.
 */

const MAX_KEY_LENGTH = 400;

/** The environment variable each service's key is tested as. */
const TEST_NAMES: Record<RoutedProvider, string> = {
  Anthropic: 'ANTHROPIC_API_KEY',
  OpenAI: 'OPENAI_API_KEY',
  OpenRouter: 'OPEN_ROUTER_API_KEY',
};

export function isMemberKeyProvider(value: unknown): value is RoutedProvider {
  return typeof value === 'string' && (ROUTED_PROVIDERS as readonly string[]).includes(value);
}

const sealContext = (userId: string, provider: string) => `member-ai-key:${userId}:${provider}`;

export async function listMemberKeys(sql: Sql, userId: string): Promise<MemberKeyStatus[]> {
  const rows = await sql<{ provider: string; hint: string; updated_at: Date }[]>`
    select provider, hint, updated_at from member_ai_keys where user_id = ${userId} order by provider`;

  return rows
    .filter((row) => isMemberKeyProvider(row.provider))
    .map((row) => ({
      provider: row.provider as RoutedProvider,
      hint: row.hint,
      updatedAt: new Date(row.updated_at).toISOString(),
    }));
}

/** The person's own keys, decrypted, for their own request only. A key that can't be read is skipped. */
export async function memberApiKeys(sql: Sql, env: TeamEnv, userId: string): Promise<Record<string, string>> {
  if (!hasSecretKey(env)) {
    return {};
  }

  const rows = await sql<{ provider: string; value_encrypted: string }[]>`
    select provider, value_encrypted from member_ai_keys where user_id = ${userId}`;

  const keys: Record<string, string> = {};

  for (const row of rows) {
    if (!isMemberKeyProvider(row.provider)) {
      continue;
    }

    try {
      keys[row.provider] = await decryptSecret(env, row.value_encrypted, sealContext(userId, row.provider));
    } catch {
      // A key sealed under an older TEAM_SECRET_KEY: the person saves it again.
    }
  }

  return keys;
}

export type MemberKeyResult = { ok: true; message: string } | { ok: false; message: string };

export async function saveMemberKey(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  provider: unknown,
  valueInput: unknown,
  meta?: RequestMeta,
  fetchImpl: typeof fetch = fetch,
): Promise<MemberKeyResult> {
  if (!isMemberKeyProvider(provider)) {
    return { ok: false, message: 'Pick Anthropic, OpenAI or OpenRouter.' };
  }

  if (!hasSecretKey(env)) {
    return { ok: false, message: 'This server can’t store keys safely yet (no TEAM_SECRET_KEY). Ask an admin.' };
  }

  const value = typeof valueInput === 'string' ? valueInput.trim() : '';

  if (!value) {
    return { ok: false, message: 'Paste your key first.' };
  }

  if (value.length > MAX_KEY_LENGTH || /\s/.test(value)) {
    return { ok: false, message: 'That doesn’t look like a key. Copy it again without spaces or line breaks.' };
  }

  // Check it with the provider first, so a mistyped key never breaks a build later.
  const tested = await testKey(TEST_NAMES[provider], value, fetchImpl);

  if (!tested.ok) {
    return { ok: false, message: tested.message };
  }

  const sealed = await encryptSecret(env, value, sealContext(user.id, provider));

  await sql`
    insert into member_ai_keys (user_id, provider, value_encrypted, hint, updated_at)
    values (${user.id}, ${provider}, ${sealed}, ${keyHint(value)}, now())
    on conflict (user_id, provider) do update
      set value_encrypted = excluded.value_encrypted, hint = excluded.hint, updated_at = now()`;
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'member.ai_key',
    target: provider,
    ip: meta?.ip,
    detail: { change: 'saved' },
  });

  return { ok: true, message: 'Saved. Your builds now use your own key.' };
}

export async function removeMemberKey(
  sql: Sql,
  user: TeamUser,
  provider: unknown,
  meta?: RequestMeta,
): Promise<MemberKeyResult> {
  if (!isMemberKeyProvider(provider)) {
    return { ok: false, message: 'Unknown service.' };
  }

  await sql`delete from member_ai_keys where user_id = ${user.id} and provider = ${provider}`;
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'member.ai_key',
    target: provider,
    ip: meta?.ip,
    detail: { change: 'removed' },
  });

  return { ok: true, message: 'Removed.' };
}

export async function aiKeysPolicy(sql: Sql): Promise<AiKeysPolicy> {
  const [row] = await sql<{ ai_keys_policy: string }[]>`select ai_keys_policy from workspace_prefs where id = 1`;

  return parseAiKeysPolicy(row?.ai_keys_policy) ?? 'shared-byok';
}

export async function setAiKeysPolicy(
  sql: Sql,
  admin: TeamUser,
  input: unknown,
  meta?: RequestMeta,
): Promise<MemberKeyResult> {
  if (!isOwnerRole(admin.role)) {
    return { ok: false, message: 'Only the organization’s owner can change how AI is paid for.' };
  }

  const policy = parseAiKeysPolicy(input);

  if (!policy) {
    return { ok: false, message: 'Unknown choice.' };
  }

  await sql`
    insert into workspace_prefs (id, ai_keys_policy, updated_by, updated_at) values (1, ${policy}, ${admin.id}, now())
    on conflict (org_id, id) do update set ai_keys_policy = excluded.ai_keys_policy, updated_by = excluded.updated_by, updated_at = now()`;
  await audit(sql, {
    actorId: admin.id,
    actorEmail: admin.email,
    action: 'workspace.ai_keys_policy',
    target: policy,
    ip: meta?.ip,
    detail: {},
  });

  return {
    ok: true,
    message:
      policy === 'byok'
        ? 'Everyone now builds with their own key.'
        : policy === 'shared'
          ? 'Everyone now builds on the organization’s key.'
          : 'People use their own key if they add one, otherwise the organization’s.',
  };
}

/**
 * Which keys a person's request may use. 'shared': the organization's keys only (personal keys
 * are ignored). Otherwise, with their own keys routing sees only their services, so every call
 * is billed to them; without, the organization's keys are used unless the owner chose 'byok'
 * (then `blocked` explains what to do).
 */
export function keysForRequest(
  ownKeys: Record<string, string>,
  policy: AiKeysPolicy,
  hasTeamKeys = true,
): { ownOnly: boolean; useOwnKeys: boolean; blocked: string | null } {
  if (policy === 'shared') {
    return {
      ownOnly: false,
      useOwnKeys: false,
      blocked: hasTeamKeys
        ? null
        : 'Your organization hasn’t added its AI key yet. Ask the owner to add one in Workspace keys, then send your message again.',
    };
  }

  const hasOwn = Object.values(ownKeys).some(Boolean);

  if (hasOwn) {
    return { ownOnly: true, useOwnKeys: true, blocked: null };
  }

  if (policy === 'byok' || !hasTeamKeys) {
    return {
      ownOnly: false,
      useOwnKeys: true,
      blocked:
        'Connect your own AI to start building: open Settings → Models and sign in with OpenRouter, or add an Anthropic or OpenAI key. Then send your message again.',
    };
  }

  return { ownOnly: false, useOwnKeys: true, blocked: null };
}

/** The environment without the team's AI keys, so routing can pick only the person's own services. */
export function withoutTeamAiKeys<T extends Record<string, unknown>>(env: T): T {
  const copy: Record<string, unknown> = { ...env };

  for (const name of Object.values(TEST_NAMES)) {
    delete copy[name];
  }

  return copy as T;
}

/** Whether the team has any AI key of its own (server settings or Workspace keys). */
export function hasTeamAiKeys(env: Record<string, unknown>): boolean {
  return Object.values(TEST_NAMES).some((name) => {
    const value = env[name];
    return typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.endsWith('_here');
  });
}
