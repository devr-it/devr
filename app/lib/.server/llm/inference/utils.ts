import ignore from 'ignore';
import { IGNORE_PATTERNS } from './constants';
import type { FileMap } from '~/lib/common/file-tree';
import {
  getFirstTextPart,
  getMessageParts,
  getMessageAnnotations,
  type AnyMessage,
} from '~/lib/common/messages/conversation';
import type { ContextAnnotation } from '~/types/context';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, MODEL_REGEX, PROVIDER_REGEX } from '~/utils/constants';

const clean = (text: string) => text.replace(MODEL_REGEX, '').replace(PROVIDER_REGEX, '');

export function extractPropertiesFromMessage(message: AnyMessage) {
  const header = getFirstTextPart(message);

  const choice = {
    model: header.match(MODEL_REGEX)?.[1] ?? DEFAULT_MODEL,
    provider: header.match(PROVIDER_REGEX)?.[1] ?? DEFAULT_PROVIDER.name,
  };

  const raw = getMessageParts(message);

  if (!raw) {
    return { ...choice, content: clean(header), parts: undefined };
  }

  const text: string[] = [];

  const parts = raw.map((part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string') {
      return part;
    }

    const value = clean(part.text);
    text.push(value);

    return { ...part, text: value };
  });

  return { ...choice, content: text.join(''), parts };
}

export function simplifyDevrActions(input: string) {
  return input.replace(/(<devrAction\b[^>]*>)[\s\S]*?<\/devrAction>/g, (original, opening: string) =>
    /\stype\s*=\s*["']file["']/.test(opening) ? opening + '\n          ...\n        </devrAction>' : original,
  );
}

const ignored = ignore().add(IGNORE_PATTERNS);

export function createFilesContext(files: FileMap, useRelativePath = false) {
  const rendered: string[] = [];

  for (const [key, file] of Object.entries(files)) {
    if (file?.type !== 'file') {
      continue;
    }

    const path = key.replace(/^\/home\/project\//, '').replace(/^\/+/, '');

    if (!path || path.split('/').includes('..') || ignored.ignores(path)) {
      continue;
    }

    const name = (useRelativePath ? path : key)
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;');
    rendered.push(`<devrAction type="file" filePath="${name}">${file.content}</devrAction>`);
  }

  return ['<devrArtifact id="code-content" title="Code Content" >', rendered.join('\n'), '</devrArtifact>'].join('\n');
}

export function extractCurrentContext(messages: readonly AnyMessage[]): {
  summary?: ContextAnnotation;
  codeContext?: ContextAnnotation;
} {
  const last = messages.findLast(({ role }) => role === 'assistant');
  const annotations = last ? getMessageAnnotations(last) : [];
  const first = (kind: string) => annotations.find(({ type }) => type === kind) as ContextAnnotation | undefined;

  return { summary: first('chatSummary'), codeContext: first('codeContext') };
}
