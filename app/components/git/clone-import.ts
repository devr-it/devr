/*
 * Turning a fresh Git clone into the messages of a new chat. Shared by the
 * "Clone a repo" button and the /git?url= route so both import a repository
 * the same way: the same files are left out, the same size caps apply, and
 * the same setup steps follow.
 */
import type { UIMessage } from 'ai';
import ignore from 'ignore';
import { createMessage } from '~/lib/common/messages/conversation';
import type { ClonedFiles } from '~/lib/hooks/git-fs';
import type { IChatMetadata } from '~/lib/persistence/storage/db';
import { generateId } from '~/utils/fileUtils';
import { createCommandsMessage, detectProjectCommands, escapeDevrTags } from '~/utils/projectCommands';
import { filePathAttribute, looksBinary } from '~/utils/zip-entries';

/** Paths never copied into the chat: dependencies, build output, editor and log clutter. */
export const CLONE_IGNORED_PATHS = [
  '.git/**',
  '.github/**',
  'node_modules/**',
  'dist/**',
  'build/**',
  '.next/**',
  'coverage/**',
  '.cache/**',
  '.vscode/**',
  '.idea/**',
  '**/.DS_Store',
  '**/*.log',

  // Package-manager crash logs, including rotated copies such as npm-debug.log.1.
  ...['npm-debug', 'yarn-debug', 'yarn-error'].map((stem) => `**/${stem}.log*`),

  // The pnpm lockfile is dropped; package-lock.json is kept because it makes installs much faster.
  '**/*lock.yaml',
];

export interface CloneLimits {
  /** Largest single file, in bytes of UTF-8 text. */
  perFile: number;

  /** All imported files together, in bytes of UTF-8 text. */
  total: number;
}

export const DEFAULT_CLONE_LIMITS: CloneLimits = { perFile: 100 * 1024, total: 500 * 1024 };

export interface ClonedTextFile {
  path: string;
  content: string;
}

export interface CloneSelection {
  files: ClonedTextFile[];

  /** One line per file left out, saying why (ignored paths are left out silently). */
  skipped: string[];
}

const ignoredPaths = ignore().add(CLONE_IGNORED_PATHS);
const utf8 = { decoder: new TextDecoder('utf-8'), encoder: new TextEncoder() };

function kib(bytes: number): string {
  return `${Math.round(bytes / 1024)}KB`;
}

/**
 * The text files of a clone, in path order, that fit the limits. Binary files,
 * empty files and files past either cap are listed in `skipped`.
 */
export function selectClonedFiles(data: ClonedFiles, limits: CloneLimits = DEFAULT_CLONE_LIMITS): CloneSelection {
  const files: ClonedTextFile[] = [];
  const skipped: string[] = [];

  let used = 0;

  const paths = Object.keys(data)
    .filter((path) => !ignoredPaths.ignores(path))
    .sort();

  for (const path of paths) {
    const raw = data[path].data;

    if (raw instanceof Uint8Array && looksBinary(raw)) {
      skipped.push(`${path} (binary)`);
      continue;
    }

    const content = typeof raw === 'string' ? raw : utf8.decoder.decode(raw);

    if (content.length === 0) {
      continue;
    }

    const size = utf8.encoder.encode(content).length;

    if (size > limits.perFile) {
      skipped.push(`${path} (too large: ${kib(size)})`);
      continue;
    }

    if (used + size > limits.total) {
      skipped.push(`${path} (would exceed total size limit)`);
      continue;
    }

    used += size;
    files.push({ path, content });
  }

  return { files, skipped };
}

/** "Git Project:my-app" for `https://github.com/me/my-app.git#main`. */
export function cloneChatTitle(repoUrl: string): string {
  const withoutRef = repoUrl.split(/[#?]/)[0].replace(/\/+$/, '');
  const name = (withoutRef.split('/').at(-1) ?? '').replace(/\.git$/i, '');

  return `Git Project:${name || withoutRef}`;
}

/** The assistant text that writes every cloned file into the project. */
export function clonedFilesText(input: { repoUrl: string; workdir: string } & CloneSelection): string {
  const { repoUrl, workdir, files, skipped } = input;

  const skippedNote = skipped.length
    ? `\n\nSkipped files (${skipped.length}):\n${skipped.map((line) => `- ${line}`).join('\n')}`
    : '';

  const actions = files
    .map(
      (file) =>
        `<devrAction type="file" ${filePathAttribute(file.path)}>\n${escapeDevrTags(file.content)}\n</devrAction>`,
    )
    .join('\n');

  return [
    `Cloning the repo ${repoUrl} into ${workdir}${skippedNote}`,
    '',
    `<devrArtifact id="imported-files" title="Git Cloned Files" type="bundled">`,
    actions,
    `</devrArtifact>`,
  ].join('\n');
}

export interface CloneImport {
  title: string;
  messages: UIMessage[];
  metadata: IChatMetadata;
}

/** Everything `importChat` needs for a clone: the title, the file message and the setup steps. */
export async function buildCloneImport(input: {
  repoUrl: string;
  workdir: string;
  data: ClonedFiles;
  limits?: CloneLimits;
}): Promise<CloneImport> {
  const selection = selectClonedFiles(input.data, input.limits);

  const text = clonedFilesText({ repoUrl: input.repoUrl, workdir: input.workdir, ...selection });
  const messages = [createMessage({ role: 'assistant', id: generateId(), text }) as UIMessage];
  const setup = createCommandsMessage(await detectProjectCommands(selection.files));

  if (setup) {
    messages.push(setup);
  }

  return {
    title: cloneChatTitle(input.repoUrl),
    messages,
    metadata: { gitUrl: input.repoUrl },
  };
}
