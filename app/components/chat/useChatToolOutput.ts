import type { UseChatHelpers } from '@ai-sdk/react';
import type { UIMessage } from 'ai';
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import {
  type McpToolResult,
  NO_INPUT_OUTPUT,
  PROJECT_CHANGED_OUTPUT,
  asToolArguments,
  errorOutput,
  isProjectTool,
  routeToolAnswer,
  timingNote,
  toolOutputFromMcp,
} from './project-tool-output';
import * as parts from '~/lib/common/messages/conversation';
import { isServerAgentTool } from '~/lib/common/planning/agentLoop';
import { chatId as currentChatId } from '~/lib/persistence/history/useChatHistory';
import { buildTiming } from '~/lib/runtime/execution/buildTiming';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { type ProjectCallContext, callTarget } from '~/utils/projectCallContext';

export { isProjectTool };

type ToolAnswer = { tool: string; toolCallId: string; output: unknown };
type Messages = UIMessage[];
type AddToolOutput = UseChatHelpers<UIMessage>['addToolOutput'];

/** The project the person is looking at right now. */
const liveContext = (): ProjectCallContext => ({
  generation: workbench.projectGeneration.get(),
  chatId: currentChatId.get(),
});

/** The arguments the model sent with a given call, searched across the whole conversation. */
function argumentsOf(history: Messages, callId: string): unknown {
  for (const entry of history) {
    const match = (parts.getMessageParts(entry) ?? []).find(
      (part) => parts.isToolCallPart(part) && parts.getToolCallId(part) === callId,
    );

    if (match) {
      return parts.getToolInput(match);
    }
  }

  return undefined;
}

/*
 * Handles every tool answer coming from the chat UI. Project tools (files and
 * commands inside the person's project) are carried out here in the browser
 * after approval, and only against the project the call was issued for. Other
 * answers are handed to the chat untouched.
 */
export function useChatToolOutput(
  messages: Messages,
  messagesRef: RefObject<Messages>,
  addToolOutput: AddToolOutput,
  chatChanged: boolean,
) {
  const inFlight = useRef(new Map<string, AbortController>());
  const issuedIn = useRef(new Map<string, ProjectCallContext>());

  // A different project means calls running for the previous one are stopped.
  useEffect(() => {
    const abortEverything = () => {
      for (const controller of inFlight.current.values()) {
        controller.abort();
      }

      inFlight.current.clear();
    };

    const stopListening = workbench.projectGeneration.listen(abortEverything);

    return () => {
      stopListening();
      abortEverything();
    };
  }, []);

  // The first time a project call shows up, note which project it belongs to.
  const seenAt = liveContext();

  messages.forEach((entry) => {
    (parts.getMessageParts(entry) ?? []).forEach((part) => {
      const id = parts.getToolCallId(part);
      const tool = parts.getToolName(part);

      if (id && tool && isProjectTool(tool) && !issuedIn.current.has(id)) {
        issuedIn.current.set(id, { ...seenAt });
      }
    });
  });

  const runProjectTool = useCallback(
    (tool: string, toolCallId: string) => {
      const reply = (output: unknown) => addToolOutput({ tool, toolCallId, output });
      const args = asToolArguments(argumentsOf(messagesRef.current ?? [], toolCallId));

      if (!args) {
        reply(NO_INPUT_OUTPUT);
        return;
      }

      const issued = issuedIn.current.get(toolCallId);
      const target = callTarget({ issued, live: liveContext(), switchedChat: chatChanged });

      if (issued && !target) {
        reply(PROJECT_CHANGED_OUTPUT);
        return;
      }

      const stopper = new AbortController();
      const cancelled = () => stopper.signal.aborted;

      inFlight.current.set(toolCallId, stopper);
      buildTiming.toolStarted(toolCallId, tool, timingNote(tool, args));

      const execute = async () => {
        try {
          const mcp = await import('~/lib/runtime/tools/browser-tools');
          stopper.signal.throwIfAborted();

          const outcome = await mcp.callProjectMcpTool(tool, args, {
            signal: stopper.signal,
            generation: target?.generation,
            chatId: target?.chatId,
          });

          if (cancelled()) {
            return;
          }

          const result = outcome as unknown as McpToolResult;
          buildTiming.toolFinished(toolCallId, !result.isError, result.structuredContent);
          reply(toolOutputFromMcp(result));
        } catch (failure: unknown) {
          if (cancelled()) {
            return;
          }

          buildTiming.toolFinished(toolCallId, false);
          reply(errorOutput(failure));
        } finally {
          if (inFlight.current.get(toolCallId) === stopper) {
            inFlight.current.delete(toolCallId);
          }
        }
      };

      void execute();
    },
    [messagesRef, chatChanged, addToolOutput],
  );

  return useCallback(
    (answer: ToolAnswer) => {
      const { tool, toolCallId, output } = answer;

      const route = routeToolAnswer({
        tool,
        output,
        serverTool: isServerAgentTool(tool),
        alreadyRunning: inFlight.current.has(toolCallId),
      });

      if (route.kind === 'forward') {
        addToolOutput(answer);
      } else if (route.kind === 'reply') {
        addToolOutput({ tool, toolCallId, output: route.output });
      } else if (route.kind === 'run') {
        runProjectTool(tool, toolCallId);
      }
    },
    [runProjectTool, addToolOutput],
  );
}
