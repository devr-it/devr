import type { PromiseFsClient } from 'isomorphic-git';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';

/*
 * The project runtime's file system, shaped the way isomorphic-git wants it.
 * The runtime works with paths relative to its workdir and has no stat, no
 * symlinks and no permissions, so those are answered here. Every file git
 * writes is also reported to `onWrite`, which is how the clone's contents
 * reach the chat without reading them back.
 */

export interface ClonedFile {
  data: string | Uint8Array;
  encoding?: string;
}

export type ClonedFiles = Record<string, ClonedFile>;

export type RuntimeFs = Pick<ProjectRuntime['fs'], 'readFile' | 'writeFile' | 'mkdir' | 'readdir' | 'rm'>;

export interface RuntimeFsOptions {
  fs: RuntimeFs;
  workdir: string;
  onWrite?: (path: string, file: ClonedFile) => void;

  /** Called before anything changes on disk. */
  onChange?: () => void;
}

const segments = (path: string) => path.split('/').filter((part) => part && part !== '.');

/** POSIX `path.relative` for absolute paths; '.' when they are the same. */
export function relativePath(from: string, to: string): string {
  const base = segments(from);
  const target = segments(to);

  let shared = 0;

  while (shared < base.length && shared < target.length && base[shared] === target[shared]) {
    shared++;
  }

  const parts = [...base.slice(shared).map(() => '..'), ...target.slice(shared)];

  return parts.length ? parts.join('/') : '.';
}

function splitParent(path: string): { parent: string; name: string } {
  const parts = segments(path);

  return { parent: parts.slice(0, -1).join('/') || '.', name: parts.at(-1) ?? '.' };
}

export function fsError(code: 'ENOENT' | 'EINVAL' | 'EPERM', syscall: string, path: string) {
  const messages = {
    ENOENT: 'no such file or directory',
    EINVAL: 'invalid argument',
    EPERM: 'operation not permitted',
  };

  const errnos = { ENOENT: -2, EINVAL: -22, EPERM: -1 };
  const error = new Error(`${code}: ${messages[code]}, ${syscall} '${path}'`) as NodeJS.ErrnoException;

  error.code = code;
  error.errno = errnos[code];
  error.syscall = syscall;
  error.path = path;

  return error;
}

/** Stats for a path the runtime only knows as "file" or "directory"; times are now, so git rereads its index. */
function statsFor(kind: 'file' | 'directory') {
  const now = Date.now();
  const directory = kind === 'directory';

  return {
    isFile: () => !directory,
    isDirectory: () => directory,
    isSymbolicLink: () => false,
    mode: directory ? 0o040755 : 0o100644,
    size: directory ? 4096 : 1,
    uid: 1000,
    gid: 1000,
    dev: 1,
    ino: 1,
    nlink: 1,
    rdev: 0,
    blksize: 4096,
    blocks: directory ? 8 : 1,
    atimeMs: now,
    mtimeMs: now,
    ctimeMs: now,
    birthtimeMs: now,
    atime: new Date(now),
    mtime: new Date(now),
    ctime: new Date(now),
    birthtime: new Date(now),
  };
}

type Options = Record<string, unknown> | string | undefined;

const encodingOf = (options: Options) =>
  typeof options === 'string' ? options : ((options?.encoding as string | null | undefined) ?? undefined);

export function createRuntimeFs({ fs, workdir, onWrite, onChange }: RuntimeFsOptions): PromiseFsClient {
  const local = (path: string) => relativePath(workdir, path);
  const listEntries = (dir: string) => fs.readdir(dir, { withFileTypes: true });

  const stat = async (path: string) => {
    const target = local(path);

    if (target === '.') {
      return statsFor('directory');
    }

    const { parent, name } = splitParent(target);

    let entries: Awaited<ReturnType<typeof listEntries>>;

    try {
      entries = await listEntries(parent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code) {
        throw error;
      }

      throw fsError('ENOENT', 'stat', path);
    }

    const entry = entries.find((candidate) => candidate.name === name);

    if (!entry) {
      throw fsError('ENOENT', 'stat', path);
    }

    return statsFor(entry.isDirectory() ? 'directory' : 'file');
  };

  const promises = {
    readFile: (path: string, options?: Options) => {
      const encoding = encodingOf(options);

      return encoding ? fs.readFile(local(path), encoding as 'utf8') : fs.readFile(local(path));
    },

    writeFile: async (path: string, data: string | Uint8Array, options?: Options) => {
      const target = local(path);
      const encoding = encodingOf(options);

      onWrite?.(target, { data, encoding });
      onChange?.();

      if (typeof data === 'string') {
        await fs.writeFile(target, data, encoding || 'utf8');
      } else {
        await fs.writeFile(target, data);
      }
    },

    mkdir: async (path: string) => {
      onChange?.();
      await fs.mkdir(local(path), { recursive: true });
    },

    readdir: (path: string) => fs.readdir(local(path)),

    rm: (path: string, options?: { recursive?: boolean; force?: boolean }) => fs.rm(local(path), { ...options }),

    rmdir: (path: string, options?: { recursive?: boolean }) => fs.rm(local(path), { recursive: true, ...options }),

    unlink: (path: string) => fs.rm(local(path), { recursive: false }),

    stat,
    lstat: stat,

    readlink: async (path: string): Promise<never> => {
      throw fsError('EINVAL', 'readlink', path);
    },

    symlink: async (target: string, path: string): Promise<never> => {
      throw fsError('EPERM', 'symlink', `${target}' -> '${path}`);
    },

    // The runtime keeps no permission bits; git only needs the call to succeed.
    chmod: async () => undefined,
  };

  return { promises } as unknown as PromiseFsClient;
}
