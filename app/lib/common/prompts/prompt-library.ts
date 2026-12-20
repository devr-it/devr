import { getProjectToolPrompt, getSystemPrompt } from './build-prompt';
import type { PromptOptions } from './prompt-options';
export type { PromptOptions } from './prompt-options';

type Template = { label: string; description: string; get(options: PromptOptions): string };

const library: Record<string, Template> = Object.create(null);
library.default = {
  label: 'Default Prompt',
  description: 'Devr build prompt',
  get({ cwd, designScheme, runtime }) {
    return getSystemPrompt(cwd, designScheme, runtime);
  },
};

const promptLibrary = {
  library,
  getList() {
    return Object.entries(library).map(([id, { label, description }]) => ({ id, label, description }));
  },
  getPromptFromLibrary(id: string, options: PromptOptions) {
    if (options.projectTools) {
      return getProjectToolPrompt(options);
    }

    const template = library[id] ?? library.default;

    if (!template) {
      throw new Error(`Unknown prompt template "${id}", and there is no default to use instead.`);
    }

    return template.get(options);
  },
};

export { promptLibrary as PromptLibrary };
