import * as workstyle from './prompt-workstyle';
import * as systemPrompt from './system-prompt';
import * as teamPrompts from './team-prompts';
import * as llmUtils from '~/lib/.server/llm/inference/utils';
import type * as llmConstants from '~/lib/common/file-tree';
import * as fallbackPrompt from '~/lib/common/prompts/build-prompt';
import type * as buildSections from '~/lib/common/prompts/build-sections';
import * as discuss from '~/lib/common/prompts/discuss-prompt';
import * as library from '~/lib/common/prompts/prompt-library';
import type * as design from '~/types/design-scheme';
import * as appConstants from '~/utils/constants';
import * as markdown from '~/utils/markdown';

/*
 * Assembles the system prompt for a single model call as the two cacheable
 * layers prompt-cache.ts works with:
 *   stable  - base prompt for the mode plus rule blocks; the same for every
 *             request that shares mode and configuration.
 *   context - slower-changing project material: team library, memory, the
 *             picked files with the history summary, and locked files.
 * The date line is volatile and added by the caller, not here.
 */

type Files = llmConstants.FileMap;
type Mode = 'build' | 'discuss';

export interface ChatPromptInput {
  /** Side calls (enhancer, research…) leave this unset and pass their own instructions. */
  chatMode?: Mode;
  promptId?: string;
  designScheme?: design.DesignScheme;
  runtime?: buildSections.BuildRuntime;

  /** Project tools are offered, so the build prompt explains working through them. */
  projectTools: boolean;

  /** Agent Mode without a server-driven loop: describe the workflow in the prompt. */
  agentWorkflow: boolean;

  /** Include the team's quality, design and security rules. */
  teamRules: boolean;

  /** Additional stable instructions supplied by the caller. */
  instructions?: string;

  /** Route-built team material: library, brief, project memory, voice. */
  teamGuidance?: string;

  /** All project files; only used to list the locked ones. */
  files?: Files;

  /** Files selected for this turn, shown only with context optimisation on. */
  contextFiles?: Files;
  contextOptimization?: boolean;
  summary?: string;
}

export interface ChatPromptSections {
  stable: string;
  context: string;

  /** True when the summary replaces older turns, so history can begin at the recent tail. */
  useSummaryForHistory: boolean;
}

/** Joins the non-blank blocks with a blank line between them. */
function stack(...blocks: Array<string | undefined>): string {
  const kept: string[] = [];

  for (const block of blocks) {
    if (block && block.trim() !== '') {
      kept.push(block);
    }
  }

  return kept.join('\n\n');
}

function buildModePrompt(input: ChatPromptInput): string {
  const fromLibrary = library.PromptLibrary.getPromptFromLibrary(input.promptId || 'default', {
    cwd: appConstants.WORK_DIR,
    allowedHtmlElements: markdown.allowedHTMLElements,
    modificationTagName: appConstants.MODIFICATIONS_TAG_NAME,
    designScheme: input.designScheme,
    projectTools: input.projectTools,
    runtime: input.runtime,
  });

  const base = fromLibrary ?? fallbackPrompt.getSystemPrompt();

  return stack(
    workstyle.withDevelopmentCommentaryWorkstyle(base),
    input.teamRules ? teamPrompts.TEAM_BUILD_RULES : undefined,
    input.agentWorkflow ? systemPrompt.AGENT_MODE_WORKFLOW : undefined,
  );
}

function basePromptFor(input: ChatPromptInput): string | undefined {
  switch (input.chatMode) {
    case 'build':
      return buildModePrompt(input);
    case 'discuss':
      return stack(discuss.discussPrompt(), input.teamRules ? teamPrompts.TEAM_PLAN_RULES : undefined);
    default:
      return undefined;
  }
}

function lockedFileList(files: Files = {}): string[] {
  const locked: string[] = [];

  for (const [path, entry] of Object.entries(files)) {
    if (entry?.isLocked) {
      locked.push(path);
    }
  }

  return locked;
}

export function chatPromptSections(input: ChatPromptInput): ChatPromptSections {
  const picked = input.chatMode === 'build' && input.contextOptimization ? input.contextFiles : undefined;

  const pickedBlock = picked
    ? systemPrompt.contextBufferSection(llmUtils.createFilesContext(picked, true), input.summary)
    : undefined;

  return {
    stable: stack(basePromptFor(input), input.instructions),
    context: stack(input.teamGuidance, pickedBlock, systemPrompt.lockedFilesSection(lockedFileList(input.files))),
    useSummaryForHistory: picked !== undefined && Boolean(input.summary),
  };
}
