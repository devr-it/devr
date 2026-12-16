/** Completion ceiling used when neither the model nor its provider gives one. */
export const MAX_TOKENS = 128_000;

/** Default completion caps per provider, for models that do not publish their own. */
export const PROVIDER_COMPLETION_LIMITS: Record<string, number> = {
  Anthropic: 64_000,
  OpenAI: 16_384,
  Google: 8_192,
  OpenRouter: 8_192,
  Ollama: 8_192,
  LMStudio: 8_192,
  OpenAILike: 8_192,
};

const REASONING_PREFIX = /^(?:o1|o3|gpt-5)/i;

/**
 * OpenAI reasoning families take `maxCompletionTokens` and reject sampling
 * settings. Only the start of the id is checked, so "openai/o3" is not matched.
 */
export function isReasoningModel(modelName: string): boolean {
  return REASONING_PREFIX.test(modelName);
}

/** How many times one request may continue a reply that hit its token cap. */
export const MAX_RESPONSE_SEGMENTS = 2;

/** Lock state shared by files and folders in the project tree. */
type Lockable = { isLocked?: boolean; lockedByFolder?: string };

export type File = Lockable & { type: 'file'; content: string; isBinary: boolean };

export type Folder = Lockable & { type: 'folder' };

/** Every project path mapped to its entry; undefined marks a deleted path. */
export type FileMap = Record<string, File | Folder | undefined>;

/** Paths never sent to the model as context (gitignore syntax). */
export const IGNORE_PATTERNS = [
  ...['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '.cache', '.vscode', '.idea'].map(
    (dir) => `${dir}/**`,
  ),
  '**/*.log',
  '**/.DS_Store',
  ...['npm-debug.log*', 'yarn-debug.log*', 'yarn-error.log*', '*lock.json', '*lock.yml'].map((name) => `**/${name}`),
];
