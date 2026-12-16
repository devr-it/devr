import * as wasiShim from '@bjorn3/browser_wasi_shim';
import { hitFromLine, LineCollector, ripgrepArguments, SANDBOX_ROOT, type RipgrepHit } from './ripgrep-output';
import type { FileMap as ProjectFiles } from '~/lib/stores/files';

/*
 * Project search with ripgrep compiled to WebAssembly, run in the browser.
 * The project's text files are mirrored into an in-memory, read-only WASI
 * filesystem; ripgrep can see nothing else. Work is bounded three ways: the
 * mirrored project size, ripgrep's per-file size limit, and the output size.
 */

type Folder = wasiShim.Directory;

const MIRROR_BYTE_BUDGET = 64 << 20;
const OUTPUT_BYTE_BUDGET = 1_000_000;

let compiled: Promise<WebAssembly.Module> | null = null;

/** Compiles /rg.wasm once; a failed load is forgotten so the next search retries. */
function loadEngine() {
  if (!compiled) {
    compiled = fetch('/rg.wasm')
      .then(async (reply) => {
        if (!reply.ok) {
          throw new Error(`Ripgrep WASM could not be loaded (${reply.status}).`);
        }

        return WebAssembly.compile(await reply.arrayBuffer());
      })
      .catch((reason: unknown) => {
        compiled = null;
        throw reason;
      });
  }

  return compiled;
}

/** The project-relative path of a file-map key, or undefined when it does not belong in the mirror. */
function mirrorPath(fileKey: string, projectRoot: string): string | undefined {
  const inside = fileKey.slice(projectRoot.length).replace(/^\//, '');
  const unusable = !inside || inside.startsWith('../') || inside.includes('\0');

  return unusable ? undefined : inside;
}

/** The folder at `segments` under `top`, creating any that are missing. */
function folderFor(top: Folder, segments: readonly string[]): Folder {
  return segments.reduce<Folder>((parent, segment) => {
    const existing = parent.contents.get(segment);

    if (existing instanceof wasiShim.Directory) {
      return existing;
    }

    const fresh = new wasiShim.Directory([]);
    parent.contents.set(segment, fresh);

    return fresh;
  }, top);
}

/** An in-memory copy of the project's text files, mounted as the sandbox root. */
function mirrorProject(files: ProjectFiles, projectRoot: string) {
  const utf8 = new TextEncoder();
  const top = new wasiShim.Directory([]);

  let used = 0;

  for (const fileKey of Object.keys(files)) {
    const entry = files[fileKey];
    const inside = entry?.type === 'file' && !entry.isBinary ? mirrorPath(fileKey, projectRoot) : undefined;

    if (entry?.type !== 'file' || inside === undefined) {
      continue;
    }

    const data = utf8.encode(entry.content);
    used += data.byteLength;

    if (used > MIRROR_BYTE_BUDGET) {
      throw new Error(`Ripgrep indexing stopped at the ${MIRROR_BYTE_BUDGET}-byte project limit.`);
    }

    const segments = inside.split('/');
    const leaf = segments.pop() as string;
    folderFor(top, segments).contents.set(leaf, new wasiShim.File(data, { readonly: true }));
  }

  /*
   * Ripgrep honours .gitignore only inside a repository. The project may not
   * have Git set up, so an empty .git marker makes its ignore files count.
   */
  top.contents.set('.git', new wasiShim.Directory([]));

  return new wasiShim.PreopenDirectory(SANDBOX_ROOT, top.contents);
}

/** What a search needs: the query, where to look, and the project's files. */
export type RipgrepOptions = {
  query: string;
  files: ProjectFiles;
  projectRoot: string;
  path?: string;
  limit?: number;
  caseInsensitive?: boolean;
  signal?: AbortSignal;
};

const abortError = () => new DOMException('Search was cancelled.', 'AbortError');

/** Thrown from the output sink to end the WASI run early; never escapes searchWithRipgrep. */
class EndRun extends Error {}

/** Collects ripgrep's output for one search, stopping it when a budget runs out. */
class SearchOutput {
  readonly hits: RipgrepHit[] = [];
  cutShort = false;

  private _seen = 0;
  private readonly _text = new TextDecoder();
  private readonly _lines = new LineCollector();

  constructor(
    private readonly _limit: number,
    private readonly _signal: AbortSignal | undefined,
  ) {}

  /** Counts written bytes against the output budget (stdout and stderr alike). */
  readonly account = (chunk: Uint8Array) => {
    if (this._signal?.aborted) {
      throw abortError();
    }

    this._seen += chunk.byteLength;

    if (this._seen > OUTPUT_BYTE_BUDGET) {
      this._stop();
    }
  };

  readonly takeStdout = (chunk: Uint8Array) => {
    this.account(chunk);
    this._keep(this._lines.push(this._text.decode(chunk, { stream: true })));

    // One match past the limit proves there are more; stop there.
    if (this.hits.length > this._limit) {
      this._stop();
    }
  };

  /** A last line without a trailing line break is still a result. */
  flush() {
    if (!this.cutShort) {
      this._keep([...this._lines.push(this._text.decode()), ...this._lines.end()]);
    }
  }

  private _keep(lines: Iterable<string>) {
    for (const line of lines) {
      const hit = hitFromLine(line);

      if (hit) {
        this.hits.push(hit);
      }
    }
  }

  private _stop(): never {
    this.cutShort = true;
    throw new EndRun();
  }
}

type StartableInstance = { exports: { memory: WebAssembly.Memory; _start: () => unknown } };

export async function searchWithRipgrep(options: RipgrepOptions) {
  const { query, files, projectRoot, signal } = options;
  const where = options.path ?? '.';
  const cap = options.limit ?? 50;

  if (signal && signal.aborted) {
    throw abortError();
  }

  const output = new SearchOutput(cap, signal);
  const sandbox = mirrorProject(files, projectRoot);
  const stdin = new wasiShim.OpenFile(new wasiShim.File([]));
  const stdout = new wasiShim.ConsoleStdout(output.takeStdout);
  const stderr = new wasiShim.ConsoleStdout(output.account);
  const argv = ripgrepArguments({ query, path: where, caseInsensitive: options.caseInsensitive ?? false });
  const runtime = new wasiShim.WASI(argv, [], [stdin, stdout, stderr, sandbox]);

  const program = await WebAssembly.instantiate(await loadEngine(), { wasi_snapshot_preview1: runtime.wasiImport });

  try {
    runtime.start(program as unknown as StartableInstance);
  } catch (thrown) {
    // Exit code 1 means "no matches"; 2 and above are real failures.
    const exited = thrown instanceof wasiShim.WASIProcExit;

    if (exited && thrown.code >= 2) {
      throw new Error(`Ripgrep failed with exit code ${thrown.code}.`);
    }

    if (!exited && !(thrown instanceof EndRun)) {
      throw thrown;
    }
  }

  output.flush();

  const matches = output.hits.slice(0, cap);

  return {
    matches,
    truncated: output.cutShort || output.hits.length > cap,
    resultCount: matches.length,
    exitCode: matches.length ? 0 : 1,
  };
}
