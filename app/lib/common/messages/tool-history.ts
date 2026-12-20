import { PROJECT_TOOL_NAMES } from '~/lib/common/tools/projectMcp.tools';

/*
 * Only translate previous built-in names at the history boundary. Never register
 * a second executable tool or rewrite user text, tool arguments, or outputs.
 */
const previousNames = new Map<string, string>([
  ['agent_plan', 'build_plan'],
  ['agent_complete', 'build_finish'],
  ['web_search', 'research_search'],
  ['web_fetch', 'research_fetch'],
  ['project_list_files', 'workspace_list_paths'],
]);

for (const name of PROJECT_TOOL_NAMES) {
  if (name.startsWith('workspace_')) {
    previousNames.set(name.replace(/^workspace_/, 'project_'), name);
  }
}

export const historicalName = (name: string) => previousNames.get(name) ?? name;

/** Copy only messages with legacy static tool parts. Dynamic connector names belong to their provider. */
export function upgradeToolHistory<T>(message: T): T {
  if (!message || typeof message !== 'object' || !('parts' in message) || !Array.isArray(message.parts)) {
    return message;
  }

  let changed = false;

  const parts = message.parts.map((part) => {
    if (typeof part?.type !== 'string' || !part.type.startsWith('tool-')) {
      return part;
    }

    const updated = previousNames.get(part.type.slice(5));

    if (!updated) {
      return part;
    }

    changed = true;

    return { ...part, type: `tool-${updated}` };
  });

  return changed ? { ...message, parts } : message;
}
