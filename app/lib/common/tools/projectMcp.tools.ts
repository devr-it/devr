type Effect = 'read' | 'edit' | 'directory' | 'process' | 'network';
type Phase = 'inspect' | 'implement' | 'recover';

function rule<P extends Phase, E extends Effect>(phase: P, effect: E) {
  return Object.freeze({ phase, effect });
}

export const toolPolicy = Object.freeze({
  workspace_read_file: rule('inspect', 'read'),
  workspace_write_file: rule('implement', 'edit'),
  workspace_replace_lines: rule('implement', 'edit'),
  workspace_patch_file: rule('implement', 'edit'),
  workspace_delete_path: rule('recover', 'edit'),
  workspace_create_directory: rule('implement', 'directory'),
  workspace_list_paths: rule('inspect', 'read'),
  workspace_search_content: rule('inspect', 'read'),
  workspace_find_related_files: rule('inspect', 'read'),
  workspace_run_command: rule('implement', 'process'),
  workspace_get_process_output: rule('inspect', 'read'),
  workspace_stop_process: rule('implement', 'process'),
  research_search: rule('implement', 'network'),
  research_fetch: rule('implement', 'network'),
});

export type ProjectToolName = keyof typeof toolPolicy;
export const PROJECT_TOOL_NAMES = Object.freeze(Object.keys(toolPolicy) as ProjectToolName[]);

const policies = new Map(Object.entries(toolPolicy));

export function policyFor(name?: string) {
  return policies.get(name ?? '');
}

export function availableBeforeEdit(name: string, planned: boolean) {
  switch (policyFor(name)?.phase) {
    case 'inspect':
      return true;
    case 'implement':
      return planned;
    default:
      return name === 'use_skill';
  }
}
