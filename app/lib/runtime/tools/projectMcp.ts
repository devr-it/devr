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
import { registerCommandTools } from './projectMcp.commands';
import { registerDiscoveryTools, registerFileTools } from './projectMcp.files';
import {
  CHAT_CHANGED_BEFORE,
  PROJECT_CHANGED_BEFORE,
  PROJECT_CHANGED_DURING,
  type BridgeScope,
  type ToolHostServices,
  type ToolServer,
} from './projectMcp.scope';
import { toolFailure, toolSuccess } from './projectMcp.support';
import {
  projectToolDefinitions as tools,
  isRegisteredTool,
  type RegisteredTool as ProjectToolName,
} from '~/lib/common/tools/projectMcp.shared';
import { getFileRevision } from '~/lib/runtime/edits/projectFileValidation';
import type { ProjectCommands as RestoreCommands } from '~/utils/projectCommands';

export { COMMAND_WAIT_MS } from './projectMcp.commands';

/** Browser-side limit on one tool call; the MCP default (60s) is too short for a long check. */
const CALL_TIMEOUT_MS = 180_000;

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
  server.registerTool('research_search', tools.research_search, async ({ query, limit = 5 }, { signal }) => {
    try {
      return toolSuccess(await postWebSearch({ operation: 'search', query, limit }, 'Web search', signal));
    } catch (failure) {
      return toolFailure(failure);
    }
  });

  server.registerTool('research_fetch', tools.research_fetch, async ({ url }, { signal }) => {
    try {
      return toolSuccess(await postWebSearch({ url }, 'Web fetch', signal));
    } catch (failure) {
      return toolFailure(failure);
    }
  });
}

/** Opens a local MCP server/client pair bound to the project and chat active right now. */
async function openBridge(host: ToolHostServices) {
  const { workspace, chat } = host;
  const generation = workspace.projectGeneration.get();
  const ownerChat = chat.get();

  /** Aborted once the bridge is out of date or closed; wakes every wait. */
  const retirement = new AbortController();

  /** Revisions the model has seen (read or written), so a text patch may skip a fresh read. */
  const revisions = new Map<string, string>();
  const hashing = new Map<string, symbol>();

  const live = () =>
    !retirement.signal.aborted && workspace.projectGeneration.get() === generation && chat.get() === ownerChat;

  const scope: BridgeScope = {
    processes: host.processes,
    workspace,
    runtime: () => host.runtime(),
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
        workspace.writeToDevrTerminal(text);
      }
    },
    async noteRevision(relative, content) {
      const token = Symbol();
      hashing.set(relative, token);

      try {
        const revision = await getFileRevision(content);

        if (live() && hashing.get(relative) === token) {
          revisions.set(relative, revision);
        }

        return revision;
      } finally {
        if (hashing.get(relative) === token) {
          hashing.delete(relative);
        }
      }
    },
    seenRevision: (relative) => revisions.get(relative),
  };

  // The preview explains a slow start from these; a new bridge starts with none.
  host.processes?.resetDevProcesses();

  const VERSION = '1.0.0';
  const server = new ToolHost({ version: VERSION, name: 'devr-project' });
  registerFileTools(server, scope);
  registerDiscoveryTools(server, scope);

  const stopProcesses = registerCommandTools(server, scope);
  registerWebTools(server);

  const [clientEnd, serverEnd] = LinkedTransport.createLinkedPair();
  const client = new McpClient({ version: VERSION, name: 'devr-project-client' });

  try {
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
    scope.ensureLive();
  } catch (failure) {
    retirement.abort();
    stopProcesses();
    await Promise.allSettled([client.close(), server.close()]);
    throw failure;
  }

  const unwatchProject = workspace.projectGeneration.listen(() => {
    retirement.abort();
    stopProcesses();
  });

  const unwatchChat = chat.listen(() => {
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
        : isRegisteredTool(name)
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
      if (closed) {
        return;
      }

      closed = true;
      unwatchProject();
      unwatchChat();
      retirement.abort();
      stopProcesses();

      try {
        await client.close();
      } finally {
        await server.close();
      }
    },
  };
}

type Bridge = Awaited<ReturnType<typeof openBridge>>;

/** Each host owns an independent connection and lifetime. Same-project requests share startup. */
export function createToolSession(host: ToolHostServices) {
  type Entry = { generation: number; chatId: string | undefined; bridge: Promise<Bridge> };

  let current: Entry | undefined;

  function acquire(generation: number, chatId: string | undefined): Entry {
    if (current?.generation === generation && current.chatId === chatId) {
      return current;
    }

    const previous = current;

    const opening = async () => {
      const old = await previous?.bridge.catch(() => undefined);
      await old?.close();

      if (host.workspace.projectGeneration.get() !== generation) {
        throw new Error(PROJECT_CHANGED_BEFORE);
      }

      if (host.chat.get() !== chatId) {
        throw new Error(CHAT_CHANGED_BEFORE);
      }

      return openBridge(host);
    };
    current = { generation, chatId, bridge: opening() };

    return current;
  }

  async function callProjectMcpTool(name: string, args: Record<string, unknown>, options?: CallOptions) {
    const generation = host.workspace.projectGeneration.get();
    const chatId = host.chat.get();
    checkExpected(options, generation, chatId);

    const entry = acquire(generation, chatId);

    const bridge = await entry.bridge.catch((failure: unknown) => {
      if (current === entry) {
        current = undefined;
      }

      throw failure;
    });

    if (current !== entry) {
      throw new Error(PROJECT_CHANGED_BEFORE);
    }

    return bridge.callTool(name, args, { ...options, generation });
  }

  /** Starts a restored project with the same command tools a live build uses. */
  async function startRestoredProject(commands: RestoreCommands, pin: { generation: number; chatId: string }) {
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
      let install = await invoke('workspace_run_command', { command: setupCommand, purpose: 'install' });

      const installId = install?.processId;

      while (typeof installId === 'string' && install?.status === 'running') {
        install = await invoke('workspace_get_process_output', { processId: installId });
      }

      const installed = install?.exitCode === 0;

      if (!installed) {
        throw new Error('The setup step ended without confirming that dependencies installed.');
      }
    }

    if (startCommand) {
      await invoke('workspace_run_command', { command: startCommand, purpose: 'run' });
    }
  }

  /** Closes the shared bridge, stopping every command it started. */
  const closeProjectMcpBridge = async () => {
    const pending = current?.bridge;
    current = undefined;

    if (!pending) {
      return;
    }

    const open = await pending.catch(() => undefined);
    await open?.close();
  };

  return {
    callProjectMcpTool,
    startRestoredProject,
    closeProjectMcpBridge,
    createProjectMcpBridge: (services = host) => openBridge(services),
  };
}
