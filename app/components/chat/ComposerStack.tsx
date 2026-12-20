import { useStore } from '@nanostores/react';
import type { ComponentProps } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import ChatAlert from './ChatAlert';
import LlmErrorAlert from './LLMApiAlert';
import { NextStepSuggestions } from './NextStepSuggestions';
import ProgressCompilation from './ProgressCompilation';
import { QaReportCard } from './QaReportCard';
import { TaskStrip } from './TaskStrip';
import { ToolApprovalTray } from './ToolApprovalTray';
import { VoiceMode } from './VoiceMode';
import type { ChatSession, ToolAnswer } from './chat-screen';
import { voiceStore } from '~/lib/stores/conversation/voice';

interface ComposerStackProps {
  session?: ChatSession;
  started: boolean;
  streaming: boolean;
  answerTool(answer: ToolAnswer): void;

  /** Sends a prompt that did not come from the composer (a suggestion, a fix request, voice). */
  sendText(text: string): void;
}

/** Wraps browser-only parts so the server render leaves their slot empty. */
const browserOnly = (render: ComponentProps<typeof ClientOnly>['children']) => <ClientOnly>{render}</ClientOnly>;

/** Error cards: the QA report, a failed action (with "fix it"), and a model error. */
function ProblemCards({ session, started, sendText }: Omit<ComposerStackProps, 'streaming' | 'answerTool'>) {
  const problems = session?.problems;

  return (
    <div className="flex flex-col gap-2">
      {started ? <QaReportCard /> : null}
      {problems?.action ? (
        <ChatAlert
          alert={problems.action}
          autoNote={problems.autoNote}
          clearAlert={() => problems.clearAction()}
          postMessage={(request) => {
            sendText(request);
            problems.clearAction();
          }}
        />
      ) : null}
      {problems?.llm ? <LlmErrorAlert alert={problems.llm} clearAlert={() => problems.clearLlm()} /> : null}
    </div>
  );
}

/**
 * Everything stacked above the prompt once a chat is under way: problem cards,
 * the build's task list, tool approvals, progress, suggested next steps and the
 * voice-mode panel.
 */
export function ComposerStack(props: ComposerStackProps) {
  const { session, started, streaming, answerTool, sendText } = props;
  const voiceOn = useStore(voiceStore).active;
  const messages = session?.messages;
  const provider = session?.models.provider;

  return (
    <>
      <ProblemCards session={session} started={started} sendText={sendText} />
      {started && browserOnly(() => <TaskStrip isStreaming={streaming} messages={messages} />)}
      {session?.modes.chat === 'build' && <ToolApprovalTray messages={messages} addToolOutput={answerTool} />}
      {session?.progress && <ProgressCompilation data={session.progress} />}
      {started &&
        messages &&
        provider &&
        browserOnly(() => (
          <NextStepSuggestions
            messages={messages}
            isStreaming={streaming}
            model={session.models.model ?? ''}
            provider={provider}
            onPick={sendText}
          />
        ))}
      {voiceOn && browserOnly(() => <VoiceMode isStreaming={streaming} messages={messages} onSend={sendText} />)}
    </>
  );
}
