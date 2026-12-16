/*
 * Devr's tester signs up, adds and edits things in the app. None of that
 * may stay behind: not a test account (which would take the first-admin
 * slot), not "Devr test 12345" records. Before a run the preview's data
 * is copied; afterwards it is put back exactly.
 *
 *   Full-stack starter (PGlite in node_modules/.pglite): stop the dev server,
 *   copy the folder next to it, start the server again; after the run stop
 *   it, replace QA's folder with the copy, start it, wait for the preview.
 *
 *   Built-in backend (studio.backend.json): Studio keeps a copy of the app's
 *   Dev users and records and puts them back after the run.
 *
 * Everything is time-boxed and the put-back always runs. When a copy can't
 * be made, checks that add or change things are skipped instead of risking
 * the person's data.
 */

export const PGLITE_DIR = 'node_modules/.pglite';
export const PGLITE_SNAPSHOT_DIR = 'node_modules/.pglite-devr-qa';

const PARTIAL_SUFFIX = '-partial';

export const SNAPSHOT_TIMEOUT_MS = 90_000;
export const RESTORE_TIMEOUT_MS = 120_000;

const STOP_WAIT_MS = 10_000;
const LIVE_WAIT_MS = 60_000;

export interface QaDataFs {
  exists(path: string): Promise<boolean>;
  readdir(path: string): Promise<{ name: string; directory: boolean }[]>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  rm(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

export interface QaDevServer {
  /** The dev server the preview runs on, when Studio started it. */
  current(): { processId: string; command: string } | null;

  /** Stops it and resolves once it and its ports are gone; false when it didn't stop in time. */
  stop(processId: string, timeoutMs: number): Promise<boolean>;
  start(command: string): Promise<void>;

  /** Resolves true once the preview serves again. */
  waitLive(timeoutMs: number): Promise<boolean>;
}

export interface QaBackendData {
  /** 'saved' when a copy was kept, 'none' when the app has no Dev data yet. */
  save(): Promise<'saved' | 'none'>;
  restore(): Promise<void>;
}

export interface QaDataDeps {
  /** The project uses PGlite for its preview data (the full-stack starter). */
  pglite: boolean;
  fs: QaDataFs;
  devServer: QaDevServer;

  /** Set when the project uses the built-in backend. */
  backend?: QaBackendData;

  /** While true the preview's boot watchdog leaves the dev server alone. */
  setBusy?(busy: boolean): void;
  now?(): number;
  snapshotTimeoutMs?: number;
  restoreTimeoutMs?: number;
}

export interface QaDataGuard {
  /** False: checks that add or change things must not run. */
  protected: boolean;
  reason?: string;

  /** Puts everything back. Never throws; says what it couldn't do. */
  restore(): Promise<{ ok: boolean; problems: string[] }>;
}

class Deadline {
  constructor(
    private readonly _at: number,
    private readonly _now: () => number,
    private readonly _what: string,
  ) {}

  check() {
    if (this._now() > this._at) {
      throw new Error(`${this._what} took too long`);
    }
  }

  left() {
    return Math.max(0, this._at - this._now());
  }
}

/** A copy of a folder; checks the deadline between files so a slow copy stops instead of running on. */
export async function copyDir(fs: QaDataFs, from: string, to: string, deadline?: Deadline): Promise<number> {
  let files = 0;

  await fs.mkdir(to);

  for (const entry of await fs.readdir(from)) {
    deadline?.check();

    const source = `${from}/${entry.name}`;
    const target = `${to}/${entry.name}`;

    if (entry.directory) {
      files += await copyDir(fs, source, target, deadline);
    } else {
      await fs.writeFile(target, await fs.readFile(source));
      files++;
    }
  }

  return files;
}

/** A hung step can't hold the run: the deadline inside stops the work, this stops the waiting. */
function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function protectQaData(deps: QaDataDeps): Promise<QaDataGuard> {
  const now = deps.now ?? Date.now;
  const restorers: (() => Promise<void>)[] = [];
  const problems: string[] = [];

  let reason: string | undefined;

  if (deps.backend) {
    try {
      if ((await deps.backend.save()) === 'saved') {
        const backend = deps.backend;
        restorers.push(() => backend.restore());
      }
    } catch (error) {
      reason = `the built-in backend's data couldn't be copied (${message(error)})`;
    }
  }

  if (deps.pglite && !reason) {
    const abandoned = { value: false };

    try {
      const restorePglite = await withDeadline(
        snapshotPglite(deps, now, abandoned),
        (deps.snapshotTimeoutMs ?? SNAPSHOT_TIMEOUT_MS) + LIVE_WAIT_MS + STOP_WAIT_MS,
        'Copying the data',
      );
      restorers.push(restorePglite);
    } catch (error) {
      abandoned.value = true;
      reason = `the app's database couldn't be copied (${message(error)})`;
    }
  }

  let restored: Promise<{ ok: boolean; problems: string[] }> | undefined;

  return {
    protected: !reason,
    reason,
    restore() {
      restored ??= (async () => {
        for (const restore of restorers.reverse()) {
          try {
            await withDeadline(
              restore(),
              (deps.restoreTimeoutMs ?? RESTORE_TIMEOUT_MS) + LIVE_WAIT_MS,
              'Putting the data back',
            );
          } catch (error) {
            problems.push(message(error));
          }
        }

        return { ok: problems.length === 0, problems };
      })();

      return restored;
    },
  };
}

/** Copies the PGlite folder with the dev server stopped; returns what puts it back. */
async function snapshotPglite(
  deps: QaDataDeps,
  now: () => number,
  abandoned: { value: boolean },
): Promise<() => Promise<void>> {
  const { fs, devServer } = deps;
  const server = devServer.current();

  if (!server) {
    throw new Error("Devr didn't start the app's server, so it can't pause it");
  }

  const deadline = new Deadline(now() + (deps.snapshotTimeoutMs ?? SNAPSHOT_TIMEOUT_MS), now, 'Copying the data');
  const partial = `${PGLITE_SNAPSHOT_DIR}${PARTIAL_SUFFIX}`;

  let existed = false;
  let copied = false;
  let failure: unknown;

  deps.setBusy?.(true);

  try {
    if (!(await devServer.stop(server.processId, Math.min(STOP_WAIT_MS, deadline.left())))) {
      throw new Error("the app's server didn't stop");
    }

    deadline.check();

    // A copy left by a run that couldn't put it back is the person's data: put it back first.
    if (await fs.exists(PGLITE_SNAPSHOT_DIR)) {
      if (await fs.exists(PGLITE_DIR)) {
        await fs.rm(PGLITE_DIR);
      }

      await fs.rename(PGLITE_SNAPSHOT_DIR, PGLITE_DIR);
    }

    if (await fs.exists(partial)) {
      await fs.rm(partial);
    }

    existed = await fs.exists(PGLITE_DIR);

    if (existed) {
      // Copy under a temporary name, so a half-made copy is never mistaken for the real one.
      await copyDir(fs, PGLITE_DIR, partial, deadline);
      await fs.rename(partial, PGLITE_SNAPSHOT_DIR);
    }

    copied = true;
  } catch (error) {
    failure = error;
    await fs.rm(partial).catch(() => undefined);
  }

  // The server runs again whatever happened; the checks need the preview.
  try {
    await devServer.start(server.command);
    await devServer.waitLive(LIVE_WAIT_MS);
  } catch (error) {
    failure ??= error;
  } finally {
    deps.setBusy?.(false);
  }

  // Given up on while it was still working: nobody will put this copy back, so it must not stay.
  if (abandoned.value && !failure) {
    failure = new Error('Copying the data took too long');
  }

  if (failure) {
    // No checks will write, so nothing will be put back: a copy kept now would only go stale.
    if (copied && existed) {
      await fs.rm(PGLITE_SNAPSHOT_DIR).catch(() => undefined);
    }

    throw failure;
  }

  return async () => {
    deps.setBusy?.(true);

    const restoreDeadline = new Deadline(
      now() + (deps.restoreTimeoutMs ?? RESTORE_TIMEOUT_MS),
      now,
      'Putting the data back',
    );

    // The server may have been restarted since (by the AI or the watchdog): stop whichever runs now.
    const running = devServer.current() ?? server;

    let problem: unknown;

    try {
      if (!(await devServer.stop(running.processId, Math.min(STOP_WAIT_MS, restoreDeadline.left())))) {
        throw new Error("the app's server didn't stop, so the test data is still there");
      }

      restoreDeadline.check();

      if (existed) {
        if (!(await fs.exists(PGLITE_SNAPSHOT_DIR))) {
          throw new Error('the copy of the data is missing');
        }

        if (await fs.exists(PGLITE_DIR)) {
          await fs.rm(PGLITE_DIR);
        }

        await fs.rename(PGLITE_SNAPSHOT_DIR, PGLITE_DIR);
      } else if (await fs.exists(PGLITE_DIR)) {
        // There was no database before the checks: the one they made goes.
        await fs.rm(PGLITE_DIR);
      }
    } catch (error) {
      problem = error;
    }

    try {
      await devServer.start(running.command);

      if (!(await devServer.waitLive(Math.max(LIVE_WAIT_MS, restoreDeadline.left())))) {
        throw new Error("the app's preview didn't come back");
      }
    } catch (error) {
      problem ??= error;
    } finally {
      deps.setBusy?.(false);
    }

    if (problem) {
      throw problem;
    }
  };
}
