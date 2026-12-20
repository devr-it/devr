import ignore from 'ignore';
import { IGNORE_PATTERNS, type FileMap } from '~/lib/.server/llm/inference/constants';

/*
 * Pure helpers for context selection: which project paths the side model may
 * pick from, the prompt it is given, and reading its answer back.
 *
 * The side model answers with
 *
 *   <updateContextBuffer>
 *     <includeFile path="src/App.tsx"/>
 *     <excludeFile path="src/old.ts"/>
 *   </updateContextBuffer>
 */

export const PROJECT_ROOT = '/home/project/';

/** Most files the side model is asked to keep in the buffer at once. */
export const CONTEXT_BUFFER_SLOTS = 5;

const ignored = ignore().add(IGNORE_PATTERNS);

/** `path` relative to the project root (unchanged when it is already relative). */
export function toProjectRelative(path: string): string {
  return path.startsWith(PROJECT_ROOT) ? path.slice(PROJECT_ROOT.length) : path;
}

/** `path` as an absolute project path. */
export function toProjectAbsolute(path: string): string {
  return path.startsWith(PROJECT_ROOT) ? path : `${PROJECT_ROOT}${path}`;
}

/** File-map keys minus build output, dependencies, lock files and editor clutter. */
export function selectablePaths(files: FileMap): string[] {
  return Object.keys(files).filter((path) => {
    const relative = toProjectRelative(path);
    return relative !== '' && !ignored.ignores(relative);
  });
}

/** Files the previous turn already loaded, keyed by relative path. */
export function loadedContextFiles(files: FileMap, loadedPaths: readonly string[]): FileMap {
  const wanted = new Set(loadedPaths);
  const loaded: FileMap = {};

  for (const [path, entry] of Object.entries(files)) {
    const relative = toProjectRelative(path);

    if (wanted.has(relative)) {
      loaded[relative] = entry;
    }
  }

  return loaded;
}

export interface BufferUpdate {
  include: string[];
  exclude: string[];
}

function pathsOf(tag: 'includeFile' | 'excludeFile', body: string): string[] {
  return [...body.matchAll(new RegExp(`<${tag}\\s+path="([^"]*)"`, 'g'))].map((match) => match[1]);
}

/** Reads the side model's answer; null when it holds no `<updateContextBuffer>` block. */
export function parseBufferUpdate(answer: string): BufferUpdate | null {
  const block = /<updateContextBuffer>([\s\S]*?)<\/updateContextBuffer>/.exec(answer);

  if (!block) {
    return null;
  }

  return { include: pathsOf('includeFile', block[1]), exclude: pathsOf('excludeFile', block[1]) };
}

export interface PickedFiles {
  /** Newly chosen files, keyed by the path as the model wrote it. */
  files: FileMap;

  /** Paths the model named that are not selectable project files. */
  unknown: string[];
}

/**
 * The files the model asked to include that are real, selectable and not
 * already loaded. Anything outside the offered list is ignored, so the model
 * can never pull in a file it was not shown.
 */
export function pickIncludedFiles(input: {
  include: readonly string[];
  files: FileMap;
  selectable: readonly string[];
  alreadyLoaded: readonly string[];
}): PickedFiles {
  const offered = new Set(input.selectable);
  const loaded = new Set(input.alreadyLoaded);
  const picked: FileMap = {};
  const unknown: string[] = [];

  for (const path of input.include) {
    const absolute = toProjectAbsolute(path);

    if (!offered.has(absolute)) {
      unknown.push(path);
      continue;
    }

    if (!loaded.has(toProjectRelative(path))) {
      picked[path] = input.files[absolute];
    }
  }

  return { files: picked, unknown };
}

/**
 * The buffer after the model's update: the files already loaded that it did
 * not exclude, plus the ones it newly picked.
 */
export function updatedBuffer(loaded: FileMap, exclude: readonly string[], picked: FileMap): FileMap {
  const excluded = new Set(exclude.map(toProjectRelative));
  const kept = Object.entries(loaded).filter(([path]) => !excluded.has(path));

  return { ...Object.fromEntries(kept), ...picked };
}

export function selectionSystemPrompt(paths: readonly string[], bufferText: string): string {
  return [
    'You are a software engineer choosing which project files to read for the next task.',
    '',
    'Project files you may choose from:',
    '---',
    paths.map((path) => `- ${path}`).join('\n'),
    '---',
    '',
    'Files already in the context buffer:',
    '---',
    bufferText,
    '---',
    '',
    'Answer with exactly this block and nothing else:',
    '<updateContextBuffer>',
    '    <includeFile path="path/to/file"/>',
    '    <excludeFile path="path/to/file"/>',
    '</updateContextBuffer>',
    '',
    'Rules:',
    '- Use any number of includeFile and excludeFile lines, or none if nothing should change.',
    '- Only name files from the list above.',
    '- Do not include a file that is already in the buffer.',
  ].join('\n');
}

export function selectionUserPrompt(summary: string, question: string): string {
  return [
    `Summary of the conversation so far: ${summary}`,
    '',
    `The user's latest request: ${question}`,
    '',
    'Update the context buffer with the files this request needs.',
    '- The buffer is expensive: add only files that are truly needed.',
    `- At most ${CONTEXT_BUFFER_SLOTS} files fit in the buffer; exclude files that are no longer needed to make room.`,
    '- Only name files from the list you were given.',
    '- If nothing needs to change, answer with an empty updateContextBuffer block.',
  ].join('\n');
}
