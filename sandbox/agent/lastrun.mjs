import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/*
 * The app's dev server is started again when its sandbox wakes. What to start is kept on the
 * project's volume, in a folder no listing, sync or publish reads (.cache is skipped by all).
 *
 * The note is signed with this sandbox's own key, so a note that came with an imported or copied
 * project, which nobody started here, is not run.
 */
const FILE = '.cache/devr/run.json';

const sign = (token, command, cwd) => createHmac('sha256', token).update(`run\0${cwd}\0${command}`).digest('hex');

export function createLastRun({ root, token }) {
  const file = path.join(root, FILE);

  // One change at a time, in order: the last server started is the one remembered.
  let queue = Promise.resolve();

  const next = (fn) => {
    queue = queue.then(fn).catch((error) => console.error('[sandbox-agent] run note:', error?.code ?? 'failed'));
    return queue;
  };

  return {
    save: ({ command, cwd }) =>
      next(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(`${file}.tmp`, JSON.stringify({ command, cwd, sig: sign(token, command, cwd) }));
        await fs.rename(`${file}.tmp`, file);
      }),

    /** The command this sandbox last ran as the app's server, or null. */
    async read() {
      try {
        const { command, cwd, sig } = JSON.parse(await fs.readFile(file, 'utf8'));
        const given = Buffer.from(String(sig));
        const expected = Buffer.from(sign(token, command, cwd));

        return given.length === expected.length && timingSafeEqual(given, expected) ? { command, cwd } : null;
      } catch {
        return null;
      }
    },

    settled: () => queue,
  };
}
