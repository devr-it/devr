import { useStore } from '@nanostores/react';
import type { UIMessage } from 'ai';
import Cookies from 'js-cookie';
import { useEffect, useRef, useState } from 'react';
import { userMessageParts } from './chat-request';
import type { ComposerSession } from './chat-screen';
import { asChatMessage, composerCap, composerHeight, ZIP_FOLLOW_UP_KEY } from './chat-turns';
import * as cookieJar from '~/lib/api/secure-cookies';
import { createMessage } from '~/lib/common/messages/conversation';
import { clearChatDocuments, documentParts } from '~/lib/stores/conversation/chat-documents';
import { clearTerminalContext, terminalContextAttachments } from '~/lib/stores/terminal/terminalContext';
import { PROMPT_COOKIE_KEY } from '~/utils/constants';

/** The draft is written to its cookie once typing pauses for this long. */
const DRAFT_SAVE_DELAY_MS = 1000;

/** Kept for a month, so an unsent idea survives closing the tab. */
const DRAFT_COOKIE_DAYS = 30;

/** Persists the draft text after a quiet period; a new keystroke restarts the wait. */
function useDraftCookie() {
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    save(value: string) {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(
        () => cookieJar.setSecureCookie(PROMPT_COOKIE_KEY, value.trim(), { expires: DRAFT_COOKIE_DAYS }),
        DRAFT_SAVE_DELAY_MS,
      );
    },
    forget() {
      window.clearTimeout(timer.current);
      cookieJar.removeSecureCookie(PROMPT_COOKIE_KEY);
    },
  };
}

/**
 * What the person is composing: the text (kept across reloads), pasted or
 * picked images, the element picked in the preview, and attached terminal
 * output. The textarea grows with its text up to a cap.
 */
export function useComposerDraft({ started, reopenedProject }: { started: boolean; reopenedProject: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => Cookies.get(PROMPT_COOKIE_KEY) ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [images, setImages] = useState<string[]>([]);
  const [element, setElement] = useState<ComposerSession['element']>(null);
  const terminalOutput = useStore(terminalContextAttachments);
  const cookie = useDraftCookie();
  const heightCap = composerCap(started);

  // Grow or shrink the box to its text, up to the cap.
  useEffect(() => {
    const box = field.current;

    if (box) {
      // Reset first, so scrollHeight measures the text rather than the old height.
      box.style.height = 'auto';
      Object.assign(box.style, composerHeight(box.scrollHeight, heightCap));
    }
  }, [text, heightCap]);

  /*
   * A zip import reloads the whole page and leaves a follow-up prompt in
   * storage. It is only placed in the composer (one Enter sends it), so it
   * does not race the model settings while the chat starts.
   */
  useEffect(() => {
    const followUp = reopenedProject ? localStorage.getItem(ZIP_FOLLOW_UP_KEY) : null;

    if (followUp) {
      localStorage.removeItem(ZIP_FOLLOW_UP_KEY);
      setText(followUp);
    }
  }, []);

  /** Typing: keep the text and remember it for the next visit. */
  const type = (value: string) => {
    setText(value);
    cookie.save(value);
  };

  /** Moves the caret view to the bottom, after the text was replaced. */
  const scrollToEnd = () => {
    const box = field.current;

    if (box) {
      box.scrollTop = box.scrollHeight;
    }
  };

  /** Empties everything once its contents are on their way. */
  const clear = () => {
    setText('');
    setFiles([]);
    setImages([]);
    cookie.forget();
    clearTerminalContext();
    clearChatDocuments();
    field.current?.blur();
  };

  /** A user message with the draft's pictures and documents, or text alone. */
  const toMessage = (body: string, attach = true): UIMessage => {
    const message = createMessage({ role: 'user', text: body });
    const parts = attach ? [...userMessageParts(body, images, files), ...documentParts()] : undefined;

    return asChatMessage(parts ? { ...message, parts } : message);
  };

  return {
    field,
    text,
    setText,
    files,
    setFiles,
    images,
    setImages,
    element,
    setElement,
    terminalOutput,
    type,
    scrollToEnd,
    clear,
    toMessage,
  };
}

export type ComposerDraft = ReturnType<typeof useComposerDraft>;
