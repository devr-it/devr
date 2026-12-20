import type * as aiSdk from 'ai';
import type { ReportProgress } from './progress';
import type { UsageTally } from './usage-tally';
import * as summarizer from '~/lib/.server/llm/context/create-summary';
import * as picker from '~/lib/.server/llm/context/select-context';
import type { SpendMeter } from '~/lib/.server/llm/inference/spend-meter';
import type * as llmConstants from '~/lib/common/file-tree';
import * as migration from '~/lib/common/messages/conversation';
import type * as contextTypes from '~/types/context';
import type * as modelTypes from '~/types/model';
import * as appConstants from '~/utils/constants';

/*
 * Context narrowing. Ahead of the main model call a small side model writes a
 * running summary of the chat and chooses which project files matter for this
 * turn; the main prompt then gets those files and the summary in place of the
 * full history.
 */

type Files = llmConstants.FileMap;
type Message = aiSdk.UIMessage;

const IMPORTED_FILES_ARTIFACT = /<devrArtifact\b[^>]*\bid=["']imported-files["']/i;

/** An imported template's files travel whole, so chats that contain one skip narrowing. */
export function hasImportedTemplate(messages: readonly Message[]): boolean {
  for (const message of messages) {
    if (message.role === 'assistant' && IMPORTED_FILES_ARTIFACT.test(migration.getMessageText(message))) {
      return true;
    }
  }

  return false;
}

/** File paths relative to the work directory, the way the chat displays them. */
export function shownPaths(files: Files): string[] {
  const root = appConstants.WORK_DIR;
  return Object.keys(files).map((path) => (path.startsWith(root) ? path.replace(root, '') : path));
}

export interface ContextStepInput {
  messages: Message[];
  files: Files;
  env?: Env;
  apiKeys: Record<string, string>;
  providerSettings: Record<string, modelTypes.IProviderSetting>;
  promptId?: string;
  contextOptimization?: boolean;

  /** Cheaper model for side tasks, when the main model's provider offers one. */
  sideModel?: string;
  meter: SpendMeter;
  tally: UsageTally;
  writer: Pick<aiSdk.UIMessageStreamWriter, 'write'>;
  progress: ReportProgress;
}

export interface NarrowedContext {
  summary: string;
  contextFiles: Files;
}

export async function narrowContext(input: ContextStepInput): Promise<NarrowedContext> {
  const { meter, tally, writer, progress, sideModel } = input;

  /** Bills a side call's usage to the meter and the per-request tally. */
  const billTo = (task: 'summary' | 'context') => (result: { usage?: aiSdk.LanguageModelUsage }) => {
    if (!result.usage) {
      return;
    }

    meter.add(task, result.usage, { model: sideModel });
    tally.add(result.usage);
  };

  const sideCall = {
    env: input.env,
    apiKeys: input.apiKeys,
    providerSettings: input.providerSettings,
    promptId: input.promptId,
    contextOptimization: input.contextOptimization,
    model: sideModel,
  };

  progress('summary', 'in-progress', 'Analysing Request');

  const summary = await summarizer.createSummary({
    ...sideCall,
    messages: input.messages.slice(),
    onFinish: billTo('summary'),
  });

  const latestId = input.messages.at(-1)?.id;

  progress('summary', 'complete', 'Analysis Complete');
  writer.write({ type: 'data-chatSummary', data: { summary, chatId: latestId } as contextTypes.ContextAnnotation });

  progress('context', 'in-progress', 'Determining Files to Read');

  const contextFiles = await picker.selectContext({
    ...sideCall,
    messages: input.messages.slice(),
    files: input.files,
    summary,
    onFinish: billTo('context'),
  });

  const visible = shownPaths(contextFiles);

  writer.write({ type: 'data-codeContext', data: { files: visible } as contextTypes.ContextAnnotation });
  progress('context', 'complete', 'Code Files Selected');

  return { summary, contextFiles };
}
