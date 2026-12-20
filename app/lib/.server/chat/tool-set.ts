import type { ToolSet } from 'ai';
import { policyFor } from '~/lib/common/tools/projectMcp.tools';
import type { ToolCallAnnotation } from '~/types/context';

/*
 * The tools one chat request offers the model: connector (MCP) tools, the
 * built-in project and web tools, the agent loop's plan and completion tools,
 * and use_skill for the team's skills. Built-in names must never collide, with each other or with a
 * connector's tool, or one would silently replace the other.
 */

export interface ToolGroups {
  connector: ToolSet;
  project: ToolSet;
  agent: ToolSet;

  /** use_skill, when the person has team skills. */
  skill?: ToolSet;
}

/** Names of the tools the person switched off in Settings. */
export function disabledToolNames(toolEnabled: Record<string, boolean> | undefined): string[] {
  return Object.entries(toolEnabled ?? {})
    .filter(([, enabled]) => !enabled)
    .map(([name]) => name);
}

/** Every tool of the request in one set. Throws when a built-in name is taken twice. */
export function combineTools(groups: ToolGroups): ToolSet {
  const builtIn = [...Object.keys(groups.project), ...Object.keys(groups.agent), ...Object.keys(groups.skill ?? {})];
  const seen = new Set<string>();
  const clashes = new Set<string>();

  for (const name of builtIn) {
    if (name in groups.connector || seen.has(name)) {
      clashes.add(name);
    }

    seen.add(name);
  }

  if (clashes.size > 0) {
    throw new Error(`Two tools share a name: ${[...clashes].join(', ')}`);
  }

  return { ...groups.connector, ...groups.project, ...groups.agent, ...groups.skill };
}

/** The built-in web tools among the project tools. */
export function webToolNames(project: ToolSet): string[] {
  return Object.keys(project).filter((name) => policyFor(name)?.effect === 'network');
}

/**
 * The chat annotation for a call to a built-in tool, or null for a connector
 * tool (MCPService annotates those itself).
 */
export function builtInToolCallAnnotation(
  call: { toolCallId: string; toolName: string },
  groups: Pick<ToolGroups, 'project' | 'agent' | 'skill'>,
): ToolCallAnnotation | null {
  const { toolName, toolCallId } = call;

  if (toolName in groups.project) {
    return {
      type: 'toolCall',
      toolCallId,
      serverName: policyFor(toolName)?.effect === 'network' ? 'Web MCP' : 'Project MCP',
      toolName,
      toolDescription: String(groups.project[toolName].description ?? ''),
    };
  }

  if (groups.skill && toolName in groups.skill) {
    return {
      type: 'toolCall',
      toolCallId,
      serverName: 'Team skills',
      toolName,
      toolDescription: String(groups.skill[toolName].description ?? ''),
    };
  }

  if (toolName in groups.agent) {
    return {
      type: 'toolCall',
      toolCallId,
      serverName: 'Agent',
      toolName,
      toolDescription: String(groups.agent[toolName].description ?? ''),
    };
  }

  return null;
}
