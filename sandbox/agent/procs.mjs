import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AgentError, resolveInside } from './paths.mjs';

const MAX_RUNNING = 20;
const KEEP_FINISHED = 50;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIMEOUT = 24 * 60 * 60 * 1000;

/**
 * Commands run with `sh -lc` in their own process group, so stopping one stops everything it
 * started. Output is kept (the last 1 MB) so a viewer who connects late sees what happened.
 */
export function createProcesses({ root, baseEnv = process.env, onEvent = () => {} }) {
  const all = new Map();

  function summary(proc) {
    return {
      id: proc.id,
      command: proc.command,
      cwd: proc.cwd,
      status: proc.status,
      exitCode: proc.exitCode,
      signal: proc.signal,
      startedAt: proc.startedAt,
      endedAt: proc.endedAt,
    };
  }

  function prune() {
    const finished = [...all.values()].filter((proc) => proc.status !== 'running');

    for (const proc of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
      all.delete(proc.id);
    }
  }

  function record(proc, stream, data) {
    const chunk = { stream, data: data.toString('utf8') };
    proc.output.push(chunk);
    proc.outputBytes += chunk.data.length;

    while (proc.outputBytes > MAX_OUTPUT && proc.output.length > 1) {
      proc.outputBytes -= proc.output.shift().data.length;
      proc.trimmed = true;
    }

    for (const listener of proc.listeners) {
      listener({ type: 'output', ...chunk });
    }
  }

  async function start({ command, cwd = '.', env = {}, timeoutMs } = {}) {
    if (typeof command !== 'string' || command.trim().length === 0 || command.length > 10_000) {
      throw new AgentError(400, 'bad_command', 'command must be 1 to 10,000 characters.');
    }

    if ([...all.values()].filter((proc) => proc.status === 'running').length >= MAX_RUNNING) {
      throw new AgentError(429, 'too_many', `At most ${MAX_RUNNING} commands can run at once; stop one first.`);
    }

    const folder = await resolveInside(root, cwd);
    const extra = Object.fromEntries(
      Object.entries(env && typeof env === 'object' ? env : {})
        .filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string')
        .slice(0, 100),
    );

    const id = randomUUID();
    const child = spawn('sh', ['-lc', command], {
      cwd: folder,
      env: { ...baseEnv, ...extra },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const proc = {
      id,
      command,
      cwd,
      child,
      status: 'running',
      exitCode: null,
      signal: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      output: [],
      outputBytes: 0,
      trimmed: false,
      listeners: new Set(),
      timer: null,
    };

    all.set(id, proc);
    prune();

    child.stdout.on('data', (data) => record(proc, 'stdout', data));
    child.stderr.on('data', (data) => record(proc, 'stderr', data));
    child.stdin.on('error', () => undefined);

    child.on('error', (error) => record(proc, 'stderr', Buffer.from(`${error.message}\n`)));
    child.on('close', (code, signal) => {
      clearTimeout(proc.timer);
      proc.status = 'exited';
      proc.exitCode = code;
      proc.signal = signal;
      proc.endedAt = new Date().toISOString();

      for (const listener of proc.listeners) {
        listener({ type: 'exit', exitCode: code, signal });
      }

      proc.listeners.clear();
      onEvent({ type: 'process', ...summary(proc) });
    });

    const limit = Number(timeoutMs);

    if (Number.isFinite(limit) && limit > 0) {
      proc.timer = setTimeout(() => stop(id, 'SIGKILL'), Math.min(limit, MAX_TIMEOUT));
    }

    onEvent({ type: 'process', ...summary(proc) });

    return summary(proc);
  }

  function get(id) {
    const proc = all.get(id);

    if (!proc) {
      throw new AgentError(404, 'not_found', 'No such command.');
    }

    return proc;
  }

  /** Replays the kept output, then streams the rest; returns an unsubscribe function. */
  function follow(id, listener) {
    const proc = get(id);

    if (proc.trimmed) {
      listener({ type: 'output', stream: 'system', data: '[earlier output trimmed]\n' });
    }

    for (const chunk of proc.output) {
      listener({ type: 'output', ...chunk });
    }

    if (proc.status !== 'running') {
      listener({ type: 'exit', exitCode: proc.exitCode, signal: proc.signal });
      return () => undefined;
    }

    proc.listeners.add(listener);

    return () => proc.listeners.delete(listener);
  }

  function input(id, data) {
    const proc = get(id);

    if (proc.status !== 'running') {
      throw new AgentError(409, 'not_running', 'That command has finished.');
    }

    if (typeof data !== 'string' || data.length > 64 * 1024) {
      throw new AgentError(400, 'bad_input', 'input must be a string up to 64 KB.');
    }

    proc.child.stdin.write(data);

    return summary(proc);
  }

  function stop(id, signal = 'SIGTERM') {
    const proc = get(id);

    if (proc.status === 'running') {
      try {
        process.kill(-proc.child.pid, signal);
      } catch {
        // already gone
      }

      if (signal !== 'SIGKILL') {
        setTimeout(() => proc.status === 'running' && stop(id, 'SIGKILL'), 3000).unref();
      }
    }

    return summary(proc);
  }

  function list() {
    return [...all.values()].map(summary);
  }

  function stopAll() {
    for (const proc of all.values()) {
      if (proc.status === 'running') {
        stop(proc.id, 'SIGKILL');
      }
    }
  }

  return { start, follow, input, stop, list, stopAll, summary: (id) => summary(get(id)) };
}
