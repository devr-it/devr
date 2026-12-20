import { useStore } from '@nanostores/react';
import { Provider as TooltipProvider } from '@radix-ui/react-tooltip';
import { forwardRef, useCallback, useEffect, useRef, useState, type ClipboardEvent, type UIEvent } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import styles from './BaseChat.module.scss';
import { ChatBox } from './ChatBox';
import { ChatIntro, ChatStartOptions } from './ChatLanding';
import { ComposerStack } from './ComposerStack';
import { JumpToLatest } from './JumpToLatest';
import { ViewOnlyNotice } from './ViewOnlyNotice';
import { useWorkbenchSide, WorkbenchPane } from './WorkbenchSide';
import type { ChatSession, ComposerSession, ToolAnswer } from './chat-screen';
import { composerCap, COMPOSER_MIN_PX } from './chat-turns';
import { chooseFiles, clipboardImages, promptFromEvent, SEND_PROMPT_EVENT } from './composer-intake';
import { addImages, takeFiles, type ImageAttachments } from './image-intake';
import { loadTranscript, transcriptModule } from './load-transcript';
import { useModelCatalog } from './useModelCatalog';
import { useSpeechInput } from './useSpeechInput';
import { Menu } from '~/components/sidebar/Menu.client';
import { StickToBottom } from '~/lib/hooks';
import { useCanEdit, useProjectOwnerName } from '~/lib/hooks/useCanEdit';
import { DOCUMENT_ACCEPT } from '~/lib/stores/conversation/chat-documents';
import { expoUrlAtom } from '~/lib/stores/preview/qrCodeStore';
import { classNames } from '~/utils/classNames';

/** Stand-in event for sends that start outside the DOM (cards, suggestions, voice, page events). */
const NO_EVENT = {} as UIEvent;

function noLiveChat(_answer: ToolAnswer): never {
  throw new Error('Tool answers need a live chat; this screen has none.');
}

/** Viewers answer nothing: waiting tool calls belong to whoever is building. */
const viewerAnswers = (_answer: ToolAnswer) => undefined;

/** The composer's pictures in the shape the image helpers take. */
function picturesOf(composer: ComposerSession | undefined): ImageAttachments {
  return {
    uploadedFiles: composer?.files ?? [],
    imageDataList: composer?.images ?? [],
    setUploadedFiles: composer?.setFiles,
    setImageDataList: composer?.setImages,
  };
}

/** Types an example into the composer, then puts the caret at its end and brings the box into view. */
function typeExample(composer: ComposerSession, prompt: string) {
  composer.type(prompt);

  window.requestAnimationFrame(() => {
    const field = composer.field.current;

    if (!field) {
      return;
    }

    field.focus();
    field.setSelectionRange(prompt.length, prompt.length);
    field.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

/*
 * Layout switches: whether the chat column and the sidebar show, whether the
 * first message has gone, and `isSavedChat` when the chat was opened from
 * storage rather than started here. `session` is absent for the server
 * fallback, which is a read-only landing page.
 */
export type BaseChatProps = Partial<Record<'showChat' | 'showSidebar' | 'chatStarted' | 'isSavedChat', boolean>> & {
  session?: ChatSession;
};

/**
 * The chat page's layout. Before the first message: intro, composer and the
 * ways to start. After it: the transcript, the composer pinned underneath,
 * and the workbench beside them. It keeps only view state (model list,
 * dictation, QR code); everything about sending lives in the live chat.
 */
export const BaseChat = forwardRef<HTMLDivElement, BaseChatProps>((layout, ref) => {
  const { session } = layout;
  const visible = layout.showChat ?? true;
  const started = layout.chatStarted ?? false;
  const reopened = layout.isSavedChat ?? false;

  const streaming = session?.streaming ?? false;
  const composer = session?.composer;
  const answerTool = session?.answerTool ?? noLiveChat;

  const expoLink = useStore(expoUrlAtom);
  const transcript = useStore(transcriptModule);

  const [modelPanelFolded, setModelPanelFolded] = useState(true);
  const [qrOpen, setQrOpen] = useState(false);

  const catalog = useModelCatalog(session?.models.providers);
  const dictation = useSpeechInput((heard) => composer?.type(heard));

  const workbench = useWorkbenchSide({ started, visible, reopened });
  const canEdit = useCanEdit();
  const ownerName = useProjectOwnerName();

  useEffect(() => {
    if (!started) {
      return;
    }

    loadTranscript().catch((failure) => console.error('Failed to load chat transcript', failure));
  }, [started]);

  // A new Expo link opens the QR code dialog.
  useEffect(() => {
    if (expoLink) {
      setQrOpen(true);
    }
  }, [expoLink]);

  useEffect(() => {
    session?.onStreamingChange?.(streaming);
  }, [streaming, session?.onStreamingChange]);

  const sendFromScreen = useCallback(
    (event: UIEvent, text?: string) => {
      if (!session) {
        return;
      }

      session.send(event, text);
      composer?.setElement(null);

      // Stop dictation so a late result cannot refill the emptied composer.
      dictation.cancelListening();
    },
    [session?.send, composer?.setElement, dictation.cancelListening],
  );

  const sendText = (text: string) => sendFromScreen(NO_EVENT, text);

  // Other parts of the page post prompts as DOM events; the listener always uses the newest send function.
  const sendRef = useRef(sendFromScreen);
  sendRef.current = sendFromScreen;

  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useEffect(() => {
    const listener = (event: Event) => {
      const prompt = promptFromEvent(event);

      if (prompt && canEditRef.current) {
        sendRef.current(NO_EVENT, prompt);
      }
    };

    document.addEventListener(SEND_PROMPT_EVENT, listener);

    return () => document.removeEventListener(SEND_PROMPT_EVENT, listener);
  }, []);

  const pictures = picturesOf(composer);

  // Only pasted pictures are taken over; text pastes as usual.
  const pastePictures = (paste: ClipboardEvent) => {
    const images = clipboardImages(paste.clipboardData?.items ?? []);

    if (images.length > 0) {
      paste.preventDefault();
      void addImages(images, pictures);
    }
  };

  const TranscriptView = transcript.component;

  const renderConversation = () => {
    if (!started) {
      return null;
    }

    if (!TranscriptView) {
      return (
        <p role={transcript.failed ? 'alert' : 'status'} className="mx-auto text-sm text-devr-elements-textSecondary">
          {transcript.failed ? 'Couldn’t load the transcript.' : 'Loading transcript…'}
        </p>
      );
    }

    return (
      <TranscriptView
        className="z-1 mx-auto flex w-full max-w-chat flex-1 flex-col pb-4"
        messages={session?.messages}
        archivedMessages={session?.archived}
        isStreaming={streaming}
        addToolResult={canEdit ? answerTool : viewerAnswers}
        append={canEdit ? session?.append : undefined}
        model={session?.models.model}
        provider={session?.models.provider}
        chatMode={session?.modes.chat}
        setChatMode={canEdit ? session?.modes.setChat : undefined}
      />
    );
  };

  const { helper, modes, models } = session ?? {};

  // Pinned under the transcript once the chat runs; centred on the landing page before that.
  const placement = started ? 'sticky bottom-2 max-w-chat' : 'max-w-[42rem]';

  // Someone who may only view the project gets a calm note where the composer would be.
  const composerArea = !canEdit ? (
    <div className={`z-prompt mx-auto my-auto mb-6 flex w-full flex-col gap-2 ${placement}`}>
      <ViewOnlyNotice ownerName={ownerName} />
    </div>
  ) : (
    <div
      data-tour={started ? undefined : 'composer'}
      className={`z-prompt mx-auto my-auto mb-6 flex w-full flex-col gap-2 ${placement}`}
    >
      <ComposerStack
        session={session}
        started={started}
        streaming={streaming}
        answerTool={answerTool}
        sendText={sendText}
      />
      <ChatBox
        chatStarted={started}
        isStreaming={streaming}
        input={composer?.text ?? ''}
        textareaRef={composer?.field}
        handleInputChange={composer && ((event) => composer.type(event.target.value))}
        handlePaste={pastePictures}
        handleSendMessage={sendFromScreen}
        handleStop={session?.stop}
        handleFileUpload={() => chooseFiles(`image/*,${DOCUMENT_ACCEPT}`, (files) => void takeFiles(files, pictures))}
        TEXTAREA_MIN_HEIGHT={COMPOSER_MIN_PX}
        TEXTAREA_MAX_HEIGHT={composerCap(started)}
        {...pictures}
        selectedElement={composer?.element}
        setSelectedElement={composer?.setElement}
        model={models?.model}
        setModel={models?.setModel}
        provider={models?.provider}
        setProvider={models?.setProvider}
        providerList={models?.providers}
        {...catalog}
        isModelSettingsCollapsed={modelPanelFolded}
        setIsModelSettingsCollapsed={setModelPanelFolded}
        enhancingPrompt={helper?.improving}
        promptEnhanced={helper?.improved}
        enhancePrompt={helper?.improve}
        undoEnhancement={helper?.undo}
        dismissEnhancement={helper?.dismiss}
        isListening={dictation.isListening}
        startListening={dictation.startListening}
        stopListening={dictation.stopListening}
        chatMode={modes?.chat}
        setChatMode={modes?.setChat}
        agentMode={modes?.agent}
        setAgentMode={modes?.setAgent}
        designScheme={modes?.design}
        setDesignScheme={modes?.setDesign}
        exportChat={session?.exportChat}
        qrModalOpen={qrOpen}
        setQrModalOpen={setQrOpen}
      />
    </div>
  );

  const workbenchPane = started && workbench.allowed && Boolean(TranscriptView || transcript.failed);

  return (
    <TooltipProvider delayDuration={200}>
      <div
        ref={ref}
        data-chat-visible={visible}
        className={classNames(styles.BaseChat, 'relative flex h-full w-full overflow-hidden')}
      >
        {(layout.showSidebar ?? true) && <ClientOnly>{() => <Menu />}</ClientOnly>}
        {workbench.reopenButton}
        <div className="flex h-full w-full flex-col overflow-y-auto lg:flex-row">
          <div
            data-chat-column
            className={classNames(styles.Chat, 'flex h-full flex-grow flex-col lg:min-w-[var(--chat-min-width)]')}
          >
            {started ? null : <ChatIntro />}
            <StickToBottom
              initial={reopened ? 'instant' : 'smooth'}
              resize={reopened && !streaming ? 'instant' : 'smooth'}
              className={classNames('relative px-2 pt-6 sm:px-6', started && 'modern-scrollbar flex h-full flex-col')}
            >
              <StickToBottom.Content className="relative flex flex-col gap-4">
                {renderConversation()}
                <JumpToLatest />
              </StickToBottom.Content>
              {composerArea}
            </StickToBottom>
            <div className="flex flex-col gap-6 pb-16">
              {started ? null : (
                <ChatStartOptions
                  importChat={session?.importChat}
                  onExample={composer && ((prompt) => typeExample(composer, prompt))}
                />
              )}
            </div>
          </div>
          {workbenchPane && (
            <WorkbenchPane
              chatStarted={started}
              isStreaming={streaming}
              selectedElement={composer?.element}
              setSelectedElement={composer?.setElement}
              exportChat={session?.exportChat}
            />
          )}
        </div>
      </div>
    </TooltipProvider>
  );
});
