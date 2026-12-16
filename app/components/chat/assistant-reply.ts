/*
 * Reading an assistant reply's side data: token usage, the summary and code
 * context the server attached, and the text of the "Continue" message after
 * a budget pause. Pure.
 */

export interface ReplyAnnotation {
  type: string;
  value?: unknown;
  [key: string]: unknown;
}

export interface ReplyUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/*
 * A data-usage part arrives flattened onto the annotation ({ type: 'usage',
 * totalTokens, ... }); hand-written or older payloads nest it under `value`.
 */
export function readUsage(annotations: ReplyAnnotation[]): ReplyUsage | undefined {
  const annotation = annotations.find((entry) => entry.type === 'usage');

  if (!annotation) {
    return undefined;
  }

  const source = (annotation.value && typeof annotation.value === 'object' ? annotation.value : annotation) as Record<
    string,
    unknown
  >;

  const { promptTokens, completionTokens, totalTokens, cacheReadTokens } = source;

  if (!isCount(promptTokens) || !isCount(completionTokens) || !isCount(totalTokens)) {
    return undefined;
  }

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheReadTokens: isCount(cacheReadTokens) ? cacheReadTokens : 0,
  };
}

export function usageTooltip(usage: ReplyUsage): string {
  const cached = usage.cacheReadTokens ? `, reused from cache: ${usage.cacheReadTokens}` : '';

  return `prompt: ${usage.promptTokens}, completion: ${usage.completionTokens}${cached}`;
}

export function readSummary(annotations: ReplyAnnotation[]): string | undefined {
  const summary = annotations.find((entry) => entry.type === 'chatSummary')?.summary;

  return typeof summary === 'string' && summary ? summary : undefined;
}

export function readContextFiles(annotations: ReplyAnnotation[]): string[] | undefined {
  const files = annotations.find((entry) => entry.type === 'codeContext')?.files;

  return Array.isArray(files) ? files.filter((file): file is string => typeof file === 'string') : undefined;
}

/** A path as shown in the reply: relative to the project folder, without a leading slash. */
export function relativeToProject(path: string, root: string): string {
  const inside = path.startsWith(root) ? path.slice(root.length) : path;

  return inside.replace(/^\/+/, '');
}

/** The hidden user message that resumes a build paused at its budget, tagged with the model like any prompt. */
export function continueBuildPrompt(model: string | undefined, providerName: string | undefined, text: string): string {
  return `[Model: ${model}]\n\n[Provider: ${providerName}]\n\n${text}`;
}
