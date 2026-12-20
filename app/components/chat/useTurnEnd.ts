import type { UIMessage } from 'ai';
import { useEffect, useRef } from 'react';
import { checkpointSaveBody, type ChatMode } from './chat-request';
import { asChatMessage, SETTLE_AFTER_TURN_MS } from './chat-turns';
import { shouldContinueAfterToolResults } from './toolActivity';
import type { useQaStage } from './useQaStage';
import { createMessage, type AnyMessage } from '~/lib/common/messages/conversation';
import { AUTO_CONTINUE_FLAG } from '~/lib/common/planning/agentLoop';
import { chatId } from '~/lib/persistence/history/useChatHistory';
import { buildTiming } from '~/lib/runtime/execution/buildTiming';
import { appTest } from '~/lib/stores/app-test';
import { chatStore } from '~/lib/stores/conversation/chat';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { agentWroteFile, AUTO_CONTINUE_TEXT, awaitingTools, shouldAutoContinue } from '~/lib/team/auto-continue';
import type { BuildTimer, BuildTiming } from '~/lib/team/build-timing';
import { changesProject } from '~/lib/team/checkpoints';
import { parseTasks, readMemory } from '~/lib/team/project-memory';

const postJson = (url: string, body: string) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(
    () => undefined,
  );

/** Timing numbers only; outside team mode the server keeps nothing. */
const reportTiming = (timing: BuildTiming) => void postJson('/api/telemetry', JSON.stringify(timing));

interface TurnEndOptions {
  streaming: boolean;
  messages: UIMessage[];
  chatMode: ChatMode;
  agentMode: boolean;
  failed: () => boolean;
  timer: BuildTimer;
  qa: ReturnType<typeof useQaStage>;
  sendHidden: (message: UIMessage) => void;
  tag: (body: string) => string;
}

/**
 * What happens around a build turn. When one has really ended (no tool
 * results still on their way) an unfinished build carries on by itself, and
 * a finished one is tested and its timing reported. Also saves the app's dev
 * data with each checkpoint and times the first file and first preview.
 */
export function useTurnEnd(options: TurnEndOptions) {
  const { streaming, messages, chatMode, timer } = options;
  const latest = useRef(options);
  latest.current = options;

  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const awaitingEnd = useRef(false);
  const streamedBefore = useRef(false);
  const previewTimed = useRef(false);

  const decide = () => {
    const now = latest.current;
    const last = now.messages.at(-1);

    // Still answering, or tool results will trigger another round by themselves.
    if (
      now.streaming ||
      awaitingTools(last as AnyMessage) ||
      shouldContinueAfterToolResults({ messages: now.messages })
    ) {
      return;
    }

    awaitingEnd.current = false;

    const unfinished = shouldAutoContinue({
      messages: now.messages as AnyMessage[],
      chatMode: now.chatMode,
      agentMode: now.agentMode,
      aborted: chatStore.get().aborted,
      failed: now.failed(),
      openTasks: parseTasks(readMemory(workbenchStore.files.get())).filter((task) => !task.done).length,
    });

    if (unfinished) {
      const nudge = createMessage({
        role: 'user',
        text: now.tag(AUTO_CONTINUE_TEXT),
        flags: ['hidden', AUTO_CONTINUE_FLAG],
      });
      now.sendHidden(asChatMessage(nudge));

      return;
    }

    // Test after each build, and re-check after an automatic fix even when it changed nothing.
    void now.qa.afterTurn(Boolean(last && changesProject(last)));

    const timing = now.timer.finish(Date.now());

    if (timing) {
      reportTiming(timing);
    }
  };

  useEffect(() => {
    const began = streaming && !streamedBefore.current;
    const ended = !streaming && streamedBefore.current;
    streamedBefore.current = streaming;

    if (began) {
      appTest.set({ status: 'idle' });
      latest.current.qa.turnStarted();
      clearTimeout(settleTimer.current);
    }

    if (ended) {
      awaitingEnd.current = chatMode === 'build';
      buildTiming.streamEnded();
    }

    // Tool results keep arriving after the stream ends; every change restarts the wait.
    if (!streaming && awaitingEnd.current && chatMode === 'build') {
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(decide, SETTLE_AFTER_TURN_MS);
    }

    // A reply that changed the project keeps the app's dev data with its checkpoint.
    const reply = messages.at(-1);
    const project = chatId.get();

    if (ended && reply && project && changesProject(reply)) {
      void postJson('/api/checkpoints', checkpointSaveBody(project, reply.id));
    }
  }, [streaming, messages]);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  // The app shows in the preview for the first time during this request.
  useEffect(() => {
    return workbenchStore.previews.listen((list) => {
      if (!list.some((entry) => entry.ready)) {
        return;
      }

      if (timer.running && !previewTimed.current) {
        previewTimed.current = true;
        buildTiming.phase('preview-ready', 0);
      }

      timer.previewLive(Date.now());
    });
  }, []);

  // The first file the AI saves for this request.
  useEffect(() => {
    if (timer.running && !timer.hasFirstFile && agentWroteFile(messages as AnyMessage[])) {
      timer.fileWritten(Date.now());
    }
  }, [messages]);

  return {
    /** Stopping: whatever was pending for this turn is dropped. */
    drop() {
      clearTimeout(settleTimer.current);
      awaitingEnd.current = false;
    },
  };
}
