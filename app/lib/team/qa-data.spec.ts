import { describe, expect, it } from 'vitest';
import {
  PGLITE_DIR,
  PGLITE_SNAPSHOT_DIR,
  protectQaData,
  type QaBackendData,
  type QaDataFs,
  type QaDevServer,
} from './qa-data';

/*
 * A fake project-runtime file system (paths → bytes) and a fake dev server that
 * holds the PGlite folder open while it runs, so the tests catch any copy or
 * swap made while the database is in use.
 */

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

function fakeFs(initial: Record<string, string>) {
  const files = new Map<string, Uint8Array>(Object.entries(initial).map(([path, content]) => [path, bytes(content)]));

  const dirs = new Set<string>();
  const log: string[] = [];

  let server: { running: boolean } = { running: false };
  let failOn: ((op: string, path: string) => boolean) | undefined;

  const parents = (path: string) => {
    const parts = path.split('/');
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
  };

  for (const path of files.keys()) {
    parents(path).forEach((dir) => dirs.add(dir));
  }

  const touch = (op: string, path: string) => {
    if (failOn?.(op, path)) {
      throw new Error(`${op} ${path} failed`);
    }

    if (server.running && path.startsWith(PGLITE_DIR) && op !== 'exists') {
      throw new Error(`${op} ${path} while the database is open`);
    }

    log.push(`${op} ${path}`);
  };

  const under = (path: string) => [...files.keys()].filter((file) => file.startsWith(`${path}/`));

  const fs: QaDataFs = {
    async exists(path) {
      touch('exists', path);
      return dirs.has(path) || files.has(path);
    },
    async readdir(path) {
      touch('readdir', path);

      const names = new Map<string, boolean>();

      for (const entry of [...files.keys(), ...dirs]) {
        if (entry.startsWith(`${path}/`)) {
          const rest = entry.slice(path.length + 1);
          const [name] = rest.split('/');
          names.set(name, (names.get(name) ?? false) || rest.includes('/') || dirs.has(`${path}/${name}`));
        }
      }

      return [...names].map(([name, directory]) => ({ name, directory }));
    },
    async readFile(path) {
      touch('readFile', path);
      return files.get(path)!;
    },
    async writeFile(path, data) {
      touch('writeFile', path);
      files.set(path, data);
      parents(path).forEach((dir) => dirs.add(dir));
    },
    async mkdir(path) {
      touch('mkdir', path);
      [...parents(path), path].forEach((dir) => dirs.add(dir));
    },
    async rm(path) {
      touch('rm', path);
      under(path).forEach((file) => files.delete(file));
      [...dirs].filter((dir) => dir === path || dir.startsWith(`${path}/`)).forEach((dir) => dirs.delete(dir));
    },
    async rename(from, to) {
      touch('rename', from);

      for (const file of under(from)) {
        files.set(to + file.slice(from.length), files.get(file)!);
        files.delete(file);
      }

      for (const dir of [...dirs].filter((entry) => entry === from || entry.startsWith(`${from}/`))) {
        dirs.delete(dir);
        dirs.add(to + dir.slice(from.length));
      }
    },
  };

  return {
    fs,
    log,
    files,
    tree: (prefix: string) =>
      Object.fromEntries(under(prefix).map((file) => [file.slice(prefix.length + 1), text(files.get(file)!)])),
    attach(next: { running: boolean }) {
      server = next;
    },
    failWhen(check: (op: string, path: string) => boolean) {
      failOn = check;
    },
  };
}

function fakeServer(options: { stopFails?: boolean; neverLive?: boolean } = {}) {
  const state = { running: true, processId: 'p-1', command: 'npm run dev', starts: 0, stops: 0 };
  const busy: boolean[] = [];

  const devServer: QaDevServer = {
    current: () => (state.running ? { processId: state.processId, command: state.command } : null),
    async stop() {
      state.stops++;

      if (options.stopFails) {
        return false;
      }

      state.running = false;

      return true;
    },
    async start(command) {
      state.starts++;
      state.running = true;
      state.command = command;
      state.processId = `p-${state.starts + 1}`;
    },
    async waitLive() {
      return !options.neverLive;
    },
  };

  return { devServer, state, busy, setBusy: (value: boolean) => busy.push(value) };
}

const DB = {
  [`${PGLITE_DIR}/PG_VERSION`]: '17',
  [`${PGLITE_DIR}/base/1/users`]: 'person@example.com (admin)',
  [`${PGLITE_DIR}/base/1/notes`]: 'Groceries',
  'package.json': '{}',
};

describe('protecting the preview data around a QA run', () => {
  it('copies PGlite with the server stopped and puts it back exactly, so no test account or record stays', async () => {
    const disk = fakeFs(DB);
    const server = fakeServer();
    disk.attach(server.state);

    const guard = await protectQaData({
      pglite: true,
      fs: disk.fs,
      devServer: server.devServer,
      setBusy: server.setBusy,
    });

    expect(guard.protected).toBe(true);
    expect(server.state.running).toBe(true);
    expect(disk.tree(PGLITE_SNAPSHOT_DIR)).toEqual({
      PG_VERSION: '17',
      'base/1/users': 'person@example.com (admin)',
      'base/1/notes': 'Groceries',
    });

    // The checks run: QA signs up (first account → admin), names the team, leaves notes.
    server.state.running = false;
    await disk.fs.writeFile(`${PGLITE_DIR}/base/1/users`, bytes('person@example.com (admin), qa+1@example.com'));
    await disk.fs.writeFile(`${PGLITE_DIR}/base/1/teams`, bytes('Devr test 13713'));
    server.state.running = true;

    expect(await guard.restore()).toEqual({ ok: true, problems: [] });

    expect(disk.tree(PGLITE_DIR)).toEqual({
      PG_VERSION: '17',
      'base/1/users': 'person@example.com (admin)',
      'base/1/notes': 'Groceries',
    });
    expect(await disk.fs.exists(PGLITE_SNAPSHOT_DIR)).toBe(false);
    expect(server.state).toMatchObject({ running: true, stops: 2, starts: 2 });
    expect(server.busy).toEqual([true, false, true, false]);
  });

  it('removes the database the checks created when there was none before, so the first-admin slot stays free', async () => {
    const disk = fakeFs({ 'package.json': '{}' });
    const server = fakeServer();
    disk.attach(server.state);

    const guard = await protectQaData({ pglite: true, fs: disk.fs, devServer: server.devServer });
    expect(guard.protected).toBe(true);

    server.state.running = false;
    await disk.fs.writeFile(`${PGLITE_DIR}/base/1/users`, bytes('qa+1@example.com (admin)'));
    server.state.running = true;

    expect((await guard.restore()).ok).toBe(true);
    expect(await disk.fs.exists(PGLITE_DIR)).toBe(false);
  });

  it("doesn't protect (so write checks are skipped) when the server won't stop, and touches nothing", async () => {
    const disk = fakeFs(DB);
    const server = fakeServer({ stopFails: true });
    disk.attach(server.state);

    const guard = await protectQaData({ pglite: true, fs: disk.fs, devServer: server.devServer });

    expect(guard).toMatchObject({ protected: false, reason: expect.stringContaining("didn't stop") });
    expect(disk.log.filter((line) => !line.startsWith('exists'))).toEqual([]);
    expect((await guard.restore()).ok).toBe(true);
  });

  it('cleans up a half-made copy and restarts the app when copying fails', async () => {
    const disk = fakeFs(DB);
    const server = fakeServer();
    disk.attach(server.state);
    disk.failWhen((op, path) => op === 'writeFile' && path.endsWith('notes'));

    const guard = await protectQaData({
      pglite: true,
      fs: disk.fs,
      devServer: server.devServer,
      setBusy: server.setBusy,
    });

    expect(guard.protected).toBe(false);
    expect(server.state.running).toBe(true);
    expect(server.busy).toEqual([true, false]);
    expect([...disk.files.keys()].some((path) => path.includes('.pglite-devr-qa'))).toBe(false);
    expect(disk.tree(PGLITE_DIR)).toEqual({
      PG_VERSION: '17',
      'base/1/users': 'person@example.com (admin)',
      'base/1/notes': 'Groceries',
    });
  });

  it('stops a copy that runs past its time box', async () => {
    const disk = fakeFs(DB);
    const server = fakeServer();
    disk.attach(server.state);

    let clock = 0;

    const guard = await protectQaData({
      pglite: true,
      fs: disk.fs,
      devServer: server.devServer,
      snapshotTimeoutMs: 1,
      now: () => (clock += 1),
    });

    expect(guard).toMatchObject({ protected: false, reason: expect.stringContaining('took too long') });
    expect(await disk.fs.exists(PGLITE_SNAPSHOT_DIR)).toBe(false);
    expect(server.state.running).toBe(true);
  });

  it('puts back a copy a previous run left behind before taking a new one', async () => {
    const disk = fakeFs({
      ...DB,
      [`${PGLITE_DIR}/base/1/users`]: 'person@example.com (admin), qa+old@example.com',
      [`${PGLITE_SNAPSHOT_DIR}/PG_VERSION`]: '17',
      [`${PGLITE_SNAPSHOT_DIR}/base/1/users`]: 'person@example.com (admin)',
    });

    const server = fakeServer();
    disk.attach(server.state);

    const guard = await protectQaData({ pglite: true, fs: disk.fs, devServer: server.devServer });

    expect(guard.protected).toBe(true);
    expect(disk.tree(PGLITE_DIR)).toEqual({ PG_VERSION: '17', 'base/1/users': 'person@example.com (admin)' });
    await guard.restore();
    expect(disk.tree(PGLITE_DIR)).toEqual({ PG_VERSION: '17', 'base/1/users': 'person@example.com (admin)' });
  });

  it('says what it could not put back, and still restarts the app', async () => {
    const disk = fakeFs(DB);
    const server = fakeServer();
    disk.attach(server.state);

    const guard = await protectQaData({ pglite: true, fs: disk.fs, devServer: server.devServer });
    disk.failWhen((op, path) => op === 'rename' && path === PGLITE_SNAPSHOT_DIR);

    const result = await guard.restore();

    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain('rename');
    expect(server.state.running).toBe(true);

    // The copy is still there, so the next run puts it back first.
    expect(await disk.fs.exists(PGLITE_SNAPSHOT_DIR)).toBe(true);
  });

  it('keeps and puts back the built-in backend data, and treats a failed copy as unprotected', async () => {
    const calls: string[] = [];

    const backend: QaBackendData = {
      save: async () => {
        calls.push('save');
        return 'saved';
      },
      restore: async () => {
        calls.push('restore');
      },
    };

    const server = fakeServer();
    const guard = await protectQaData({ pglite: false, fs: fakeFs({}).fs, devServer: server.devServer, backend });

    expect(guard.protected).toBe(true);
    await guard.restore();
    await guard.restore();
    expect(calls).toEqual(['save', 'restore']);
    expect(server.state.stops).toBe(0);

    const failing = await protectQaData({
      pglite: false,
      fs: fakeFs({}).fs,
      devServer: server.devServer,
      backend: { save: () => Promise.reject(new Error('Studio answered 500')), restore: async () => undefined },
    });

    expect(failing).toMatchObject({ protected: false, reason: expect.stringContaining('Studio answered 500') });
  });
});
