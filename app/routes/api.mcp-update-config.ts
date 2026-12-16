import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import {
  applyWorkspaceConnectors,
  ConnectorConfigError,
  loadWorkspaceConnectors,
  redactConnectors,
  sanitizeConnectors,
  saveWorkspaceConnectors,
} from '~/lib/.server/team/connectors';
import { clientIp } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { MCPService, type MCPConfig } from '~/lib/services/mcpService';
import { isAdminRole } from '~/lib/team/roles';
import { createScopedLogger } from '~/utils/logger';

/*
 * Custom connectors (MCP servers).
 * Solo: the browser sends its own list and this server applies it.
 * Team mode: the workspace list in Postgres is authoritative; admins change
 * it here and everyone else may only read it (secrets redacted).
 */

const log = createScopedLogger('connectors-config');

type SubmittedConfig = MCPConfig & { disabledServers?: MCPConfig['mcpServers'] };

const servers = () => MCPService.getInstance();
const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return Response.json({ managed: false });
  }

  const member = context.teamUser;

  if (!member) {
    return fail('Sign in required', 401);
  }

  try {
    const workspace = await applyWorkspaceConnectors(env);
    const visible = redactConnectors(workspace);

    return Response.json({
      managed: true,
      canEdit: isAdminRole(member.role),
      ...visible,
      serverTools: servers().getServerTools(),
    });
  } catch (error) {
    log.error('Workspace connectors did not load', error);
    return fail('Could not load connectors', 500);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const team = isTeamModeConfigured(env);

  try {
    const submitted = (await request.json()) as SubmittedConfig | null;

    if (typeof submitted !== 'object' || submitted === null) {
      return fail('Invalid MCP servers configuration', 400);
    }

    if (!team) {
      return Response.json(await servers().updateConfig(submitted));
    }

    const member = context.teamUser;

    if (!member || !isAdminRole(member.role)) {
      return fail('Only workspace admins can change custom connectors.', 403);
    }

    const cleaned = sanitizeConnectors(submitted, await loadWorkspaceConnectors(env));
    await saveWorkspaceConnectors(env, member, cleaned, clientIp(request));
    await applyWorkspaceConnectors(env);

    return Response.json(servers().getServerTools());
  } catch (error) {
    if (error instanceof ConnectorConfigError) {
      return fail(error.message, 400);
    }

    log.error('Connector update failed', error);

    return fail('Failed to update MCP config', 500);
  }
}
