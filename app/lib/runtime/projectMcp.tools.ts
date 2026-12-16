/*
 * Every tool the coding agent can call. Workspace tools act on the open
 * project and share the `project_` prefix; the web pair reaches outside it.
 */
const workspaceVerbs = [
  'read_file',
  'write_file',
  'replace_lines',
  'patch_file',
  'delete_path',
  'create_directory',
  'list_paths',
  'search_content',
  'find_related_files',
  'run_command',
  'get_process_output',
  'stop_process',
] as const;

type WorkspaceTool = `project_${(typeof workspaceVerbs)[number]}`;

const webTools = ['web_search', 'web_fetch'] as const;

export const PROJECT_TOOL_NAMES: ReadonlyArray<WorkspaceTool | (typeof webTools)[number]> = [
  ...workspaceVerbs.map((verb): WorkspaceTool => `project_${verb}`),
  ...webTools,
];

export type ProjectToolName = (typeof PROJECT_TOOL_NAMES)[number];
