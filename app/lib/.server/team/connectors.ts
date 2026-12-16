import type { TeamUser } from './auth';
import { decryptSecret, encryptSecret } from './secrets';
import { audit } from './security';
import { withSql, type TeamEnv } from './sql';
import { currentOrgId } from './tenant';
import { checkPublicUrl, guardedFetch, UnsafeUrlError } from '~/lib/.server/net/public-url';
import { MCPService, type MCPConfig } from '~/lib/services/mcpService';

/*
 * Custom connectors in team mode belong to the workspace: one shared list,
 * stored encrypted in Postgres, changed by admins only. Only remote https
 * servers are allowed (a "command" server would run programs on the Studio),
 * and only on public addresses: never loopback, private networks or cloud
 * metadata (checked when saved, and again on every request, after DNS).
 * Tokens never leave the server: what browsers get has header values blanked.
 */

export interface WorkspaceConnectors {
  mcpConfig: MCPConfig;
  disabledServers: MCPConfig['mcpServers'];
}

const EMPTY: WorkspaceConnectors = { mcpConfig: { mcpServers: {} }, disabledServers: {} };
const CONTEXT = 'workspace-connectors';
const MAX_SERVERS = 50;

export class ConnectorConfigError extends Error {}

type ServerConfig = MCPConfig['mcpServers'][string];

function remoteOnly(servers: unknown): MCPConfig['mcpServers'] {
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new ConnectorConfigError('Connector list is not valid.');
  }

  const entries = Object.entries(servers as Record<string, unknown>);

  if (entries.length > MAX_SERVERS) {
    throw new ConnectorConfigError(`A workspace can have up to ${MAX_SERVERS} custom connectors.`);
  }

  const result: MCPConfig['mcpServers'] = {};

  for (const [name, raw] of entries) {
    if (!/^[\w .-]{1,64}$/.test(name)) {
      throw new ConnectorConfigError(`"${name.slice(0, 64)}" is not a valid connector name.`);
    }

    const config = raw as Record<string, unknown>;
    const url = typeof config?.url === 'string' ? config.url : '';

    let parsed: URL;

    try {
      parsed = new URL(url);
    } catch {
      throw new ConnectorConfigError(`"${name}" needs a web address that starts with https://.`);
    }

    if (parsed.protocol !== 'https:') {
      throw new ConnectorConfigError(`"${name}" needs a web address that starts with https://.`);
    }

    try {
      checkPublicUrl(parsed);
    } catch (error) {
      throw new ConnectorConfigError(
        `"${name}": ${error instanceof UnsafeUrlError ? error.message : 'that web address is not allowed.'}`,
      );
    }

    const headers: Record<string, string> = {};

    if (config.headers && typeof config.headers === 'object') {
      for (const [header, value] of Object.entries(config.headers as Record<string, unknown>)) {
        if (/^[A-Za-z0-9-]{1,64}$/.test(header) && typeof value === 'string' && value.length <= 4096) {
          headers[header] = value;
        }
      }
    }

    result[name] = {
      type: config.type === 'sse' ? 'sse' : 'streamable-http',
      url: parsed.toString(),
      ...(Object.keys(headers).length ? { headers } : {}),
    } as ServerConfig;
  }

  return result;
}

/** Validate an admin's submission; a blank header value keeps the stored one. */
export function sanitizeConnectors(input: unknown, previous: WorkspaceConnectors = EMPTY): WorkspaceConnectors {
  const body = (input ?? {}) as { mcpServers?: unknown; disabledServers?: unknown };
  const mcpServers = remoteOnly(body.mcpServers ?? {});
  const disabledServers = remoteOnly(body.disabledServers ?? {});
  const before = { ...previous.disabledServers, ...previous.mcpConfig.mcpServers };

  for (const servers of [mcpServers, disabledServers]) {
    for (const [name, config] of Object.entries(servers)) {
      const old = before[name] as { url?: string; headers?: Record<string, string> } | undefined;
      const current = config as { url: string; headers?: Record<string, string> };

      if (!old?.headers || old.url !== current.url || !current.headers) {
        continue;
      }

      for (const [header, value] of Object.entries(current.headers)) {
        if (value === '' && old.headers[header]) {
          current.headers[header] = old.headers[header];
        }
      }
    }
  }

  return { mcpConfig: { mcpServers }, disabledServers };
}

/** What browsers see: the same list with every header value blanked. */
export function redactConnectors(value: WorkspaceConnectors): WorkspaceConnectors {
  const redact = (servers: MCPConfig['mcpServers']) =>
    Object.fromEntries(
      Object.entries(servers).map(([name, config]) => {
        const headers = (config as { headers?: Record<string, string> }).headers;

        return [
          name,
          headers
            ? { ...config, headers: Object.fromEntries(Object.keys(headers).map((header) => [header, ''])) }
            : config,
        ];
      }),
    ) as MCPConfig['mcpServers'];

  return {
    mcpConfig: { mcpServers: redact(value.mcpConfig.mcpServers) },
    disabledServers: redact(value.disabledServers),
  };
}

/*
 * A connector saved before a rule tightened (for example one on a private
 * address) is dropped on its own when the list loads, so it never switches off
 * the workspace's other connectors.
 */
export function keepValidServers(input: unknown): unknown {
  const body = (input ?? {}) as { mcpServers?: Record<string, unknown>; disabledServers?: Record<string, unknown> };

  const filter = (servers: Record<string, unknown> | undefined) =>
    Object.fromEntries(
      Object.entries(servers ?? {}).filter(([name, config]) => {
        try {
          sanitizeConnectors({ mcpServers: { [name]: config } });
          return true;
        } catch {
          console.warn(`Connector "${name}" no longer passes the safety checks and was skipped`);
          return false;
        }
      }),
    );

  return { mcpServers: filter(body.mcpServers), disabledServers: filter(body.disabledServers) };
}

export async function loadWorkspaceConnectors(env: TeamEnv): Promise<WorkspaceConnectors> {
  const rows = await withSql(
    env,
    (sql) => sql<{ config_encrypted: string }[]>`
    select config_encrypted from workspace_connectors where id = 1`,
  );

  if (!rows[0]) {
    return EMPTY;
  }

  try {
    return sanitizeConnectors(
      keepValidServers(JSON.parse(await decryptSecret(env, rows[0].config_encrypted, CONTEXT))),
    );
  } catch (error) {
    console.error('Workspace connectors could not be read; starting with none', error);
    return EMPTY;
  }
}

export async function saveWorkspaceConnectors(
  env: TeamEnv,
  admin: TeamUser,
  value: WorkspaceConnectors,
  ip?: string | null,
): Promise<void> {
  const sealed = await encryptSecret(env, JSON.stringify(value), CONTEXT);

  await withSql(env, async (sql) => {
    await sql`
      insert into workspace_connectors (id, config_encrypted, updated_by, updated_at)
      values (1, ${sealed}, ${admin.id}, now())
      on conflict (org_id, id) do update
        set config_encrypted = excluded.config_encrypted, updated_by = excluded.updated_by, updated_at = now()`;
    await audit(sql, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'workspace.connectors',
      target: 'custom connectors',
      ip,
      detail: {
        enabled: Object.keys(value.mcpConfig.mcpServers),
        disabled: Object.keys(value.disabledServers),
      },
    });
  });

  appliedSignature.delete(currentOrgId() ?? '');
}

/** What each organization's connector service was last configured with. */
const appliedSignature = new Map<string, string>();

const publicFetch = guardedFetch();

/** Make the shared connector service match what the workspace has saved. */
export async function applyWorkspaceConnectors(env: TeamEnv): Promise<WorkspaceConnectors> {
  const value = await loadWorkspaceConnectors(env);
  const signature = JSON.stringify(value.mcpConfig);

  const key = currentOrgId() ?? '';

  if (signature !== appliedSignature.get(key)) {
    await MCPService.getInstance().updateConfig(value.mcpConfig, { fetch: publicFetch as typeof fetch });
    appliedSignature.set(key, signature);
  }

  return value;
}
