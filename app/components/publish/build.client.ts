import { projectRuntime } from '~/lib/project-runtime';

/*
 * Builds the current project inside the project's sandbox and collects the output
 * for publishing. Vite apps are built with relative asset URLs (--base=./) so
 * one build works under any address: the app host adds a <base> tag for the
 * app's Dev or Prod path when it serves the page.
 */

export interface BuiltFile {
  path: string;
  data: string; // base64
}

export interface BuildResult {
  files: BuiltFile[];
  totalBytes: number;
  outputDir: string;
}

export class BuildFailedError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

const OUTPUT_DIRS = ['dist', 'build', 'out', '.output/public', 'public'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', '.vite', '.devr']);

type Container = Awaited<typeof projectRuntime>;

/** Runs one command to completion, keeping everything it printed. */
async function run(container: Container, command: string, args: string[]) {
  const child = await container.spawn(command, args, { env: { CI: 'true', FORCE_COLOR: '0' } });
  const printed: string[] = [];

  // Draining the stream can fail if the process dies mid-write; the exit code still tells the story.
  const drained = child.output.pipeTo(new WritableStream({ write: (text) => void printed.push(text) }));
  const [exitCode] = await Promise.all([child.exit, drained.catch(() => undefined)]);

  return { exitCode, output: printed.join('') };
}

async function exists(container: Container, path: string) {
  try {
    await container.fs.readdir(path);
    return true;
  } catch {
    return false;
  }
}

async function fileExists(container: Container, path: string) {
  try {
    await container.fs.readFile(path);
    return true;
  } catch {
    return false;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';

  const chunk = 0x8000;

  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }

  return btoa(binary);
}

/** Every file under `root` (skipping SKIP_DIRS), base64-encoded, with paths relative to it. */
async function collect(container: Container, root: string): Promise<BuildResult> {
  const files: BuiltFile[] = [];
  const pending: Array<{ dir: string; prefix: string }> = [{ dir: root, prefix: '' }];

  let byteCount = 0;

  while (pending.length > 0) {
    const { dir, prefix } = pending.shift()!;
    const listing = await container.fs.readdir(dir, { withFileTypes: true });

    for (const item of listing) {
      const full = `${dir}/${item.name}`;

      if (item.isDirectory() && !SKIP_DIRS.has(item.name)) {
        pending.push({ dir: full, prefix: `${prefix}${item.name}/` });
      } else if (item.isFile()) {
        const content = await container.fs.readFile(full);
        byteCount += content.byteLength;
        files.push({ path: prefix + item.name, data: toBase64(content) });
      }
    }
  }

  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  return { files, totalBytes: byteCount, outputDir: root };
}

export async function buildForPublish(onStep: (step: string) => void): Promise<BuildResult> {
  const box: Container = await projectRuntime;

  let pkg: { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object } | null = null;

  try {
    pkg = JSON.parse(await box.fs.readFile('package.json', 'utf-8'));
  } catch {
    pkg = null;
  }

  // A plain HTML/CSS/JS project: publish the files as they are.
  if (!pkg?.scripts?.build) {
    if (!(await fileExists(box, 'index.html'))) {
      throw new BuildFailedError(
        'This project has no build script and no index.html, so there is nothing to publish.',
        '',
      );
    }

    onStep('Collecting files…');

    return collect(box, '.');
  }

  if (!(await exists(box, 'node_modules'))) {
    onStep('Installing dependencies…');

    const { exitCode, output } = await run(box, 'npm', ['install', '--no-audit', '--no-fund']);

    if (exitCode) {
      throw new BuildFailedError('Installing dependencies failed.', output);
    }
  }

  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) } as Record<string, string>;
  const isVite = 'vite' in deps || /\bvite\b/.test(pkg.scripts.build);

  // Clear stale output so an old build can never be published by mistake.
  for (const dir of OUTPUT_DIRS.slice(0, 4)) {
    await box.fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  onStep('Building…');

  const build = await run(box, 'npm', isVite ? ['run', 'build', '--', '--base=./'] : ['run', 'build']);

  if (build.exitCode) {
    throw new BuildFailedError('The build failed.', build.output);
  }

  for (const dir of OUTPUT_DIRS) {
    if (await fileExists(box, `${dir}/index.html`)) {
      onStep('Collecting files…');
      return collect(box, dir);
    }
  }

  throw new BuildFailedError(
    'The build finished but produced no index.html (looked in dist, build, out, .output/public).',
    build.output,
  );
}
