import createIgnore from 'ignore';
import { IGNORE_PATTERNS as SKIPPED, type FileMap } from './constants';
import * as format from '~/lib/persistence/messageMigration';
import type { AnyMessage } from '~/lib/persistence/messageMigration';
import type { ContextAnnotation as Note } from '~/types/context';
import * as defaults from '~/utils/constants';

const { MODEL_REGEX, PROVIDER_REGEX } = defaults;

/*
 * Small helpers the chat server uses to read messages and to show project
 * files to the model.
 */

const PROJECT_ROOT = '/home/project/';

type Part = Record<string, unknown>;

const isTextPart = (part: Part | undefined): part is Part & { type: 'text'; text: string } =>
  part?.type === 'text' && typeof part.text === 'string';

const withoutMarkers = (text: string) => text.replace(MODEL_REGEX, '').replace(PROVIDER_REGEX, '');

/**
 * The model and service a message asks for, read from the `[Model: …]` and
 * `[Provider: …]` markers at the start of its first text, and the message's
 * text with those markers removed. Only the first text part is read for the
 * markers: the provider marker is not anchored, so later parts could match it.
 */
export function extractPropertiesFromMessage(message: AnyMessage): {
  model: string;
  provider: string;
  content: string;
  parts?: Array<Part>;
} {
  const firstText = format.getFirstTextPart(message);
  const model = MODEL_REGEX.exec(firstText)?.[1] ?? defaults.DEFAULT_MODEL;
  const provider = PROVIDER_REGEX.exec(firstText)?.[1] ?? defaults.DEFAULT_PROVIDER.name;
  const parts = format.getMessageParts(message);

  if (!parts) {
    return { model, provider, content: withoutMarkers(firstText) };
  }

  // Non-text parts (images, files) are kept as they are; text parts lose their markers.
  const cleaned = parts.map((part) => (isTextPart(part) ? { ...part, text: withoutMarkers(part.text) } : part));

  let content = '';

  for (const part of cleaned) {
    content += isTextPart(part) ? part.text : '';
  }

  return { model, provider, content, parts: cleaned };
}

/** Replaces the body of every file action with "...", so old file contents don't fill the context. */
export function simplifyDevrActions(input: string): string {
  return input.replace(
    /(<devrAction[^>]*type="file"[^>]*>)[\s\S]*?(<\/devrAction>)/g,
    (_match, open: string, close: string) => `${open}\n          ...\n        ${close}`,
  );
}

/** A path inside the project, relative to its root; anything else is returned without its leading slashes. */
function projectRelative(path: string) {
  return path.startsWith(PROJECT_ROOT) ? path.slice(PROJECT_ROOT.length) : path.replace(/^\/+/, '');
}

/**
 * The project's files as one code-content artifact for the model, leaving out
 * folders, dependencies, build output and other ignored paths. Paths are
 * absolute unless `useRelativePath` asks for project-relative ones.
 */
export function createFilesContext(files: FileMap, useRelativePath = false) {
  // The ignore matcher only accepts relative paths; it throws on absolute ones.
  const ignored = createIgnore().add(SKIPPED);

  const actions = Object.entries(files).flatMap(([path, entry]) => {
    const relative = projectRelative(path);

    if (!entry || entry.type !== 'file' || !relative || ignored.ignores(relative)) {
      return [];
    }

    const shownPath = useRelativePath ? relative : path;

    return [`<devrAction type="file" filePath="${shownPath}">${entry.content}</devrAction>`];
  });

  return `<devrArtifact id="code-content" title="Code Content" >\n${actions.join('\n')}\n</devrArtifact>`;
}

/**
 * The chat summary and code context recorded on the newest assistant
 * message. Each kind is read independently: the first of each kind wins, and
 * one kind appearing first never hides the other.
 */
type LooseMessage = { role?: string; parts?: unknown; content?: unknown; annotations?: unknown };

export function extractCurrentContext(messages: Array<LooseMessage>): { summary?: Note; codeContext?: Note } {
  const newestReply = messages.findLast((entry) => entry.role === 'assistant');
  const found: { summary?: Note; codeContext?: Note } = { summary: undefined, codeContext: undefined };

  for (const note of newestReply ? format.getMessageAnnotations(newestReply) : []) {
    const slot = note.type === 'chatSummary' ? 'summary' : note.type === 'codeContext' ? 'codeContext' : null;

    if (slot && !found[slot]) {
      found[slot] = note as Note;
    }
  }

  return found;
}
