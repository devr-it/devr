/*
 * Answers to tool calls the model made: which ones the browser runs itself
 * (project tools, once the person approves), which it forwards untouched, and
 * how a project tool's MCP result becomes the tool output the model reads.
 * Pure; useChatToolOutput does the running.
 */

import { PROJECT_TOOL_NAMES } from '~/lib/common/tools/projectMcp.tools';
import { TOOL_EXECUTION_APPROVAL } from '~/utils/constants';

const PROJECT_TOOLS: ReadonlySet<string> = new Set(PROJECT_TOOL_NAMES);

export function isProjectTool(name: string): boolean {
  return PROJECT_TOOLS.has(name);
}

export const REJECTED_OUTPUT = { isError: true, denied: true, error: 'Tool execution was rejected.' } as const;
export const NO_INPUT_OUTPUT = { isError: true, error: 'The approved action came without its input.' } as const;
export const PROJECT_CHANGED_OUTPUT = {
  isError: true,
  error: 'Another project was opened before this was approved.',
} as const;

/*
 * ignore: the server answers this call itself, or a run already started; an output here would race it.
 * forward: not ours to run; hand the output to the chat as given.
 * reply: answer with this output instead.
 * run: an approved project tool; run it in the browser.
 */
export type ToolAnswerRoute =
  { kind: 'ignore' } | { kind: 'forward' } | { kind: 'reply'; output: unknown } | { kind: 'run' };

export function routeToolAnswer(input: {
  tool: string;
  output: unknown;
  serverTool: boolean;
  alreadyRunning: boolean;
}): ToolAnswerRoute {
  if (input.serverTool) {
    return { kind: 'ignore' };
  }

  if (!isProjectTool(input.tool)) {
    return { kind: 'forward' };
  }

  if (input.output === TOOL_EXECUTION_APPROVAL.REJECT) {
    // Once a run has started, its own result is the answer.
    return input.alreadyRunning ? { kind: 'ignore' } : { kind: 'reply', output: REJECTED_OUTPUT };
  }

  if (input.output !== TOOL_EXECUTION_APPROVAL.APPROVE) {
    return { kind: 'forward' };
  }

  return input.alreadyRunning ? { kind: 'ignore' } : { kind: 'run' };
}

/** Tool arguments are only usable as a plain object. */
export function asToolArguments(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The note the build timeline keeps for a command run, e.g. `purpose=install cmd="npm i"`. */
export function timingNote(tool: string, args: Record<string, unknown>): string {
  if (tool !== 'workspace_run_command') {
    return '';
  }

  const command = String(args.command ?? '').slice(0, 60);

  return `purpose=${String(args.purpose ?? 'other')} cmd=${JSON.stringify(command)}`;
}

export interface McpToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** What the model sees: structured data when the tool gave some, otherwise its content; errors always carry text. */
export function toolOutputFromMcp(result: McpToolResult): Record<string, unknown> {
  if (!result.isError) {
    return result.structuredContent ?? { content: result.content ?? [] };
  }

  const text = (result.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  return {
    ...result.structuredContent,
    isError: true,
    error: result.structuredContent?.error ?? (text || 'Project MCP tool failed.'),
  };
}

export function errorOutput(error: unknown): { isError: true; error: string } {
  return { isError: true, error: error instanceof Error ? error.message : String(error) };
}
