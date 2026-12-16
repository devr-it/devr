/*
 * Works out how to install and start an imported project, and writes those
 * steps as Devr actions.
 *
 * The project is the shallowest folder holding a package.json; its package
 * manager comes from the `packageManager` field, else from the lockfile next
 * to that package.json, else npm. A project without a package.json but with
 * an index.html is served as a static site.
 */
import type { UIMessage as ChatMessage } from 'ai';
import { generateId as newId } from './fileUtils';
import { createScopedLogger as scopedLogger } from './logger';
import { createMessage as buildMessage } from '~/lib/persistence/messageMigration';

const logger = scopedLogger('ProjectCommands');

/**
 * How to bring an imported project up: a label for its kind, the install and
 * start shell lines (each optional), and text shown before the actions.
 */
export type ProjectCommands = {
  type: string;
  followupMessage: string;
} & Partial<Record<'setupCommand' | 'startCommand', string>>;

interface ProjectFile {
  content: string;
  path: string;
}

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/* Flags keep installs quiet and stop them failing on a stale lockfile or waiting for input. */
const INSTALL_FLAGS: Record<PackageManager, string> = {
  npm: '--no-audit --no-fund',
  pnpm: '--no-frozen-lockfile',
  yarn: '--non-interactive',
  bun: '',
};

function installCommand(manager: PackageManager): string {
  return `${manager} install ${INSTALL_FLAGS[manager]}`.trimEnd();
}

/** Checked in this order when package.json does not name its manager. */
const LOCKFILE_MANAGER: Array<[lockfile: string, manager: PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
];

/** Scripts that run the app, most preferred first. */
const START_SCRIPTS = ['dev', 'start', 'preview'];

const NO_COMMANDS: ProjectCommands = { type: '', followupMessage: '' };

function folderOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash === -1 ? '' : filePath.slice(0, slash);
}

function nameOf(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1);
}

function depthOf(filePath: string): number {
  return filePath.split('/').length;
}

/** The file called `name` closest to the root; the first one listed wins a tie. */
function shallowest(files: ProjectFile[], name: string): ProjectFile | undefined {
  let best: ProjectFile | undefined;

  for (const file of files) {
    if (nameOf(file.path) === name && (!best || depthOf(file.path) < depthOf(best.path))) {
      best = file;
    }
  }

  return best;
}

/** `cd "<folder>" && ` for a project below the root, nothing at the root. */
function enterFolder(folder: string): string {
  return folder ? `cd ${JSON.stringify(folder)} && ` : '';
}

function isPackageManager(value: unknown): value is PackageManager {
  return typeof value === 'string' && Object.hasOwn(INSTALL_FLAGS, value);
}

function choosePackageManager(manifest: Record<string, unknown>, files: ProjectFile[], folder: string) {
  const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : undefined;

  if (isPackageManager(declared)) {
    return declared;
  }

  const namesInFolder = new Set(
    files.filter((file) => folderOf(file.path) === folder).map((file) => nameOf(file.path)),
  );

  const fromLockfile = LOCKFILE_MANAGER.find(([lockfile]) => namesInFolder.has(lockfile));

  return fromLockfile ? fromLockfile[1] : 'npm';
}

export async function detectProjectCommands(files: ProjectFile[]): Promise<ProjectCommands> {
  const packageFile = shallowest(files, 'package.json');

  if (!packageFile) {
    const page = shallowest(files, 'index.html');

    return page
      ? { type: 'Static', startCommand: `${enterFolder(folderOf(page.path))}npx --yes serve`, followupMessage: '' }
      : { ...NO_COMMANDS };
  }

  let manifest: Record<string, unknown>;

  try {
    const parsed: unknown = JSON.parse(packageFile.content);
    manifest = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch (error) {
    logger.error('Could not read package.json', error);
    return { ...NO_COMMANDS };
  }

  const folder = folderOf(packageFile.path);
  const prefix = enterFolder(folder);
  const manager = choosePackageManager(manifest, files, folder);

  const scripts = (manifest.scripts && typeof manifest.scripts === 'object' ? manifest.scripts : {}) as Record<
    string,
    unknown
  >;

  const script = START_SCRIPTS.find((name) => typeof scripts[name] === 'string');

  const plan: ProjectCommands = { ...NO_COMMANDS, type: 'Node.js' };
  plan.setupCommand = prefix + installCommand(manager);
  plan.startCommand = script ? `${prefix}${manager} run ${script}` : undefined;

  return plan;
}

/** The install and start actions, each on its own line, or '' when there is nothing to run. */
export function createCommandActionsString(plan: ProjectCommands): string {
  const steps: Array<[kind: 'shell' | 'start', command: string | undefined]> = [
    ['shell', plan.setupCommand],
    ['start', plan.startCommand],
  ];
  const actions = steps
    .filter(([, command]) => Boolean(command))
    .map(([kind, command]) => `<devrAction type="${kind}">${command}</devrAction>`);

  return actions.length ? `\n${actions.join('\n')}\n` : '';
}

/** An assistant message that installs and starts the project, or null when there is nothing to run. */
export function createCommandsMessage(plan: ProjectCommands): ChatMessage | null {
  const actions = createCommandActionsString(plan);

  if (!actions) {
    return null;
  }

  const intro = plan.followupMessage ? `${plan.followupMessage}\n\n` : '';
  const text = `${intro}<devrArtifact id="project-setup" title="Project Setup">${actions}</devrArtifact>`;

  return buildMessage({ role: 'assistant', id: newId(), text }) as ChatMessage;
}

/*
 * File contents are embedded inside Devr actions, so any Devr tag in them
 * would end the action early or start a new one. Every such tag, paired or
 * not, has its angle brackets written as entities; the message parser turns
 * them back when it writes the file.
 */
function escapeTag(tagName: string, input: string): string {
  const tag = new RegExp(`<(/?)${tagName}\\b([^>]*)>`, 'g');

  return input.replace(tag, (_match, slash: string, rest: string) => {
    return `&lt;${slash}${tagName}${rest.replaceAll('<', '&lt;')}&gt;`;
  });
}

export function escapeDevrArtifactTags(input: string): string {
  return escapeTag('devrArtifact', input);
}

export function escapeDevrAActionTags(input: string): string {
  return escapeTag('devrAction', input);
}

export function escapeDevrTags(input: string): string {
  return escapeDevrArtifactTags(escapeDevrAActionTags(input));
}
