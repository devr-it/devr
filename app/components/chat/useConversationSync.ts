import { type UIMessage } from 'ai';
import { useRef, useEffect } from 'react';
import { toast as notify } from 'react-toastify';
import { chatId as openChatId } from '~/lib/persistence/useChatHistory';
import { chatStore as chatState } from '~/lib/stores/chat';
import { clearTerminalContext as dropTerminalContext } from '~/lib/stores/terminalContext';
import { workbenchStore as workbench } from '~/lib/stores/workbench';
import { shouldPreserveChatMessagesOnRefresh as isRereadOfLiveChat } from '~/utils/chatHistoryRefresh';
import { eventLogger } from '~/utils/logger';
import { type ProjectCommands } from '~/utils/projectCommands';
import { createSampler as throttled } from '~/utils/sampler';

type Messages = UIMessage[];
type Parse = (messages: Messages, streaming: boolean, allowCodeActions?: boolean) => void;
type Save = (messages: Messages, streaming?: boolean) => Promise<void>;

/** One parse-and-save pass over the conversation. */
interface SyncRound {
  list: Messages;
  storedCount: number;
  streaming: boolean;

  /** A project is being prepared (brief, starter): the turn is not over yet. */
  preparing: boolean;
  parse: Parse;
  save: Save;
  codeActions: boolean;
}

/** Parses and saves the conversation at most every 50 ms while a reply streams. */
const SYNC_EVERY_MS = 50;

const syncRound = throttled(({ list, storedCount, streaming, preparing, parse, save, codeActions }: SyncRound) => {
  parse(list, streaming, codeActions);

  // Nothing new since the chat was opened: nothing to save.
  if (list.length > storedCount) {
    save(list, streaming || preparing).catch((problem: { status?: number; message?: string }) => {
      // A save conflict (409) opens its own dialog.
      if (problem?.status === 409) {
        return;
      }

      notify.error(problem?.message);
    });
  }
}, SYNC_EVERY_MS);

interface ConversationSyncOptions {
  initialMessages: Messages;
  chatChanged: boolean;
  hasStored: boolean;
  restoredProject?: ProjectCommands;
  messages: Messages;
  currentCount: () => number;
  streaming: boolean;
  preparing: boolean;
  building: boolean;
  parse: Parse;
  forgetParsed: () => void;
  save: Save;

  /** Puts the loaded conversation on screen and resets per-chat view state. */
  show: (messages: Messages, started: boolean) => void;
  markStarted: () => void;
  stopStreaming: () => void;
}

/**
 * Keeps the live chat and the stored conversation in step: applies a
 * conversation when one is loaded, restarts a reopened project's dev server,
 * and parses and saves new messages as they stream.
 */
export function useConversationSync(options: ConversationSyncOptions) {
  const { initialMessages, chatChanged, hasStored, restoredProject } = options;
  const latest = useRef(options);
  latest.current = options;

  const applied = useRef(false);
  const restarted = useRef<ProjectCommands>(undefined);

  const restartProject = () => {
    const project = openChatId.get();
    const commands = restoredProject;

    if (!commands || !project || restarted.current === commands) {
      return;
    }

    restarted.current = commands;

    const startedFor = workbench.projectGeneration.get();

    const boot = async () => {
      try {
        await workbench.waitForExecutionQueue();

        const runtime = await import('~/lib/runtime/projectMcp');
        await runtime.startRestoredProject(commands, { generation: startedFor, chatId: project });
      } catch (failure) {
        // Opening another chat meanwhile makes a late failure irrelevant.
        const stillHere = workbench.projectGeneration.get() === startedFor && openChatId.get() === project;

        if (stillHere) {
          eventLogger.error('Failed to start the restored project', failure);
          notify.error('Could not start the restored project. See the terminal for details.');
        }
      }
    };

    void boot();
  };

  useEffect(() => {
    const now = latest.current;

    /*
     * Saving a new chat moves it to its own route and reads the same
     * messages back; keeping the live state there means that re-read can
     * never cut a fresh build short.
     */
    const storedCount = initialMessages.length;

    const rereadOfSameChat = isRereadOfLiveChat({
      chatChanged,
      currentMessageCount: now.currentCount(),
      storedMessageCount: storedCount,
      hasAppliedInitialMessages: applied.current,
    });

    if (rereadOfSameChat) {
      now.markStarted();
      return;
    }

    if (now.streaming) {
      now.stopStreaming();
    }

    now.show(initialMessages, hasStored);

    /*
     * The parser emits each artifact and action once per message id. Another
     * project needs it rewound; the same chat read again must not, or every
     * action would run a second time.
     */
    if (chatChanged) {
      now.forgetParsed();
    }

    now.parse(initialMessages, false);
    restartProject();
    applied.current ||= initialMessages.length > 0;
  }, [initialMessages, chatChanged, hasStored, restoredProject]);

  useEffect(() => {
    if (chatChanged) {
      dropTerminalContext();
    }
  }, [chatChanged]);

  const { messages, streaming, preparing, building } = options;

  useEffect(() => {
    const now = latest.current;
    syncRound({
      list: messages,
      storedCount: initialMessages.length,
      streaming,
      preparing,
      parse: now.parse,
      save: now.save,
      codeActions: building,
    });
  }, [messages, streaming, preparing, options.parse, building]);
}

/** Started-state shared with the rest of the app (the header, the sidebar). */
export function announceStarted(started: boolean) {
  chatState.setKey('started', started);
}
