import { atom } from 'nanostores';

/*
 * The message list is a heavy chunk (markdown, highlighting), so it is fetched
 * on demand. Callers can start the download early (e.g. on sidebar hover) and
 * the chat view renders whatever this store holds once it lands.
 */
type MessagesView = typeof import('./Messages.client').Messages;

interface TranscriptState {
  component?: MessagesView;
  failed?: true;
}

export const transcriptModule = atom<TranscriptState>({});

let inFlight: Promise<MessagesView> | undefined;

async function fetchMessagesView(): Promise<MessagesView> {
  try {
    const chunk = await import('./Messages.client');
    transcriptModule.set({ component: chunk.Messages });

    return chunk.Messages;
  } catch (reason) {
    // Forget the failed attempt so the next call retries the download.
    inFlight = undefined;
    transcriptModule.set({ failed: true });
    throw reason;
  }
}

/** Starts (or joins) the one download of the message list. */
export function loadTranscript(): Promise<MessagesView> {
  inFlight ??= fetchMessagesView();
  return inFlight;
}
