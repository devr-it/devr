import { z, type ZodRawShape } from 'zod';
import { PROJECT_TOOL_NAMES as ALL_TOOLS, toolPolicy, type ProjectToolName } from './projectMcp.tools';

/*
 * What the model sees of each project tool: its description and the shape of
 * its input. Shared by the server (which advertises the tools) and the
 * in-page runtime (which runs them), so both validate input the same way.
 */

/** The most entries workspace_list_paths returns in one call. */
export const MAX_LIST_RESULTS: number = 5 * 100;

/* Field shapes reused across tools. */

// Preserve meaningful spaces in filenames and command arguments.
const requiredInput = () =>
  z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0 && !value.includes('\0'), {
      message: 'Provide nonblank text without null characters.',
    });

const path = () => requiredInput().describe('Path relative to the active project root.');

const scope = () =>
  z
    .string()
    .describe('Project-relative folder to look in. Leave it out, or pass ".", for the whole project.')
    .optional();

const processId = () => requiredInput().describe('The processId that workspace_run_command returned.');

/** A file's content hash, as workspace_read_file reports it. */
const revisionHash = () => z.string().regex(/^[a-f0-9]{64}$/);

const line = () => z.number().int().min(1);

const cap = (max: number) => z.number().int().min(1).max(max).optional();

/** One tool: prose for the model (sentences joined by spaces) and a closed input object. */
function tool<Shape extends ZodRawShape>(prose: string | string[], fields: Shape) {
  const description = typeof prose === 'string' ? prose : prose.join(' ');

  return { description, inputSchema: z.strictObject(fields) };
}

/* Tools that read and change files. */

const readFile = tool(
  [
    'Read a UTF-8 text file from the project.',
    'The result has the content and a revision hash; give that revision to workspace_replace_lines or workspace_patch_file as expectedRevision.',
    'Pass numbered: true before a line-based edit to get 1-based line numbers and lineCount.',
    'A path that does not exist is an error.',
  ].join(' '),
  {
    path: path(),
    numbered: z
      .boolean()
      .describe('true before an edit: lines come back numbered from 1, with lineCount the last valid line number.')
      .optional(),
  },
);

const writeFile = tool(
  [
    'Create a UTF-8 text file, or replace an existing file with its complete new content.',
    'Missing parent folders are created.',
    'Use it for new files and whole-file rewrites; to change part of an existing file use workspace_replace_lines.',
    'A locked file cannot be written.',
  ].join(' '),
  {
    path: path(),
    content: z
      .string()
      .describe(
        'The whole file in one call, with real line breaks between statements. Split a large feature into several smaller, complete modules.',
      ),
    overwrite: z.boolean().describe('false to insist the path is new.').optional(),
    replacementReason: z
      .string()
      .trim()
      .max(500)
      .describe('Why the whole file is being replaced (optional).')
      .optional(),
  },
);

const rangeEdit = tool(
  [
    'Replace a range of lines in an existing file.',
    'startLine and endLine are inclusive; take them and expectedRevision from a workspace_read_file call made with numbered: true.',
    'If the file changed since that read the call fails with a conflict: read it again, then retry.',
    'An edit moves the line numbers after it, so read again before the next edit.',
  ].join(' '),
  {
    path: path(),
    startLine: line().describe('First line replaced (inclusive).'),
    endLine: line().describe('Last line replaced (inclusive); at most lineCount from the read.'),
    expectedRevision: revisionHash().describe('The revision from the numbered read.'),
    newText: z
      .string()
      .describe('The new lines in full, without line-number prefixes. An empty string deletes the range.'),
  },
);

const rangeError = 'The last line must be at or after the first line.';

const replaceLines = {
  ...rangeEdit,
  inputSchema: rangeEdit.inputSchema.refine(({ startLine, endLine }) => endLine >= startLine, {
    path: ['endLine'],
    message: rangeError,
  }),
};

const patchFile = {
  description: [
    'Replace one exact piece of text that appears once in an existing file.',
    'Fastest for a small change to code you wrote or read earlier in this build: oldText must match exactly once, so no new read is needed.',
    'For bigger changes use a numbered read and workspace_replace_lines.',
    'Fails when oldText is not found or is found more than once. Returns the new revision.',
  ].join(' '),
  inputSchema: z
    .strictObject({
      path: path(),
      expectedContent: z.string().describe('Old whole-file concurrency check; leave it out.').optional(),
      expectedRevision: revisionHash()
        .describe(
          'The revision workspace_read_file returned. Required with lineRange; text matches may use the latest.',
        )
        .optional(),
      lineRange: z
        .strictObject({ start: line(), end: line() })
        .refine(({ start, end }) => end >= start, { path: ['end'], message: rangeError })
        .describe('Older range form, an object such as {"start": 3, "end": 5}. workspace_replace_lines is preferred.')
        .optional(),
      oldText: z
        .string()
        .min(1)
        .describe('Exact text that appears once, copied from a plain read. Leave it out when using lineRange.')
        .optional(),
      newText: z
        .string()
        .describe('The replacement, without line-number prefixes. An empty string deletes the match or range.'),
    })
    .refine(({ oldText, lineRange }) => [oldText, lineRange].filter((given) => given !== undefined).length === 1, {
      message: 'Give oldText or lineRange, never both and never neither.',
    })
    .refine(({ lineRange, expectedRevision }) => !lineRange || Boolean(expectedRevision), {
      message: 'A lineRange edit needs expectedRevision: Copy the revision from the numbered read.',
      path: ['expectedRevision'],
    }),
};

const deletePath = tool(
  [
    'Delete a file, or a folder and everything in it when recursive is true.',
    'This cannot be undone from the chat, so delete only what the request makes obsolete.',
    'A locked file cannot be deleted.',
  ].join(' '),
  {
    path: path(),
    recursive: z.boolean().describe('true to delete a folder with its contents.').optional(),
  },
);

const createDirectory = tool(
  'Create a folder, and any missing parents, in the project. workspace_write_file makes folders by itself, so this is only for an empty folder.',
  { path: path() },
);

/* Tools that look around the project. */

const listPaths = tool(
  'List the files and folders of the active project, leaving out generated node_modules. Pass a folder such as src to list only under it.',
  { path: scope(), limit: cap(MAX_LIST_RESULTS) },
);

const searchContent = tool(
  'Search the text of project files with ripgrep. Returns each matching line with its path and line number. query is plain text, not a regular expression; limit caps how many matches come back. node_modules is skipped.',
  { query: z.string().min(1), path: scope(), limit: cap(200) },
);

const findRelatedFiles = tool(
  'Find files related to a path because they share its folder or its file name stem. Each result says why it matched.',
  { path: path(), limit: cap(100) },
);

/* Tools that run commands. */

const PURPOSES = ['run', 'test', 'install', 'other'] as const;

const runCommand = tool(
  [
    'Run a shell command in the project root; its output streams to the Devr terminal.',
    'A check, an install or a one-off command returns when it exits, with its exit code and output.',
    'A dev server (purpose run) returns once the preview is ready and keeps running; reuse it rather than starting another.',
    'A dev server started in the same step as an install waits for the install to finish.',
    'Status running means the command is still going after a long wait: poll it with workspace_get_process_output.',
    'Devr may ask the person to allow a command; a declined command returns an error.',
  ].join(' '),
  {
    command: requiredInput().max(4_000),
    purpose: z
      .enum(PURPOSES)
      .describe('run for dev servers, test for checks, install for dependencies; other when left out.')
      .optional(),
  },
);

const processOutput = tool(
  "Get the combined output, status, exit code and previewReady of a command started with workspace_run_command, waiting a while for a running command to exit. Use it for a command that was still running, to read a dev server's latest output, and to confirm the preview is being served (previewReady: true).",
  { processId: processId() },
);

const stopProcess = tool(
  'Stop a command started with workspace_run_command, for example a dev server that has to restart after a config change.',
  { processId: processId() },
);

/* Tools that reach the public web. */

const webSearch = tool(
  'Search the public web and get back result titles, URLs and snippets; open a result with research_fetch when its snippet is not enough. Use it for current information, documentation and anything the person asks you to look up.',
  { query: requiredInput().max(1000), limit: cap(10) },
);

const webFetch = tool(
  'Fetch a public web page and return its readable text. Use it for URLs the person gives and for search results worth reading in full. Pages that need a sign-in are not available.',
  { url: requiredInput().max(2048) },
);

/** Every project tool by name: what the model reads, and how its input is checked. */
export const projectToolDefinitions = {
  workspace_read_file: readFile,
  workspace_write_file: writeFile,
  workspace_replace_lines: replaceLines,
  workspace_patch_file: patchFile,
  workspace_delete_path: deletePath,
  workspace_create_directory: createDirectory,
  workspace_list_paths: listPaths,
  workspace_search_content: searchContent,
  workspace_find_related_files: findRelatedFiles,
  workspace_run_command: runCommand,
  workspace_get_process_output: processOutput,
  workspace_stop_process: stopProcess,
  research_search: webSearch,
  research_fetch: webFetch,
} satisfies { [name in ProjectToolName]: { description: string; inputSchema: z.ZodType } };

export type RegisteredTool = keyof typeof projectToolDefinitions;

export function isRegisteredTool(name: string): name is RegisteredTool {
  return Object.hasOwn(projectToolDefinitions, name);
}

const localTools = ALL_TOOLS.filter((name) => toolPolicy[name].effect !== 'network');

export function getProjectToolNames(webSearchEnabled = true): RegisteredTool[] {
  return Array.from(webSearchEnabled ? ALL_TOOLS : localTools);
}
