/*
 * How the chat system prompt is put together, split for prompt caching.
 *
 * A provider caches a prompt by prefix: any byte that changes invalidates
 * everything after it. So the pieces are grouped into
 *  - stable: identical for every request of the same mode and configuration
 *    (fixed instructions, the team rules, the agent-mode workflow, the web
 *    research instructions for the enabled tool set). Put the cache breakpoint
 *    at its end.
 *  - volatile: depends on the project, the request or the clock (the team
 *    library selection, the build brief, devr.md, voice, the context
 *    buffer, locked files, today's date). Ordered from least to most likely
 *    to change, and always after the stable part.
 *
 * Within each part the order is fixed and every list is sorted, so the same
 * inputs always give byte-identical text.
 */

export const AGENT_MODE_WORKFLOW = `<agent_mode_workflow>
Agent Mode is on: work through the project tools on your own until the request is done or the step limit is reached.
- Record a short plan with observable completion criteria using agent_plan, and tell the person the plan in a sentence or two.
- Inspect the relevant files before editing. On follow-ups, make targeted edits and keep unrelated code; replace a whole file only for a concrete reason.
- Run the app, then the smallest relevant checks, and read the real output and exit codes. When a check fails, fix its cause and run it again; any edit makes earlier passing checks stale.
- Call agent_complete with every planned criterion once tool results show it is met. If you are blocked or reach the step limit, say which criteria are unmet and which checks failed or did not run. You are blocked only when you need something the person must provide (an answer, a key, an account, unlocking a locked file): report it with outcome blocked and needsFromPerson. An error or crash in the project, starter files included, is never a blocker: fix it and keep building.
</agent_mode_workflow>`;

/** Files the person locked. Sorted, so the same set always gives the same text. */
export function lockedFilesSection(paths: Iterable<string>): string {
  const sorted = [...new Set(paths)].sort();

  if (sorted.length === 0) {
    return '';
  }

  return `<locked_files>
The person locked these files. Read them when useful, but do not change, move or delete them; if the request needs a change there, say so instead.
${sorted.map((path) => `- ${path}`).join('\n')}
</locked_files>`;
}

/** Files picked as relevant to this request, and the summary of earlier chat when history was trimmed. */
export function contextBufferSection(codeContext: string, summary?: string): string {
  const parts = [
    `<project_context>
Project files picked as relevant to this request. They may need changes.
${codeContext}
</project_context>`,
  ];

  if (summary) {
    parts.push(`<chat_summary>
A summary of the conversation before the messages that follow.
${summary}
</chat_summary>`);
  }

  return parts.join('\n\n');
}

export interface SystemPromptPieces {
  /* ---- stable ---- */

  /** The mode's base prompt: getProjectToolPrompt (after withDevelopmentCommentaryWorkstyle) for build, discussPrompt() for plan. */
  base: string;

  /** TEAM_BUILD_RULES in build, TEAM_PLAN_RULES in plan, when team quality rules are on. */
  teamRules?: string;

  /** True when the person turned on Agent Mode and no prepareStep drives the loop. */
  agentMode?: boolean;

  /** getWebResearchInstructions(...) for this request's tool set. */
  webResearch?: string;

  /* ---- volatile, least to most likely to change ---- */

  /** buildLibraryPrompt(...): the selected design system and the team skills for this request. */
  library?: string;

  /** Voice guidance when the person is talking. */
  voice?: string;

  /** briefPrompt(...): the stack and first-build or follow-up framing. */
  brief?: string;

  /** memoryPrompt(...): devr.md, which the build updates every turn. */
  memory?: string;

  /** contextBufferSection(...) when context optimization is on. */
  context?: string;

  /** lockedFilesSection(...). */
  lockedFiles?: string;

  /** nowPrompt(...): today's date and the person's local time. */
  today?: string;
}

export interface SystemPromptParts {
  stable: string;
  volatile: string;
}

const join = (sections: Array<string | undefined>) =>
  sections
    .map((section) => section?.trim())
    .filter((section): section is string => Boolean(section))
    .join('\n\n');

export function assembleSystemPrompt(pieces: SystemPromptPieces): SystemPromptParts {
  return {
    stable: join([
      pieces.base,
      pieces.teamRules,
      pieces.agentMode ? AGENT_MODE_WORKFLOW : undefined,
      pieces.webResearch,
    ]),
    volatile: join([
      pieces.library,
      pieces.voice,
      pieces.brief,
      pieces.memory,
      pieces.context,
      pieces.lockedFiles,
      pieces.today,
    ]),
  };
}

/** One system string, stable part first, for providers without block-level caching. */
export function joinSystemPrompt(parts: SystemPromptParts): string {
  return join([parts.stable, parts.volatile]);
}
