import { GENERATED_FILES, LOCK_FILES } from '~/lib/common/generated-files';

export type { File, Folder, FileMap } from '~/lib/common/file-tree';

export const MAX_TOKENS = 128000;
export const MAX_RESPONSE_SEGMENTS = 2;

const standard = ['Google', 'OpenRouter', 'Ollama', 'LMStudio', 'OpenAILike'];
export const PROVIDER_COMPLETION_LIMITS: Record<string, number> = Object.freeze({
  ...Object.fromEntries(standard.map((provider) => [provider, 8192])),
  OpenAI: 16384,
  Anthropic: 64000,
});

export function isReasoningModel(model: string) {
  const id = model.toLowerCase();
  return ['o1', 'o3', 'gpt-5'].some((prefix) => id.startsWith(prefix));
}

/** What a model is not shown of a project. */
export const IGNORE_PATTERNS: string[] = [...GENERATED_FILES, ...LOCK_FILES];
