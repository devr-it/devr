import type { UIMessage } from 'ai';
import { useEffect, useRef } from 'react';
import { toast } from 'react-toastify';
import { asChatMessage, includesTag, STARTER_FILES_TAG, STARTER_SETUP_TAG, starterFallbackNotice } from './chat-turns';
import { createMessage, getMessageText } from '~/lib/common/messages/conversation';
import { STARTER_BUILD_FLAG } from '~/lib/common/planning/starterBuild';
import { buildBriefStore } from '~/lib/stores/conversation/build-brief';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import type { BriefStack } from '~/lib/team/brief';
import { getTemplates, selectStarterTemplate } from '~/utils/selectStarterTemplate';

type PickerInput = Parameters<typeof selectStarterTemplate>[0];

/** The live conversation, and the one the chat was opened with. */
type Conversations = Record<'messages' | 'initialMessages', UIMessage[]>;

interface StarterFlowOptions extends Required<Pick<PickerInput, 'model' | 'provider'>>, Conversations {
  building: boolean;
  parse(messages: UIMessage[], streaming: boolean, allowCodeActions?: boolean): void;
  send(message: UIMessage): Promise<void>;
  onFailure(failure: unknown): void;
  onSettled(): void;
}

interface StarterRequest {
  text: string;
  stack?: BriefStack;
  title?: (suggested?: string) => string | undefined;
  quiet?: boolean;
}

/** Resolves once every queued file write in the workbench has finished. */
const filesSettled = () => workbenchStore.waitForFileActions();

function setupMessageIn(history: UIMessage[]) {
  return history.find((entry) => getMessageText(entry).includes(STARTER_SETUP_TAG));
}

/**
 * Starting a project from a starter: its files are imported as an assistant
 * message first, and the person's request follows as a hidden message once
 * those files are written (installing and starting stay queued meanwhile).
 */
export function useStarterFlow(options: StarterFlowOptions) {
  const current = useRef(options);
  current.current = options;

  const waiting = useRef<UIMessage | null>(null);
  const replayedSetups = useRef(new Set<string>());

  const { messages: history, initialMessages: opened, building, parse } = options;

  // Once the starter's files appear in the chat, write them and send the held request.
  useEffect(() => {
    const held = waiting.current;

    if (held === null || !includesTag(history, STARTER_FILES_TAG)) {
      return;
    }

    waiting.current = null;

    void (async () => {
      const hooks = current.current;

      try {
        parse(history, false, building);
        await filesSettled();
        await hooks.send(held);
      } catch (failure) {
        hooks.onFailure(failure);
      } finally {
        hooks.onSettled();
      }
    })();
  }, [history, building]);

  // Reopening a starter chat replays its setup steps once the files are back.
  useEffect(() => {
    const setupId = setupMessageIn(opened)?.id;
    const seen = replayedSetups.current;

    if (!setupId || seen.has(setupId) || !includesTag(opened, STARTER_FILES_TAG)) {
      return undefined;
    }

    let cancelled = false;

    void filesSettled().then(() => {
      if (!cancelled && !seen.has(setupId)) {
        seen.add(setupId);
        parse(opened, false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [opened, parse]);

  /** Picks and fetches a starter for the request; null means build from scratch. */
  async function pick(request: StarterRequest) {
    const { model, provider } = current.current;

    const chosen = await selectStarterTemplate({
      message: request.text,
      stack: request.stack,
      chosenStack: buildBriefStore.get().stack,
      model,
      provider,
    });

    if (chosen.template === 'blank') {
      return null;
    }

    try {
      return await getTemplates(chosen.template, request.title?.(chosen.title));
    } catch (failure) {
      if (!request.quiet) {
        toast.warning(starterFallbackNotice((failure as Error)?.message));
      }

      return null;
    }
  }

  /** Holds the hidden follow-up request until the starter's files land. */
  function queue(text: string) {
    const hidden = createMessage({ role: 'user', text, flags: ['hidden', STARTER_BUILD_FLAG] });
    waiting.current = asChatMessage(hidden);
  }

  return { pick, queue };
}
