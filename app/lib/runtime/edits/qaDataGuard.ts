import { projectRuntime } from '~/lib/project-runtime';
import { chatId } from '~/lib/stores/conversation/active-chat';
import { devProcesses } from '~/lib/stores/preview/dev-server';
import { qaDataBusy } from '~/lib/stores/qa';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { BACKEND_FILE } from '~/lib/team/backend-config';
import {
  protectQaData,
  type QaBackendData,
  type QaDataFs,
  type QaDataGuard,
  type QaDevServer,
} from '~/lib/team/qa-data';
import { WORK_DIR } from '~/utils/constants';

/*
 * The browser side of app/lib/team/qa-data.ts: the sandbox's file
 * system, the dev server Studio started (through the project tools, like the
 * preview's boot watchdog) and Studio's copy of the built-in backend's data.
 */

const POLL_MS = 250;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs;

  while (!condition()) {
    if (Date.now() >= end) {
      return false;
    }

    await sleep(POLL_MS);
  }

  return true;
}

function containerFs(): QaDataFs {
  const absolute = (path: string) => `${WORK_DIR}/${path}`;
  const fs = async () => (await projectRuntime).fs;

  return {
    async exists(path) {
      const parent = path.split('/').slice(0, -1).join('/');
      const name = path.split('/').pop();

      try {
        const entries = await (await fs()).readdir(absolute(parent), { withFileTypes: true });
        return entries.some((entry) => entry.name === name);
      } catch {
        return false;
      }
    },
    async readdir(path) {
      const entries = await (await fs()).readdir(absolute(path), { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
    },
    async readFile(path) {
      return (await fs()).readFile(absolute(path));
    },
    async writeFile(path, data) {
      await (await fs()).writeFile(absolute(path), data);
    },
    async mkdir(path) {
      await (await fs()).mkdir(absolute(path), { recursive: true });
    },
    async rm(path) {
      await (await fs()).rm(absolute(path), { recursive: true, force: true });
    },
    async rename(from, to) {
      await (await fs()).rename(absolute(from), absolute(to));
    },
  };
}

function studioDevServer(): QaDevServer {
  // The ports the app served before it was stopped: it is live again when they all are.
  let ports: number[] = [];

  const open = () => workbenchStore.previews.get();

  /** Runs a project tool and hands back its structured reply; a tool error becomes a thrown Error. */
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { callProjectMcpTool } = await import('~/lib/runtime/tools/browser-tools');
    const { isError, structuredContent } = await callProjectMcpTool(name, args);
    const reply = structuredContent as { error?: unknown; status?: unknown } | undefined;

    if (!isError) {
      return reply;
    }

    throw new Error(typeof reply?.error === 'string' ? reply.error : `${name} failed`);
  };

  return {
    current() {
      const run = devProcesses.get().run;
      return run && run.exitCode === undefined ? { processId: run.processId, command: run.command } : null;
    },
    async stop(processId, timeoutMs) {
      ports = open().map((preview) => preview.port);
      await tool('workspace_stop_process', { processId });

      return until(() => {
        const run = devProcesses.get().run;
        const exited = run?.processId !== processId || run.exitCode !== undefined;

        return exited && !open().some((preview) => ports.includes(preview.port));
      }, timeoutMs);
    },
    async start(command) {
      // Still serving (it never stopped): starting it again would only fight it for the ports.
      if (ports.length > 0 && ports.every((port) => open().some((preview) => preview.port === port && preview.ready))) {
        return;
      }

      const started = await tool('workspace_run_command', { command, purpose: 'run' });

      if (started?.status === 'waiting-for-install') {
        throw new Error('the app is still installing what it needs');
      }
    },
    async waitLive(timeoutMs) {
      const ready = (port: number) => open().some((preview) => preview.port === port && preview.ready);
      const all = await until(() => ports.length > 0 && ports.every(ready), timeoutMs);

      // A port that never came back (a helper that isn't part of the app) doesn't hold the check.
      return all || (ports.length > 0 && ready(Math.min(...ports)));
    },
  };
}

function studioBackend(project: string): QaBackendData {
  type CheckpointReply = { saved?: boolean; reason?: string; error?: string };

  const call = async (op: 'qa-save' | 'qa-restore'): Promise<CheckpointReply | null> => {
    const body = JSON.stringify({ op, project });

    const response = await fetch('/api/checkpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

    // No signed-in team means no Dev backend holding data.
    if (response.status === 401) {
      return null;
    }

    const reply = (await response.json().catch(() => ({}))) as CheckpointReply;

    if (response.ok) {
      return reply;
    }

    throw new Error(reply.error || `Studio answered ${response.status}`);
  };

  return {
    async save() {
      const data = await call('qa-save');

      if (!data || data.saved) {
        return data ? 'saved' : 'none';
      }

      if (data.reason === 'no-app') {
        return 'none';
      }

      throw new Error(data.reason === 'too-large' ? 'there is too much data to copy' : 'Studio could not copy it');
    },
    async restore() {
      await call('qa-restore');
    },
  };
}

/** The full-stack starter keeps its preview data in PGlite (node_modules/.pglite). */
export function usesPglite(files: Record<string, string>) {
  return /"@electric-sql\/pglite"\s*:/.test(files['package.json'] ?? '');
}

/** Copies the preview's data before a QA run; the guard's restore() puts it back. */
export function guardPreviewData(files: Record<string, string>): Promise<QaDataGuard> {
  const project = chatId.get();

  return protectQaData({
    pglite: usesPglite(files),
    fs: containerFs(),
    devServer: studioDevServer(),
    backend: files[BACKEND_FILE] !== undefined && project ? studioBackend(project) : undefined,
    setBusy: (busy) => qaDataBusy.set(busy),
  });
}
