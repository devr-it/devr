import type { BuildRuntime } from './prompts/build-sections';
import { getProjectToolPrompt as toolPrompt } from './prompts/project-tools';
import { getSystemPrompt } from './prompts/prompts';
import type { DesignScheme as Scheme } from '~/types/design-scheme';

/** What the system prompt is built from. */
export type PromptOptions = {
  cwd: string;
  allowedHtmlElements: Array<string>;
  modificationTagName: string;

  /** The colours and fonts the user picked, if any. */
  designScheme?: Scheme;

  /** Use the native project tools instead of artifact markup. */
  projectTools?: boolean;

  /** Where the project runs; decides what the prompt says the AI can install and run. */
  runtime?: BuildRuntime;
};

type PromptEntry = { label: string; description: string; get: (options: PromptOptions) => string };

const DEFAULT_ID = 'default';

export class PromptLibrary {
  /*
   * There is a single prompt today. Earlier builds had several (`og-prompt`,
   * `simple-sal`, `diligent-dan`, ...) and their ids are still stored in
   * people's settings, so lookups fall back to the default instead of failing.
   */
  static library: Record<string, PromptEntry> = {
    [DEFAULT_ID]: {
      label: 'Default Prompt',
      description: 'Devr build prompt',
      get: ({ cwd, designScheme, runtime }) => getSystemPrompt(cwd, designScheme, runtime),
    },
  };

  /** Id, label and description of every registered prompt. */
  static getList() {
    return Object.keys(this.library).map((id) => ({
      id,
      label: this.library[id].label,
      description: this.library[id].description,
    }));
  }

  /**
   * The prompt text for `promptId`. Unknown ids (stale saved settings, or names
   * like "__proto__") resolve to the default rather than aborting the chat.
   */
  static getPromptFromLibrary(promptId: string, options: PromptOptions): string {
    if (options.projectTools) {
      return toolPrompt(options);
    }

    const entry = Object.hasOwn(this.library, promptId) ? this.library[promptId] : this.library[DEFAULT_ID];

    if (!entry) {
      throw new Error(`No prompt template is registered for "${promptId}" and no default exists.`);
    }

    return entry.get(options);
  }
}
