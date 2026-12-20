// @unocss-include
/*
 * Wording for the build timeline. Every tool call gets one short line; the
 * reads, listings and searches the AI makes while getting its bearings are
 * folded into a single "Explored ..." summary.
 */

type Bag = Record<string, unknown>;

const FAILED_STATE = 'output-error';

/* Look-around tools, with the noun each one counts as in the summary. */
const LOOK_AROUND: Record<string, 'read' | 'list' | 'search'> = {
  workspace_read_file: 'read',
  workspace_list_paths: 'list',
  workspace_search_content: 'search',
  workspace_find_related_files: 'search',
};

const EDITING_TOOLS = new Set(['workspace_write_file', 'workspace_replace_lines', 'workspace_patch_file']);

const bag = (value: unknown): Bag => (value && typeof value === 'object' ? (value as Bag) : {});
const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

function counted(amount: number, singular: string, pluralForm = `${singular}s`) {
  if (amount === 0) {
    return '';
  }

  return `${amount} ${amount === 1 ? singular : pluralForm}`;
}

export function isExplorationTool(name: string): boolean {
  return Object.hasOwn(LOOK_AROUND, name);
}

/** For example "Explored 3 reads, 1 list, 2 searches". */
export function explorationSummary(names: string[]): string {
  const tally = { read: 0, list: 0, search: 0 };

  for (const name of names) {
    const kind = LOOK_AROUND[name];

    if (kind) {
      tally[kind] += 1;
    }
  }

  const pieces = [
    counted(tally.read, 'read'),
    counted(tally.list, 'list'),
    counted(tally.search, 'search', 'searches'),
  ];

  return 'Explored ' + pieces.filter((piece) => piece !== '').join(', ');
}

interface LabelContext {
  name: string;
  input: Bag;
  output: Bag;
  state?: string;
  finished: boolean;

  /* The path without the sandbox prefix; empty when the call had none. */
  path: string;
  verb: (doneWord: string, busyWord: string) => string;
}

const orDefault = (path: string, fallback: string) => path || fallback;

/* One entry per tool with its own wording; anything else reads "Using <name>". */
const LABELS: Record<string, (ctx: LabelContext) => string> = {
  build_plan: () => 'Plan and completion criteria recorded',
  build_finish: ({ output }) => {
    if (output.blocked === true) {
      return 'Task blocked';
    }

    return output.completed === true ? 'Completion criteria checked' : 'Checking completion criteria';
  },
  workspace_read_file: ({ path }) => `Read ${orDefault(path, 'project file')}`,
  workspace_list_paths: () => 'Listed project files',
  workspace_search_content: () => 'Searched project files',
  workspace_find_related_files: ({ path }) => (path ? `Found related files for ${path}` : 'Found related files'),
  workspace_write_file: ({ output, path, verb }) => {
    let word: string;

    if (output.created === true) {
      word = 'Created';
    } else if (output.created === false) {
      word = 'Edited';
    } else {
      word = verb('Wrote', 'Writing');
    }

    return `${word} ${orDefault(path, 'project file')}`;
  },
  workspace_patch_file: ({ path, verb }) => `${verb('Edited', 'Editing')} ${orDefault(path, 'project file')}`,
  workspace_replace_lines: ({ path, verb }) => `${verb('Edited', 'Editing')} ${orDefault(path, 'project file')}`,
  workspace_create_directory: ({ path, verb }) =>
    `${verb('Created', 'Creating')} ${orDefault(path, 'project directory')}`,
  workspace_delete_path: ({ path, verb }) => `${verb('Deleted', 'Deleting')} ${orDefault(path, 'project path')}`,
  workspace_run_command: ({ input, state, verb }) => {
    const word = state === 'process-running' ? 'Started' : verb('Finished', 'Running');
    return `${word} ${str(input.command) ?? 'project command'}`;
  },
  workspace_get_process_output: ({ state, verb }) =>
    state === 'process-running' ? 'Command is still running' : verb('Command finished', 'Checking command output'),
  workspace_stop_process: () => 'Stopping command',
  use_skill: ({ input, output, finished }) => {
    const skill = str(output.name) ?? str(input.name) ?? 'team skill';
    return `${finished ? 'Using' : 'Loading'} skill: ${skill}`;
  },
  research_search: () => 'Searching the web',
  research_fetch: () => 'Opening a web page',
};

function failureLabel({ name, input, output, path }: LabelContext): string {
  if (name === 'use_skill') {
    return `Skill not available: ${str(input.name) ?? 'unknown skill'}`;
  }

  if (name === 'build_finish') {
    const blocked = output.blocked === true;

    return blocked ? 'Task blocked' : 'Completion criteria not met';
  }

  return `Failed: ${str(input.command) ?? str(output.command) ?? (path || name)}`;
}

/** One line describing a tool call in its current state. */
export function activityLabel(name: string, rawInput: unknown, rawOutput?: unknown, state?: string): string {
  const finished = state === 'output-available';

  const ctx: LabelContext = {
    name,
    input: bag(rawInput),
    output: bag(rawOutput),
    state,
    finished,
    path: (str(bag(rawInput).path) ?? '').replace(/^\/home\/project\/?/, ''),
    verb: (doneWord, busyWord) => (finished ? doneWord : busyWord),
  };

  if (state === FAILED_STATE) {
    return failureLabel(ctx);
  }

  const waitingFor = str(ctx.output.command);

  if (ctx.output.status === 'waiting-for-install' && waitingFor) {
    return `Waiting for dependencies before ${waitingFor}`;
  }

  if (finished && ctx.output.changed === false && EDITING_TOOLS.has(name)) {
    return `Unchanged ${orDefault(ctx.path, 'project file')}`;
  }

  const describe = Object.hasOwn(LABELS, name) ? LABELS[name] : undefined;

  return describe ? describe(ctx) : `Using ${name}`;
}

const PENDING_ICONS: Record<string, string> = {
  workspace_read_file: 'i-ph:eye',
  workspace_write_file: 'i-ph:file-plus',
  workspace_create_directory: 'i-ph:file-plus',
  workspace_patch_file: 'i-ph:pen',
  workspace_replace_lines: 'i-ph:pen',
  use_skill: 'i-ph:book-open',
  workspace_delete_path: 'i-ph:trash',
};

/** The icon for a tool that has not finished yet. */
export function pendingIcon(name: string): string {
  return Object.hasOwn(PENDING_ICONS, name) ? PENDING_ICONS[name] : 'i-ph:file';
}

/* Older replies wrapped their work in build tags; the timeline shows only the prose around them. */
const TAG = 'devr';
const ACTION_BLOCK = new RegExp(`<${TAG}Action\\b[^>]*>[\\s\\S]*?(?:</${TAG}Action>|$)`, 'g');
const STRAY_TAG = new RegExp(`</?${TAG}(?:Artifact|Action)\\b[^>]*>`, 'g');

/** Text between tool calls, without the build tags older replies carried. */
export function timelineText(value: string): string {
  return value.replace(ACTION_BLOCK, '').replace(STRAY_TAG, '');
}
