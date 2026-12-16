import { generateText as askModel } from 'ai';
import type { UIMessage } from 'ai';
import type { FileMap } from './constants';
import {
  loadedContextFiles,
  parseBufferUpdate,
  pickIncludedFiles,
  selectablePaths,
  selectionSystemPrompt,
  selectionUserPrompt,
  updatedBuffer,
} from './context-buffer';
import * as conversation from './context-messages';
import { createFilesContext as renderFiles, extractCurrentContext as previousContext } from './utils';
import { languageModel } from '~/lib/.server/models';
import { getFirstTextPart as firstText } from '~/lib/persistence/messageMigration';
import type { IProviderSetting as ProviderSetting } from '~/types/model';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('select-context');

type ModelReply = Awaited<ReturnType<typeof askModel>>;

interface SelectContextInput {
  messages: Array<UIMessage>;
  env?: Env;
  apiKeys?: { [provider: string]: string };
  files: FileMap;
  providerSettings?: { [provider: string]: ProviderSetting };
  promptId?: string;
  contextOptimization?: boolean;
  summary: string;
  onFinish?: (reply: ModelReply) => void;

  /** Overrides the model from the message markers (Auto uses its fast model here). */
  model?: string;
}

/*
 * Context optimization, step two: a side model looks at the project's file
 * list, the files the previous turn loaded and the user's latest request, and
 * updates that selection (adds files, drops ones no longer needed). Only files
 * from the offered list are ever returned.
 */
export async function selectContext(props: SelectContextInput): Promise<FileMap> {
  const { env: serverEnv, apiKeys, providerSettings, onFinish } = props;
  const files = props.files ?? {};

  const prepared = conversation.prepareContextMessages(props.messages);
  const modelName = props.model ?? prepared.currentModel;
  const lookup = { serverEnv, apiKeys, providerSettings };
  const provider = await conversation.resolveContextProvider(prepared.currentProvider, modelName, lookup, log);

  const latestRequest = prepared.processedMessages.findLast(({ role }) => role === 'user');

  if (latestRequest === undefined) {
    throw new Error('The conversation has no user message to select context for.');
  }

  /*
   * Read the previous selection from the messages as they arrived: preparing
   * them rebuilds assistant replies as plain text, which drops their data parts.
   */
  const { codeContext } = previousContext(props.messages);
  const loadedPaths = codeContext?.type === 'codeContext' ? codeContext.files : [];
  const loaded = loadedContextFiles(files, loadedPaths);
  const alreadyLoaded = Object.keys(loaded);
  const selectable = selectablePaths(files);

  const answer = await askModel({
    system: selectionSystemPrompt(selectable, alreadyLoaded.length > 0 ? renderFiles(loaded) : ''),
    prompt: selectionUserPrompt(props.summary, firstText(latestRequest)),
    model: languageModel(provider.name, modelName, lookup),
    reasoning: 'none',
  });

  const update = parseBufferUpdate(answer.text);

  if (!update) {
    throw new Error('The context selection reply did not follow the expected format.');
  }

  const picked = pickIncludedFiles({ include: update.include, files, selectable, alreadyLoaded });

  picked.unknown.forEach((path) => log.error(`Selection named ${path}, which was not among the offered files.`));

  onFinish?.(answer);

  // The earlier selection stays unless the model excluded it; an empty update keeps it as is.
  const selected = updatedBuffer(loaded, update.exclude, picked.files);
  const count = Object.keys(selected).length;
  log.info(`Context files selected: ${count}`);

  if (count === 0) {
    throw new Error('Devr failed to select files');
  }

  return selected;
}

/** Project paths the side model may choose from (ignores dependencies, build output, lock files). */
export const getFilePaths = (files: FileMap) => selectablePaths(files);
