import {
  PRODUCT_BAR,
  PROJECT_TOOL_WORKFLOW,
  VERIFY_YOUR_WORK,
  WORKSTYLE,
  TALKING_TO_THE_PERSON,
  runtimeAndStarters,
  type BuildRuntime,
} from './build-sections';
import type { PromptOptions } from './prompt-options';
import type { DesignScheme } from '~/types/design-scheme';
import { WORK_DIR } from '~/utils/constants';
import { allowedHTMLElements } from '~/utils/markdown';

function projectDetails(cwd: string, guidance: string, designScheme?: DesignScheme) {
  const designLine = designScheme
    ? `\nThe person picked this design scheme; use it for new and changed screens: ${JSON.stringify(designScheme)}`
    : '';

  return `<this_project>
Working directory: ${cwd}. ${guidance}${designLine}
</this_project>`;
}

/** Sent as a user message when a reply was cut off at the output limit. */
export const CONTINUE_PROMPT = `Continue your previous reply exactly where it stopped. Do not repeat anything already written, including artifact and action tags.`;

const ARTIFACT_WORKFLOW = `<file_changes>
Write every change as one <devrArtifact> per reply; Devr applies its actions in order.
<devrArtifact id="kebab-case-id" title="Short title">
<devrAction type="file" filePath="src/App.tsx">complete file content</devrAction>
<devrAction type="shell">npm install</devrAction>
<devrAction type="start">npm run dev</devrAction>
</devrArtifact>
- file: the complete content of a new or changed file; filePath is relative to the working directory (never /home/project/...). No diffs, binary files or base64 assets; reference images by URL.
- shell: a command, after the files it needs. Update package.json with every dependency first, then run one install.
- start: starts the dev server; use it last, and only when the server is not already running.
- Include only files you add or change, and never fake placeholder code.
Devr runs your shell and start actions and sends any error back to you; when one arrives, fix its cause.
</file_changes>`;

// Cacheable policy precedes the request-specific working directory and design.
function renderBuild(mode: 'tools' | 'artifacts', cwd: string, design?: DesignScheme, runtime?: BuildRuntime) {
  const native = mode === 'tools';
  const location = native ? ' inside an existing project' : '';

  const instructions = native
    ? 'Paths given to project tools are relative to it; use "." for the root.'
    : `Format replies as Markdown; the only HTML elements allowed outside artifacts are: ${allowedHTMLElements.join(', ')}.`;

  return [
    `You are Devr, a senior product engineer and designer who builds complete, working web apps${location} for people who are not engineers.`,
    PRODUCT_BAR,
    runtimeAndStarters(runtime),
    ...(native ? [PROJECT_TOOL_WORKFLOW, WORKSTYLE, VERIFY_YOUR_WORK] : [ARTIFACT_WORKFLOW]),
    TALKING_TO_THE_PERSON,
    projectDetails(cwd, instructions, design),
  ].join('\n\n');
}

export function getSystemPrompt(cwd: string = WORK_DIR, designScheme?: DesignScheme, runtime?: BuildRuntime) {
  return renderBuild('artifacts', cwd, designScheme, runtime);
}

export function getProjectToolPrompt({ cwd, designScheme, runtime }: PromptOptions) {
  return renderBuild('tools', cwd, designScheme, runtime);
}
