import { MCPService } from '~/lib/services/mcpService';
import { createScopedLogger } from '~/utils/logger';

const log = createScopedLogger('mcp-status');

/** Reports, per configured MCP server, whether it answered and which tools it offers. */
export async function loader() {
  try {
    const status = await MCPService.getInstance().checkServersAvailabilities();
    return Response.json(status);
  } catch (cause) {
    log.error('MCP status probe failed', cause);
    return Response.json({ error: 'Failed to check MCP servers' }, { status: 500 });
  }
}
