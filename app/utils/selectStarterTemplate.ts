import ignore from 'ignore';
import { STARTER_TEMPLATES } from './constants';
import * as commands from './projectCommands';
import { type BriefStack, starterForStack } from '~/lib/team/brief';
import { STACK_TEMPLATES, type StackId } from '~/lib/team/build-brief';
import type { ProviderInfo } from '~/types/model';
import { filePathAttribute } from '~/utils/zip-entries';

/*
 * New projects begin from a starter. This module picks the starter and writes
 * the opening chat messages: one that imports the starter's files, one that
 * installs and starts it, and the hand-over to the model.
 *
 * Nothing here guesses from wording whether the person asked a question or
 * wants something built; the hand-over leaves that call to the model.
 */

const FALLBACK_STARTER = 'Vite React';

/** Starter repositories keep their own settings (guide, read-only rules) here. */
const STARTER_SETTINGS_DIR = '.devr';

/**
 * A framework or service named in the request picks its starter; the first
 * entry that matches wins. React is part of every stack, so it is not listed.
 */
const FRAMEWORK_NAMES: Array<{ starter: string; spellings: string[] }> = [
  { starter: 'NextJS', spellings: ['nextjs', 'next.js'] },
  { starter: 'Basic Astro', spellings: ['astro'] },
  { starter: 'Expo App', spellings: ['expo'] },
  { starter: 'Sveltekit', spellings: ['svelte', 'sveltekit'] },
  { starter: 'Vue', spellings: ['vue', 'vue.js'] },
  { starter: 'Angular', spellings: ['angular'] },
  { starter: 'SolidJS', spellings: ['solid', 'solidjs'] },
  { starter: 'FastAPI', spellings: ['fastapi', 'fast api'] },
];

const escapeForPattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const FRAMEWORK_MATCHERS = FRAMEWORK_NAMES.map(({ starter, spellings }) => ({
  starter,
  pattern: new RegExp(`\\b(?:${spellings.map(escapeForPattern).join('|')})\\b`, 'i'),
}));

interface StarterChoiceRequest {
  /** The person's first message; also the source of the project title. */
  message: string;

  /** The model and provider in use. Accepted from callers; the choice does not depend on them. */
  model?: string;
  provider?: ProviderInfo;

  /** The structured stack from the product brief (api.brief), when there is one. */
  stack?: BriefStack;

  /** The stack picked on the start screen. */
  chosenStack?: StackId;
}

/**
 * Which starter a new project begins from. In order: the stack picked on the
 * start screen, a framework the message names, the brief's stack, plain React.
 */
export const selectStarterTemplate = async (
  request: StarterChoiceRequest,
): Promise<{ template: string; title: string }> => {
  const title = request.message.trim().slice(0, 100) || 'Untitled Project';
  const picked = request.chosenStack;

  if (picked && picked !== 'auto') {
    return { title, template: STACK_TEMPLATES[picked] };
  }

  const mentioned = FRAMEWORK_MATCHERS.find(({ pattern }) => pattern.test(request.message));
  const fromBrief = request.stack ? starterForStack(request.stack) : FALLBACK_STARTER;

  return { title, template: mentioned?.starter ?? fromBrief };
};

type StarterFile = { name: string; path: string; content: string };

/** Downloads a registered starter's files through the Studio's template route. */
async function downloadStarter(repo: string, signal?: AbortSignal): Promise<StarterFile[]> {
  const reply = await fetch(`/api/github-template?repo=${encodeURIComponent(repo)}`, { signal });

  if (!reply.ok) {
    throw new Error(`Could not load the starter (HTTP ${reply.status}).`);
  }

  return reply.json();
}

const insideGitFolder = (path: string) => path === '.git' || path.startsWith('.git/');
const insideSettingsDir = (path: string) => path.startsWith(STARTER_SETTINGS_DIR);

/** Reads one of the starter's own settings files (`prompt`, `ignore`), if it ships it. */
const starterSetting = (all: StarterFile[], name: string) =>
  all.find((entry) => entry.name === name && insideSettingsDir(entry.path))?.content;

/**
 * Formats `name=value` so it parses whatever the value holds. Newlines fold
 * into one space; the quote style avoids the quotes inside the value, and
 * `&quot;` is used only when both kinds appear.
 */
function quotedAttribute(name: string, value: string): string {
  const flat = value.replace(/\s*[\r\n]+\s*/g, ' ');
  const hasDouble = flat.includes('"');

  if (hasDouble && !flat.includes("'")) {
    return `${name}='${flat}'`;
  }

  return `${name}="${hasDouble ? flat.replaceAll('"', '&quot;') : flat}"`;
}

/** The assistant turn that writes every starter file into the project. */
function filesArtifact(starterName: string, title: string, files: StarterFile[]): string {
  const writes = files
    .map((entry) => `<devrAction type="file" ${filePathAttribute(entry.path)}>\n${entry.content}\n</devrAction>`)
    .join('\n');

  return [
    '',
    `Setting up your project from the ${starterName} template.`,
    `<devrArtifact id="imported-files" ${quotedAttribute('title', title)} type="bundled">`,
    writes,
    '</devrArtifact>',
    '',
  ].join('\n');
}

const BUILD_INSTRUCTIONS =
  'If my message only asks a question and asks for nothing to be made or changed, answer it and leave the files as they are. ' +
  'Otherwise my request is your go-ahead: build it now, completely. Do not stop after a plan or ask whether to proceed. ' +
  'Record a short plan with observable completion criteria. ' +
  'Then start the app straight away, before changing anything: install dependencies if node_modules is missing (purpose "install") ' +
  'and start the dev server (purpose "run"; it waits for the install by itself). ' +
  'Keep that dev server running for the whole build, so the person sees the app take shape in the preview within the first couple of minutes; every edit reloads it. ' +
  'Build the first real screen first, with its empty state and no made-up records, then each next feature. ' +
  'Read the starter files you will change (numbered: true), and edit them with project_replace_lines or replace them with project_write_file. ' +
  'Run relevant checks, fixing whatever fails until the app is built, verified and running.';

/** The user turn that hands the project to the model: the starter's guide, locked files, and how to proceed. */
function handOver(starterName: string, guide: string | undefined, locked: string[]): string {
  let text = '';

  if (guide !== undefined) {
    text += `<starter_guide name="${starterName}">\n${guide.trim()}\n</starter_guide>\n`;
  }

  if (locked.length) {
    const list = locked.map((path) => `- ${path}`).join('\n');
    text += `\nThese starter files are read-only: import, read and reference them, but do not change, delete, rename or move them. Put new behaviour in new files instead.\n${list}\n`;
  }

  const guideNote = guide === undefined ? '' : '; follow the starter guide above';

  return `${text}\nThe starter files are now in the project${guideNote}. ${BUILD_INSTRUCTIONS}\n`;
}

/**
 * Loads a starter and returns the messages that set a project up from it, or
 * null when no starter has that name. Git metadata and the starter's settings
 * folder are left out; lock files stay so the first install is quicker.
 */
export async function getTemplates(templateName: string, title?: string, signal?: AbortSignal) {
  const starter = STARTER_TEMPLATES.find(({ name }) => name === templateName);

  if (!starter) {
    return null;
  }

  const download = await downloadStarter(starter.githubRepo, signal);

  if (!download.length) {
    throw new Error('The starter did not contain any files.');
  }

  const files = download.filter(({ path }) => !insideGitFolder(path) && !insideSettingsDir(path));

  const lockRules = starterSetting(download, 'ignore');
  const matcher = lockRules === undefined ? undefined : ignore().add(lockRules.split('\n').map((rule) => rule.trim()));
  const locked = matcher ? files.map(({ path }) => path).filter((path) => matcher.ignores(path)) : [];

  const setupSteps = commands.createCommandActionsString(await commands.detectProjectCommands(files));

  return {
    assistantMessage: filesArtifact(starter.name, title || 'Create initial files', files),
    setupMessage: setupSteps
      ? `<devrArtifact id="project-setup" title="Project Setup" type="bundled">${setupSteps}\n</devrArtifact>`
      : '',
    userMessage: handOver(starter.name, starterSetting(download, 'prompt'), locked),
    files,
  };
}
