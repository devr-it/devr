import { PROJECT_TOOL_WORKFLOW, WORKSTYLE } from '~/lib/common/prompts/build-sections';

/** Each section is identified by its opening tag; present means already included. */
const SECTIONS: ReadonlyArray<{ marker: string; body: string }> = [
  { marker: '<workstyle>', body: WORKSTYLE },
  { marker: '<project_mcp_workflow>', body: PROJECT_TOOL_WORKFLOW },
];

/**
 * Appends the working-style and project-tool sections to a base prompt when
 * it lacks them. The build prompt already carries both and passes through as
 * is. Pure and idempotent.
 */
export function withDevelopmentCommentaryWorkstyle(systemPrompt: string): string {
  return SECTIONS.reduce(
    (prompt, section) => (prompt.includes(section.marker) ? prompt : `${prompt}\n\n${section.body}`),
    systemPrompt,
  );
}
