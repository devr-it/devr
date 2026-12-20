import { useChat } from '@ai-sdk/react';
import { useStore } from '@nanostores/react';
import type { UIMessage } from 'ai';
import { useAnimate } from 'framer-motion';
import Cookies from 'js-cookie';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'react-toastify';
import { BaseChat } from './BaseChat';
import {
  chatRequestBody,
  composeRequest,
  conversationDigest,
  describeChatError,
  hasContent,
  pickRequestText,
  projectHasFiles,
  sendsWholeProject,
  withoutRoutingHeader,
  withRoutingHeader,
} from './chat-request';
import type { ChatSession } from './chat-screen';
import { openChatTransport } from './chat-transport';
import {
  asChatMessage,
  BUILD_PLAN_ID_PREFIX,
  conversationNeedingSetup,
  mergeProgress,
  requestProductBrief,
  starterHandoff,
  textFiles,
  withDisplayText,
} from './chat-turns';
import { loadTranscript } from './load-transcript';
import { shouldContinueAfterToolResults } from './toolActivity';
import { useAutoRepair, useRepairBudget } from './useAutoRepair';
import { useChatSettings } from './useChatSettings';
import { useChatToolOutput } from './useChatToolOutput';
import { useComposerDraft } from './useComposerDraft';
import { useConversationSync } from './useConversationSync';
import { useQaStage } from './useQaStage';
import { useStarterFlow } from './useStarterFlow';
import { useTurnEnd } from './useTurnEnd';
import { useVisualCheckpoints } from './useVisualCheckpoints';
import { Menu as SidebarMenu } from '~/components/sidebar/Menu.client';
import { useCloudEdition } from '~/components/team/StudioRail';
import { createMessage, getMessageText } from '~/lib/common/messages/conversation';
import { getChatRequestFiles } from '~/lib/common/planning/chatRequestFiles';
import { useMessageParser, usePromptEnhancer } from '~/lib/hooks';
import { journeys } from '~/lib/performance/metrics';
import { chatId, description as chatTitle, useChatHistory } from '~/lib/persistence';
import { buildTiming } from '~/lib/runtime/execution/buildTiming';
import { canEditProject, generatingTeammate, projectAccess } from '~/lib/stores/collab';
import { buildBriefStore } from '~/lib/stores/conversation/build-brief';
import { chatStore, flagChat } from '~/lib/stores/conversation/chat';
import { chatDocuments, documentsText } from '~/lib/stores/conversation/chat-documents';
import { createStreamPublisher } from '~/lib/stores/conversation/streaming';
import { voiceStore } from '~/lib/stores/conversation/voice';
import { teamDefaultsStore } from '~/lib/stores/integrations/providers';
import { libraryForRequest } from '~/lib/stores/library';
import { qaActive } from '~/lib/stores/qa';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { REPLY_FINISHED_EVENT } from '~/lib/team/ai-usage';
import { BRIEF_DOCUMENT_NAME } from '~/lib/team/brief';
import { BuildTimer } from '~/lib/team/build-timing';
import { documentBlock, splitDocuments, titleFromMessage } from '~/lib/team/documents';
import { FASTER_BUILDS_COOKIE } from '~/lib/team/faster-builds';
import { implementAction } from '~/lib/team/plan-approval';
import type { LlmErrorAlertType } from '~/types/actions';
import type { ProgressAnnotation } from '~/types/context';
import { filesToArtifacts } from '~/utils/fileUtils';
import { createScopedLogger, eventLogger, renderLogger } from '~/utils/logger';
import { PANEL_EASE } from '~/utils/motion';
import { createCommandsMessage, detectProjectCommands } from '~/utils/projectCommands';

const log = createScopedLogger('Chat');

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The app was already running in the preview when a request went out (its build is then not timed). */
const appShowing = () => workbenchStore.previews.get().some((entry) => entry.ready);

/** A collaborator who may look at this project but not change it. */
function viewOnly() {
  return !canEditProject(projectAccess.get());
}

/**
 * The chat route's root. It waits for the stored conversation, if there is
 * one, and then mounts the live chat; meanwhile it shows the landing page,
 * or a short "Opening chat…" while a saved chat is on its way.
 */
export function Chat() {
  renderLogger.trace('Chat route');

  const stored = useChatHistory();
  const title = useStore(chatTitle);

  useEffect(() => {
    if (stored.openingSavedChat) {
      loadTranscript().catch(() => undefined);
    }
  }, [stored.openingSavedChat]);

  useEffect(() => {
    workbenchStore.setReloadedMessages(stored.initialMessages.map(({ id }) => id));
  }, [stored.initialMessages]);

  let screen: ReactNode = <BaseChat showSidebar={false} />;

  if (stored.ready) {
    screen = (
      <ChatImpl
        description={title}
        initialMessages={stored.initialMessages}
        archivedMessages={stored.archivedMessages}
        restoredProject={stored.restoredProject}
        chatChanged={stored.chatChanged}
        storeMessageHistory={stored.storeMessageHistory}
        importChat={stored.importChat}
        exportChat={stored.exportChat}
      />
    );
  } else if (stored.openingSavedChat) {
    screen = (
      <p role="status" className="m-0 grid h-full place-items-center text-sm text-devr-elements-textSecondary">
        Opening chat…
      </p>
    );
  }

  return (
    <>
      <SidebarMenu />
      {screen}
    </>
  );
}

type StoredChat = ReturnType<typeof useChatHistory>;

/** The stored conversation the live chat starts from, and how to save or move it. */
type LiveChatProps = Pick<
  StoredChat,
  | 'initialMessages'
  | 'archivedMessages'
  | 'restoredProject'
  | 'chatChanged'
  | 'storeMessageHistory'
  | 'importChat'
  | 'exportChat'
> & { description?: string };

/**
 * The live chat: one AI SDK conversation plus everything Devr does around
 * it, from starters and product briefs to automatic continuation, fixes and
 * the app check. The pieces live in hooks next to this file.
 */
function LiveChat(props: LiveChatProps) {
  const { initialMessages, archivedMessages, chatChanged } = props;
  const hasStored = initialMessages.length > 0 || archivedMessages.length > 0;

  const settings = useChatSettings();
  const { model, provider, chatMode } = settings;
  const building = chatMode === 'build';

  const [chatStarted, setChatStarted] = useState(hasStored);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<ProgressAnnotation[]>([]);
  const [llmAlert, setLlmAlert] = useState<LlmErrorAlertType>();
  const chatView = useStore(chatStore);
  const [publishStreaming] = useState(createStreamPublisher);
  useEffect(() => () => publishStreaming(false), [publishStreaming]);

  const pendingProblem = useStore(workbenchStore.alert);
  const checking = useStore(qaActive);
  const [scope, animate] = useAnimate();

  // The chat screen (as opposed to the landing page) is on show.
  const enterChat = (on: boolean) => {
    flagChat('started', on);
    setChatStarted(on);
  };

  const draft = useComposerDraft({ started: chatStarted, reopenedProject: initialMessages.length > 0 });

  useEffect(() => {
    const measured = performance.getEntriesByName('app-launch:interactive', 'measure').length > 0;

    const { appLaunch } = journeys;

    if (!measured && draft.field.current) {
      appLaunch.interactive();
    }
  }, []);

  const budget = useRepairBudget();
  const [timer] = useState(() => new BuildTimer());

  // Requests are tagged with the model and provider current when they are sent.
  const route = useRef({ model, provider: provider.name, agent: settings.agentMode });
  route.current = { model, provider: provider.name, agent: settings.agentMode };

  const tag = useCallback((body: string) => withRoutingHeader(body, route.current.model, route.current.provider), []);

  // Shown above the live conversation; the model is sent a short version of it.
  const archive = useRef(archivedMessages);
  archive.current = archivedMessages;

  // Built when sending, so the project files go along without the chat re-rendering on every edit.
  const [transport] = useState(() =>
    openChatTransport({
      archived: () => archive.current,
      requestBody: () => {
        const current = settings.requestSettings.current;
        const attempt = budget.takeServerAttempt();
        buildTiming.requestSent();

        return chatRequestBody(current, {
          autoFixAttempt: attempt,
          ...libraryForRequest(Boolean(teamDefaultsStore.get())),
          brief: buildBriefStore.get(),
          voice: voiceStore.get().active,
          fasterBuilds: Cookies.get(FASTER_BUILDS_COOKIE) === 'true',
          projectId: chatId.get(),
          files: getChatRequestFiles(workbenchStore.files.get(), sendsWholeProject(current)),
        });
      },
    }),
  );

  const history = useRef<UIMessage[]>(initialMessages);

  const late = useRef({
    parse: (_messages: UIMessage[], _streaming: boolean, _allowCode?: boolean) => undefined as void,
    fail: (_failure: unknown) => undefined as void,
  });

  const chat = useChat({
    transport,
    messages: history.current,

    // Tool answers given in the chat go back to the model without a new prompt.
    sendAutomaticallyWhen: (turn) => shouldContinueAfterToolResults(turn),

    // Progress lines ("Analysing request", "Code generated") arrive as data parts.
    onData: ({ data }) => setProgress((current) => mergeProgress(current, data) ?? current),
    onError: (failure) => {
      timer.cancel();
      late.current.fail(failure);
    },
    onFinish: (finished) => {
      const reply = finished.message;
      setProgress([]);
      window.dispatchEvent(new Event(REPLY_FINISHED_EVENT));
      addMissingSetup(reply);
      eventLogger.info('Chat response completed', {
        component: 'Chat',
        action: 'response',
        model: route.current.model,
        provider: route.current.provider,
        messageLength: getMessageText(reply).length,
      });
      log.debug('Finished streaming');
    },
  });

  const { messages, setMessages, stop } = chat;
  const send = chat.sendMessage;
  history.current = messages;

  const streaming = chat.status === 'streaming' || chat.status === 'submitted';
  const busy = streaming || preparing;
  const failedRef = useRef(chat.error);
  failedRef.current = chat.error;

  // A blank start without the agent loop may finish with no install/start steps; work them out from its files.
  function addMissingSetup(finished: UIMessage) {
    const conversation = conversationNeedingSetup(history.current, finished, route.current.agent);

    if (!conversation) {
      return;
    }

    const detect = async () => {
      late.current.parse(conversation, false);

      // Let the file writes from that reply land before looking at the project.
      await workbenchStore.waitForExecutionQueue().catch(() => undefined);

      const written = textFiles(workbenchStore.files.get());

      // Research-only conversations have nothing to install or start.
      if (written.length === 0) {
        return;
      }

      const steps = createCommandsMessage(await detectProjectCommands(written));

      if (steps) {
        setMessages((current) => [...current, steps]);
      }
    };

    void detect();
  }

  const helper = usePromptEnhancer();
  const parser = useMessageParser();
  late.current.parse = parser.parseMessages;

  const cloud = useCloudEdition();

  const fail = useCallback(
    (failure: unknown, context: 'chat' | 'template' | 'llmcall' = 'chat') => {
      log.error(`${context} request failed`, failure);
      stop();
      setPreparing(false);
      setProgress([]);

      const { retryable, ...shown } = describeChatError(failure, route.current.provider, cloud);

      eventLogger.error(`${context} request failed`, failure, {
        component: 'Chat',
        action: 'request',
        error: shown.description || shown.summary,
        context,
        retryable,
        errorType: shown.errorType,
        provider: route.current.provider,
      });
      setLlmAlert(shown);
    },
    [stop, cloud],
  );
  late.current.fail = fail;

  const sendLatest = useRef(async (_event: UIEvent, _text?: string) => undefined as void);

  const qa = useQaStage({
    messages,
    model,
    providerName: provider.name,
    canRun: () => chatMode === 'build' && !viewOnly(),
    busy: () => streaming || preparing || workbenchStore.alert.get() !== undefined,
    autoFix: () => budget.state(),
    sendFix: (alert, compose) => {
      const state = budget.spend(alert, false);
      void sendLatest.current({} as UIEvent, compose(state.attempts, state));
    },
  });

  const turn = useTurnEnd({
    streaming,
    messages,
    chatMode,
    agentMode: settings.agentMode,
    failed: () => failedRef.current != null,
    timer,
    qa,
    sendHidden: (message) => void send(message),
    tag,
  });

  const stopTurn = () => {
    timer.cancel();
    turn.drop();
    stop();
    flagChat('aborted', true);
    workbenchStore.abortAllActions();

    const { model: abortedModel, provider: abortedProvider } = route.current;
    eventLogger.info('Chat response aborted', {
      component: 'Chat',
      action: 'abort',
      model: abortedModel,
      provider: abortedProvider,
    });
  };

  const answerTool = useChatToolOutput(messages, history, chat.addToolOutput, chatChanged);

  const starters = useStarterFlow({
    messages,
    initialMessages,
    building,
    model,
    provider,
    parse: parser.parseMessages,
    send,
    onFailure: (failure) => fail(failure, 'chat'),
    onSettled: () => setPreparing(false),
  });

  useConversationSync({
    initialMessages,
    chatChanged,
    hasStored,
    restoredProject: props.restoredProject,
    messages,
    currentCount: () => history.current.length,
    streaming,
    preparing,
    building,
    parse: parser.parseMessages,
    forgetParsed: parser.resetParsedMessages,
    save: props.storeMessageHistory,
    markStarted: () => enterChat(true),
    stopStreaming: stop,
    show: (loaded, started) => {
      setMessages(loaded);
      enterChat(started);
      setProgress([]);
      helper.resetEnhancer();

      if (!started) {
        draft.setText('');
      }
    },
  });

  // The landing page fades out as the first message goes.
  const leaveLanding = async () => {
    if (chatStarted) {
      return;
    }

    const hideExamples = animate('#examples', { opacity: 0, display: 'none' }, { duration: 0.1 });
    const growIntro = animate('#intro', { opacity: 0, flex: 1 }, { duration: 0.2, ease: PANEL_EASE });
    await Promise.all([hideExamples, growIntro]);

    enterChat(true);
  };

  const clearComposer = () => {
    helper.resetEnhancer();
    draft.clear();
  };

  const assistantNote = (text: string) => asChatMessage(createMessage({ role: 'assistant', text }));

  /*
   * Approving a plan builds it at once. The request settings switch to
   * building right now (not on the next render); an empty project first
   * gets a starter, just like a first build request.
   */
  const buildPlan = async (plan: string) => {
    settings.requestSettings.current = { ...settings.requestSettings.current, chatMode: 'build' };
    settings.setChatMode('build');

    const empty = !projectHasFiles(workbenchStore.files.get());
    timer.start(Date.now(), { previewLive: appShowing(), firstBuild: empty });

    const approval = draft.toMessage(tag(plan), false);

    if (empty) {
      setPreparing(true);

      try {
        const sofar = history.current;

        const digest = conversationDigest(
          sofar.map((message) => getMessageText(message)),
          (text) => splitDocuments(text).text,
        );

        const starter = await starters.pick({ text: digest, quiet: true });

        if (starter) {
          starters.queue(tag(starterHandoff(starter.userMessage, { plan })));
          setMessages([...sofar, approval, assistantNote(starter.assistantMessage)]);

          return;
        }
      } catch (failure) {
        log.warn('Could not start from a template; building from scratch', failure);
      }

      setPreparing(false);
    }

    void send(approval);
  };

  /*
   * The AI decides whether a reply approves its plan, in any wording or
   * language; its answer then carries the build action with auto="true".
   * Replies that came with the stored project never trigger it.
   */
  const plansSeen = useRef(new Set(initialMessages.map(({ id }) => id)));

  useEffect(() => {
    const last = messages.at(-1);

    if (streaming || chatMode !== 'discuss' || !last || last.role !== 'assistant' || plansSeen.current.has(last.id)) {
      return;
    }

    plansSeen.current.add(last.id);

    const action = implementAction(getMessageText(last));

    if (action?.auto) {
      void buildPlan(action.message);
    }
  }, [streaming, messages, chatMode]);

  /**
   * A chat's first message. In Auto-accept mode it may first grow into a
   * product brief (team workspaces) and start from a starter, whose files
   * are imported before the request follows as a hidden message.
   */
  const sendFirst = async (request: string, documentCount: number) => {
    setPreparing(true);

    let text = request;

    try {
      if (building) {
        const brief = teamDefaultsStore.get()
          ? await requestProductBrief(text, model, provider.name, timeZone())
          : null;

        // Attached like a document (shown as a card), so the build and project memory follow it.
        if (brief) {
          text += documentBlock(BRIEF_DOCUMENT_NAME, brief.markdown);
        }

        const starter = await starters.pick({
          // The request and enough of an attached PRD to choose; a brief chooses through its stack.
          text: splitDocuments(text).text + documentsText().slice(0, 6000),
          stack: brief?.stack,

          // Named after what was typed, or after the attached document's title.
          title: (suggested) => (documentCount ? titleFromMessage(text).slice(0, 100) : (brief?.title ?? suggested)),
        });

        if (starter) {
          starters.queue(tag(starterHandoff(starter.userMessage, { original: text })));
          setMessages([draft.toMessage(tag(text)), assistantNote(starter.assistantMessage)]);
          clearComposer();

          return;
        }
      }
    } catch (failure) {
      log.warn('Could not prepare a starter; sending the request as it is', failure);
    }

    // Plan mode, a blank start, or no starter could be chosen.
    void send(draft.toMessage(tag(text)));
    setPreparing(false);
    clearComposer();
  };

  const submit = async (_event: UIEvent, typed?: string) => {
    if (helper.enhancingPrompt) {
      return;
    }

    const automatic = budget.takeAutomatic();
    const documentCount = chatDocuments.get().length;
    const request = pickRequestText({ explicit: typed, draft: draft.text, documentCount });
    const terminalOutput = draft.terminalOutput;

    if (!hasContent({ text: request, uploadCount: draft.files.length, terminalContextCount: terminalOutput.length })) {
      return;
    }

    // Sending while an answer streams stops it instead.
    if (streaming) {
      stopTurn();
      return;
    }

    // Viewers have no composer (see ViewOnlyNotice); this only guards sends from elsewhere.
    if (viewOnly()) {
      return;
    }

    const teammate = generatingTeammate();

    if (teammate) {
      toast.info(
        `${teammate.name} is building in this project right now. Send when they finish, to avoid clashing changes.`,
      );
      return;
    }

    // What the person sends gets a fresh auto-fix budget and its own build timing.
    if (!automatic) {
      budget.renew();
      qa.userMessage();

      if (building) {
        timer.start(Date.now(), { previewLive: appShowing(), firstBuild: !chatStarted });
      }
    }

    helper.resetEnhancer();

    const text = composeRequest({
      text: request,
      selectedElement: draft.element,
      documents: documentsText(),
      terminalContexts: terminalOutput,
    });

    void leaveLanding();

    if (!chatStarted) {
      await sendFirst(text, documentCount);
      return;
    }

    // A retry after a failure takes the failed turn's place.
    if (chat.error != null) {
      setMessages((current) => current.slice(0, -1));
    }

    flagChat('aborted', false);

    // Hand edits go first, so the AI works from the files as they are now.
    const handEdits = workbenchStore.getModifiedFiles();
    const editsNote = handEdits ? filesToArtifacts(handEdits, String(Date.now())) : '';

    void send(draft.toMessage(tag(editsNote + text)));

    // Those edits now travel with the message, so they no longer count as unsent.
    if (handEdits) {
      workbenchStore.resetAllFileModifications();
    }

    clearComposer();
  };
  sendLatest.current = submit;

  // A prompt in the address (?prompt=…) is sent once, straight away.
  const [query, setQuery] = useSearchParams();

  useEffect(() => {
    const prompt = query.get('prompt');

    if (prompt) {
      setQuery({});

      if (viewOnly()) {
        return;
      }

      void leaveLanding();
      void send(draft.toMessage(tag(prompt), false));
    }
  }, [model, provider, query]);

  // Quick actions in replies come through here; a plan card's "Build it" builds the plan.
  const routeQuickAction = (message: UIMessage) =>
    message.id?.startsWith(BUILD_PLAN_ID_PREFIX)
      ? buildPlan(withoutRoutingHeader(getMessageText(message)).trim())
      : send(message);

  const latestRoute = useRef(routeQuickAction);
  latestRoute.current = routeQuickAction;

  const append = useCallback((message: UIMessage) => {
    if (!viewOnly()) {
      void latestRoute.current(message);
    }
  }, []);

  const autoNote = useAutoRepair({
    budget,
    alert: pendingProblem,
    chatMode,
    busy,
    checking,
    viewOnly,
    send: (text) => void sendLatest.current({} as UIEvent, text),
  });

  useVisualCheckpoints({ busy, messageCount: messages.length, tag, setMessages });

  const shown = useMemo(() => withDisplayText(messages, parser.parsedMessages), [messages, parser.parsedMessages]);

  const replaceDraft = (value: string) => {
    draft.setText(value);
    draft.scrollToEnd();
  };

  const session: ChatSession = {
    streaming: busy,
    onStreamingChange: publishStreaming,
    messages: shown,
    archived: archivedMessages,
    progress,
    send: submit,
    stop: () => {
      if (helper.enhancingPrompt) {
        helper.resetEnhancer();
      }

      if (busy) {
        stopTurn();
      }
    },
    append,
    answerTool,
    importChat: props.importChat,
    exportChat: props.exportChat,
    composer: {
      ...draft,
      type: (value) => {
        helper.resetEnhancer();
        draft.type(value);
      },
    },
    helper: {
      improving: helper.enhancingPrompt,
      improved: helper.promptEnhanced,
      improve: () => helper.enhancePrompt(draft.text, replaceDraft, model, provider, settings.apiKeys),
      undo: () => helper.undoEnhancement(replaceDraft),
      dismiss: helper.resetEnhancer,
    },
    models: {
      model,
      setModel: settings.changeModel,
      provider,
      setProvider: settings.changeProvider,
      providers: settings.providers,
    },
    modes: {
      chat: chatMode,
      setChat: settings.setChatMode,
      agent: settings.agentMode,
      setAgent: settings.setAgentMode,
      design: settings.designScheme,
      setDesign: settings.setDesignScheme,
    },
    problems: {
      action: pendingProblem,
      autoNote,
      clearAction: () => workbenchStore.clearAlert(),
      llm: llmAlert,
      clearLlm: () => setLlmAlert(undefined),
    },
  };

  return (
    <BaseChat
      ref={scope}
      showSidebar={false}
      showChat={chatView.showChat}
      chatStarted={chatStarted === true}
      isSavedChat={hasStored}
      session={session}
    />
  );
}

/** Kept as a named export for callers that mount the live chat directly. */
export const ChatImpl = memo(LiveChat);
