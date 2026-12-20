import {
  Directory,
  File,
  PreopenDirectory,
  OpenFile,
  ConsoleStdout,
  WASI,
  WASIProcExit,
} from '@bjorn3/browser_wasi_shim';
import { hitFromLine, LineCollector, ripgrepArguments, SANDBOX_ROOT, type RipgrepHit } from './ripgrep-output';
import type { FileMap } from '~/lib/common/file-tree';

export interface RipgrepOptions {
  files: FileMap;
  projectRoot: string;
  query: string;
  caseInsensitive?: boolean;
  path?: string;
  signal?: AbortSignal;
  limit?: number;
}

let binary: Promise<WebAssembly.Module> | undefined;

async function compile() {
  const response = await fetch('/rg.wasm');

  if (!response.ok) {
    throw new Error(`The search engine did not load (${response.status}).`);
  }

  return WebAssembly.compile(await response.arrayBuffer());
}

function program() {
  return (binary ??= compile().catch((error) => {
    binary = undefined;
    throw error;
  }));
}

/** Only descendants of the selected root may enter the WASI filesystem. */
function mount({ files, projectRoot, signal }: RipgrepOptions) {
  const prefix = projectRoot.replace(/\/+$/, '') + '/';
  const root = new Directory([]);
  const encoder = new TextEncoder();
  const budget = 64 * 1024 * 1024;

  let remaining = budget;

  for (const key of Object.keys(files)) {
    const entry = files[key];

    if (entry?.type !== 'file' || entry.isBinary || !key.startsWith(prefix)) {
      continue;
    }

    const path = key.slice(prefix.length).split('/');

    if (path.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) {
      continue;
    }

    signal?.throwIfAborted();

    if (entry.content.length > remaining) {
      throw new Error(`Ripgrep indexing stopped at the ${budget}-byte project limit.`);
    }

    const bytes = encoder.encode(entry.content);
    remaining -= bytes.byteLength;

    if (remaining < 0) {
      throw new Error(`Ripgrep indexing stopped at the ${budget}-byte project limit.`);
    }

    let parent = root;

    const filename = path.pop()!;

    for (const segment of path) {
      const existing = parent.contents.get(segment);
      const child = existing instanceof Directory ? existing : new Directory([]);

      if (existing !== child) {
        parent.contents.set(segment, child);
      }

      parent = child;
    }
    parent.contents.set(filename, new File(bytes, { readonly: true }));
  }

  // Enable ignore rules for projects that have never been committed.
  root.contents.set('.git', new Directory([]));

  return new PreopenDirectory(SANDBOX_ROOT, root.contents);
}

function collect(limit: number, signal?: AbortSignal) {
  const decoder = new TextDecoder();
  const lines = new LineCollector();
  const matches: RipgrepHit[] = [];
  const overflow = new Error('Search output limit reached');

  let remaining = 1_000_000;

  function account(bytes: Uint8Array) {
    signal?.throwIfAborted();
    remaining -= bytes.byteLength;

    if (remaining < 0) {
      throw overflow;
    }
  }

  function consume(records: Iterable<string>) {
    for (const record of records) {
      const hit = hitFromLine(record);

      if (!hit) {
        continue;
      }

      if (matches.length >= limit) {
        throw overflow;
      }

      matches.push(hit);
    }
  }

  return {
    overflow,
    matches,
    stderr: new ConsoleStdout(account),
    stdout: new ConsoleStdout((bytes) => {
      account(bytes);
      consume(lines.push(decoder.decode(bytes, { stream: true })));
    }),
    finish() {
      consume(lines.push(decoder.decode()));
      consume(lines.end());
    },
  };
}

export async function searchWithRipgrep(options: RipgrepOptions) {
  const { signal, query, path = '.', caseInsensitive = false, limit = 50 } = options;
  signal?.throwIfAborted();

  const output = collect(limit, signal);
  const descriptors = [new OpenFile(new File([])), output.stdout, output.stderr, mount(options)];
  const host = new WASI(ripgrepArguments({ query, path, caseInsensitive }), [], descriptors);
  const module = await program();
  signal?.throwIfAborted();

  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: host.wasiImport });
  signal?.throwIfAborted();

  let truncated = false;

  try {
    try {
      host.start(instance as unknown as Parameters<typeof host.start>[0]);
    } catch (reason) {
      if (!(reason instanceof WASIProcExit)) {
        throw reason;
      }

      if (reason.code > 1) {
        throw new Error(`Ripgrep failed with exit code ${reason.code}.`);
      }
    }
    output.finish();
  } catch (reason) {
    if (reason !== output.overflow) {
      throw reason;
    }

    truncated = true;
  }

  const { matches } = output;

  return { matches, truncated, resultCount: matches.length, exitCode: matches.length ? 0 : 1 };
}
