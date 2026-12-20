import { PROJECT_TOOL_WORKFLOW, WORKSTYLE } from '~/lib/common/prompts/build-sections';

/**
 * Derive section tags from the templates themselves, so a change of heading
 * cannot silently duplicate the instructions on every conversation turn.
 */
export function withDevelopmentCommentaryWorkstyle(base: string) {
  const sections = [base];

  for (const template of [WORKSTYLE, PROJECT_TOOL_WORKFLOW]) {
    const opening = template.match(/^\s*(<[^>]+>)/)?.[1];

    if (!base.includes(opening ?? template)) {
      sections.push(template);
    }
  }

  return sections.join('\n\n');
}
