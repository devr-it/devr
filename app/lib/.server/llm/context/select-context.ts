import {
  loadedContextFiles,
  parseBufferUpdate,
  pickIncludedFiles,
  selectablePaths,
  selectionSystemPrompt,
  selectionUserPrompt,
  updatedBuffer,
} from './context-buffer';
import { readContext, type ContextRequest } from './context-request';
import { createFilesContext } from '~/lib/.server/llm/inference/utils';
import type { FileMap } from '~/lib/common/file-tree';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('select-context');
export const getFilePaths = selectablePaths;

export async function selectContext(request: ContextRequest & { files: FileMap; summary: string }): Promise<FileMap> {
  const context = readContext(request);

  if (context.question === undefined) {
    throw new Error('The conversation has no user message to select context for.');
  }

  const files = request.files ?? {};
  const selectable = selectablePaths(files);
  const current = loadedContextFiles(files, context.paths);
  const alreadyLoaded = Object.keys(current);
  const instruction = selectionSystemPrompt(selectable, alreadyLoaded.length ? createFilesContext(current) : '');
  const reply = await context.ask(instruction, selectionUserPrompt(request.summary, context.question));
  const changes = parseBufferUpdate(reply);

  if (!changes) {
    throw new Error('The context selection reply did not follow the expected format.');
  }

  const picked = pickIncludedFiles({ files, selectable, alreadyLoaded, include: changes.include });

  for (const path of picked.unknown) {
    logger.error(`Selection named ${path}, which was not among the offered files.`);
  }

  const result = updatedBuffer(current, changes.exclude, picked.files);
  const count = Object.keys(result).length;

  if (!count) {
    throw new Error('Devr failed to select files');
  }

  logger.info(`Context files selected: ${count}`);

  return result;
}
