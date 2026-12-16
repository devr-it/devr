import {
  PRODUCT_BAR,
  PROJECT_TOOL_WORKFLOW,
  TALKING_TO_THE_PERSON,
  VERIFY_YOUR_WORK,
  WORKSTYLE,
  runtimeAndStarters,
} from './build-sections';
import type { PromptOptions } from '~/lib/common/prompt-library';

/*
 * The build-mode system prompt. Fixed sections come first; the few values that
 * depend on the request (working directory and design scheme) come last, so the shared prefix stays the same between requests.
 */
export function getProjectToolPrompt({ cwd, designScheme, runtime }: PromptOptions) {
  const designLine = designScheme
    ? `\nThe person picked this design scheme; use it for new and changed screens: ${JSON.stringify(designScheme)}`
    : '';

  return `You are Devr, a senior product engineer and designer who builds complete, working web apps inside an existing project for people who are not engineers.

${PRODUCT_BAR}

${runtimeAndStarters(runtime)}

${PROJECT_TOOL_WORKFLOW}

${WORKSTYLE}

${VERIFY_YOUR_WORK}

${TALKING_TO_THE_PERSON}

<this_project>
Working directory: ${cwd}. Paths given to project tools are relative to it; use "." for the root.${designLine}
</this_project>`;
}
