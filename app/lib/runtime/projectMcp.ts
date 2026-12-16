/*
 * The project tools a model uses while it builds, served by a genuine MCP
 * server and client connected inside the browser tab. A bridge serves one
 * project generation in one chat, and stops acting or answering as soon as
 * either changes.
 *
 * Tool bodies live beside this file: projectMcp.files.ts (files and
 * discovery) and projectMcp.commands.ts (processes). Pure rules sit in
 * projectMcp.support.ts; names and input schemas in projectMcp.shared.ts.
 */
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport as LinkedTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as ToolHost } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getFileRevision } from './projectFileValidation';
import { registerCommandTools } from './projectMcp.commands';
import { registerDiscoveryTools, registerFileTools } from './projectMcp.files';
import {
  CHAT_CHANGED_BEFORE,
  PROJECT_CHANGED_BEFORE,
  PROJECT_CHANGED_DURING,
  type BridgeScope,
  type ToolServer,
} from './projectMcp.scope';
import { projectToolDefinitions as tools } from './projectMcp.shared';
import { toolFailure, toolSuccess } from './projectMcp.support';
import { PROJECT_TOOL_NAMES as toolNames, type ProjectToolName } from './projectMcp.tools';
import { chatId as activeChat } from '~/lib/persistence/useChatHistory';
import { resetDevProcesses } from '~/lib/stores/dev-server';
import { workbenchStore as workbench } from '~/lib/stores/workbench';
import type { ProjectCommands as RestoreCommands } from '~/utils/projectCommands';

export { COMMAND_WAIT_MS } from './projectMcp.commands';

/** Browser-side limit on one tool call; the MCP default (60s) is too short for a long check. */
const CALL_TIMEOUT_MS = 180_000;

const KNOWN_TOOLS: ReadonlySet<string> = new Set(toolNames);

/** What a caller may pin a call to; a mismatch refuses the call. */
type CallOptions = Partial<{ signal: AbortSignal; generation: number; chatId: string }>;

/** Throws when the caller expected a different project generation or chat. */
function checkExpected(options: CallOptions | undefined, generation: number, chat: string | undefined) {
  if (options?.generation !== undefined && options.generation !== generation) {
    throw new Error(PROJECT_CHANGED_BEFORE);
  }

  if (options?.chatId !== undefined && options.chatId !== chat) {
    throw new Error(CHAT_CHANGED_BEFORE);
  }
}

const WEB_ENDPOINT = '/api/web-search';

async function postWebSearch(payload: Record<string, unknown>, label: string, signal: AbortSignal) {
  const init: RequestInit = { method: 'POST', body: JSON.stringify(payload), signal };
  init.headers = { 'Content-Type': 'application/json' };

  const response = await fetch(WEB_ENDPOINT, init);

  type Answer = { success?: boolean; data?: unknown; error?: string };

  const answer = (await response.json().catch(() => ({}))) as Answer;

  if (response.ok && answer.success) {
    return answer.data;
  }

  throw new Error(answer.error || `${label} failed (${response.status}).`);
}

function registerWebTools(server: ToolServer) {
  server.registerTool('web_search', tools.web_search, async ({ query, limit = 5 }, { signal }) => {
    try {
      return toolSuccess(await postWebSearch({ operation: 'search', query, limit }, 'Web search', signal));
    } catch (failure) {
      return toolFailure(failure);
    }
  });

  server.registerTool('web_fetch', tools.web_fetch, async ({ url }, { signal }) => {
    try {
      return toolSuccess(await postWebSearch({ url }, 'Web fetch', signal));
    } catch (failure) {
      return toolFailure(failure);
    }
  });
}

/** Opens a local MCP server/client pair bound to the project and chat active right now. */
export const createProjectMcpBridge = async () => {
  const generation = workbench.projectGeneration.get();
  const ownerChat = activeChat.get();

  /** Aborted once the bridge is out of date or closed; wakes every wait. */
  const retirement = new AbortController();

  /** Revisions the model has seen (read or written), so a text patch may skip a fresh read. */
  const revisions = new Map<string, string>();

  const live = () => workbench.projectGeneration.get() === generation && activeChat.get() === ownerChat;

  const scope: BridgeScope = {
    generation,
    live,
    retired: retirement.signal,
    ensureLive() {
      if (!live()) {
        throw new Error(PROJECT_CHANGED_DURING);
      }
    },
    echo(text) {
      if (live()) {
        workbench.writeToDevrTerminal(text);
      }
    },
    noteRevision: (relative, content) =>
      getFileRevision(content).then((seen) => {
        revisions.set(relative, seen);
        return seen;
      }),
    seenRevision: (relative) => revisions.get(relative),
  };

  // The preview explains a slow start from these; a new bridge starts with none.
  resetDevProcesses();

  const VERSION = '1.0.0';
  const server = new ToolHost({ version: VERSION, name: 'devr-project' });
  registerFileTools(server, scope);
  registerDiscoveryTools(server, scope);

  const stopProcesses = registerCommandTools(server, scope);
  registerWebTools(server);

  const [clientEnd, serverEnd] = LinkedTransport.createLinkedPair();
  const client = new McpClient({ version: VERSION, name: 'devr-project-client' });
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);

  const unwatchProject = workbench.projectGeneration.listen(() => {
    retirement.abort();
    stopProcesses();
  });

  const unwatchChat = activeChat.listen(() => {
    if (!live()) {
      retirement.abort();
    }
  });

  let closed = false;

  return {
    generation: () => generation,

    async callTool(name: string, args: Record<string, unknown>, options?: CallOptions) {
      const refusal = closed
        ? 'Project MCP bridge is closed.'
        : KNOWN_TOOLS.has(name)
          ? undefined
          : `Unknown project tool: ${name}`;

      if (refusal) {
        throw new Error(refusal);
      }

      checkExpected(options, generation, ownerChat);
      scope.ensureLive();

      const result = await client.callTool({ name: name as ProjectToolName, arguments: args }, undefined, {
        signal: options?.signal,
        timeout: CALL_TIMEOUT_MS,
      });

      scope.ensureLive();

      return result;
    },

    async close() {
      closed = true;
      unwatchProject();
      unwatchChat();
      retirement.abort();
      stopProcesses();

      for (const end of [client, server]) {
        await end.close();
      }
    },
  };
};

type Bridge = Awaited<ReturnType<typeof createProjectMcpBridge>>;

/** The single bridge the app shares, tagged with the project generation it serves. */
let current: { generation: number; bridge: Promise<Bridge> } | undefined;

function sharedBridge(generation: number) {
  if (current?.generation === generation) {
    return current;
  }

  const outgoing = current?.bridge;

  const opening = async () => {
    const old = await outgoing?.catch(() => undefined);
    await old?.close();

    if (workbench.projectGeneration.get() !== generation) {
      throw new Error(PROJECT_CHANGED_BEFORE);
    }

    const fresh = await createProjectMcpBridge();

    return fresh;
  };

  // Set synchronously so calls made together share one bridge (and its known revisions).
  current = { generation, bridge: opening() };

  return current;
}

/** Calls a project tool on the shared bridge of the active project. */
export async function callProjectMcpTool(name: string, args: Record<string, unknown>, options?: CallOptions) {
  const generation = workbench.projectGeneration.get();
  checkExpected(options, generation, activeChat.get());

  const entry = sharedBridge(generation);

  const bridge = await entry.bridge.catch((failure: unknown) => {
    // A bridge that failed to open must not be handed to the next caller.
    if (current === entry) {
      current = undefined;
    }

    throw failure;
  });

  return bridge.callTool(name, args, { ...options, generation });
}

/** Starts a restored project with the same command tools a live build uses. */
export async function startRestoredProject(commands: RestoreCommands, pin: { generation: number; chatId: string }) {
  const { setupCommand, startCommand } = commands;

  const invoke = async (name: ProjectToolName, args: Record<string, unknown>) => {
    const outcome = await callProjectMcpTool(name, args, pin);
    const fields = outcome.structuredContent as Record<string, unknown> | undefined;

    if (!outcome.isError) {
      return fields;
    }

    throw new Error(typeof fields?.error === 'string' ? fields.error : 'Project setup command failed.');
  };

  if (setupCommand) {
    let install = await invoke('project_run_command', { command: setupCommand, purpose: 'install' });

    const installId = install?.processId;

    while (typeof installId === 'string' && install?.status === 'running') {
      install = await invoke('project_get_process_output', { processId: installId });
    }

    const installed = install?.exitCode === 0;

    if (!installed) {
      throw new Error('The setup step ended without confirming that dependencies installed.');
    }
  }

  if (startCommand) {
    await invoke('project_run_command', { command: startCommand, purpose: 'run' });
  }
}

/** Closes the shared bridge, stopping every command it started. */
export const closeProjectMcpBridge = async () => {
  const pending = current?.bridge;
  current = undefined;

  if (!pending) {
    return;
  }

  const open = await pending.catch(() => undefined);
  await open?.close();
};
