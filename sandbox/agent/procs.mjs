import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { AgentError, resolveInside } from './paths.mjs';

const MAX_RUNNING = 20;
const KEEP_FINISHED = 50;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIMEOUT = 24 * 60 * 60 * 1000;

/** What the Studio says a command is for: the app's server, a terminal, or (anything else) a task. */
const PURPOSES = new Set(['run', 'terminal']);

/** Programs that are only the terminal itself, not something running in it. */
const SHELLS = new Set(['sh', 'dash', 'bash', 'script', 'tini']);

/** Every process as { pid, parent, name }, from /proc; null where there is none to read. */
async function processTable() {
  try {
    const pids = (await fs.readdir('/proc')).filter((name) => /^\d+$/.test(name));
    const stats = await Promise.all(pids.map((pid) => fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')));

    return stats.flatMap((stat) => {
      // `pid (name) state ppid ...`; the name may itself hold spaces and brackets.
      const match = stat.match(/^(\d+) \((.*)\) \S+ (\d+)/s);
      return match ? [{ pid: Number(match[1]), parent: Number(match[3]), name: match[2] }] : [];
    });
  } catch {
    return null;
  }
}

/** Whether anything but shells runs below `pid`. */
export function runsSomething(table, pid) {
  const below = new Set([pid]);

  // Children can be listed before their parents, so go over the table until nothing new turns up.
  for (let size = 0; size !== below.size;) {
    size = below.size;

    for (const item of table) {
      if (below.has(item.parent)) {
        below.add(item.pid);
      }
    }
  }

  return table.some((item) => below.has(item.pid) && !SHELLS.has(item.name));
}

/**
 * Commands run with `sh -lc` in their own process group, so stopping one stops everything it
 * started. Output is kept (the last 1 MB) so a viewer who connects late sees what happened.
 */
export function createProcesses({ root, baseEnv = process.env, onEvent = () => {}, lastRun = null }) {
  const all = new Map();

  function summary(proc) {
    return {
      id: proc.id,
      command: proc.command,
      cwd: proc.cwd,
      status: proc.status,
      exitCode: proc.exitCode,
      signal: proc.signal,
      ...(proc.purpose ? { purpose: proc.purpose } : {}),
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
    // `at`: where this piece starts in everything the command printed, so a viewer that lost its
    // connection can continue without repeating itself.
    const chunk = { stream, data: data.toString('utf8'), at: proc.printed };
    proc.output.push(chunk);
    proc.printed += chunk.data.length;
    proc.outputBytes += chunk.data.length;

    while (proc.outputBytes > MAX_OUTPUT && proc.output.length > 1) {
      proc.outputBytes -= proc.output.shift().data.length;
      proc.trimmed = true;
    }

    for (const listener of proc.listeners) {
      listener({ type: 'output', ...chunk });
    }
  }

  async function start({ command, cwd = '.', env = {}, timeoutMs, purpose } = {}) {
    if (typeof command !== 'string' || command.trim().length === 0 || command.length > 10_000) {
      throw new AgentError(400, 'bad_command', 'command must be 1 to 10,000 characters.');
    }

    const running = [...all.values()].filter((proc) => proc.status === 'running');

    // The app's server, asked for again (after a restart here, a page reload there): the one
    // that runs is the answer. A second one would only take another port.
    if (purpose === 'run') {
      const same = running.find(
        (proc) =>
          proc.purpose === 'run' && !proc.stopping && proc.cwd === cwd && proc.command.trim() === command.trim(),
      );

      if (same) {
        return { ...summary(same), reused: true };
      }
    }

    if (running.length >= MAX_RUNNING) {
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
      purpose: PURPOSES.has(purpose) ? purpose : null,
      stopping: false,
      child,
      status: 'running',
      exitCode: null,
      signal: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      output: [],
      outputBytes: 0,
      printed: 0,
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

    if (proc.purpose === 'run') {
      void lastRun?.save({ command, cwd });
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
      proc.stopping = true;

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

  /** Whether a task runs: anything but the app's server and terminals nothing runs in. */
  async function busy() {
    const running = [...all.values()].filter((proc) => proc.status === 'running' && proc.purpose !== 'run');

    if (running.some((proc) => proc.purpose !== 'terminal')) {
      return true;
    }

    const table = running.length > 0 ? await processTable() : [];

    // Without a process table a terminal might be doing anything.
    return table === null || running.some((proc) => runsSomething(table, proc.child.pid));
  }

  function stopAll() {
    for (const proc of all.values()) {
      if (proc.status === 'running') {
        stop(proc.id, 'SIGKILL');
      }
    }
  }

  return { start, follow, input, stop, busy, list, stopAll, summary: (id) => summary(get(id)) };
}
