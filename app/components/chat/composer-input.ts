/*
 * Keyboard and send-button decisions for the composer, kept apart from the
 * component so they can be tested without rendering anything.
 */

export type ComposerAction = 'send' | 'stop' | 'none';

/**
 * What a key press in the composer does. Enter sends; while a reply streams
 * or a prompt is being improved, Enter stops that instead. Shift+Enter and
 * keys pressed while an IME is composing are left to the textarea.
 */
export function keyAction(options: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  busy: boolean;
}): ComposerAction {
  if (options.key !== 'Enter' || options.shiftKey || options.isComposing) {
    return 'none';
  }

  return options.busy ? 'stop' : 'send';
}

/** True when the draft holds something worth sending. */
export function draftIsSendable(options: {
  input: string;
  uploadCount: number;
  documentCount: number;
  terminalContextCount: number;
}): boolean {
  return (
    options.input.length > 0 || options.uploadCount > 0 || options.documentCount > 0 || options.terminalContextCount > 0
  );
}

/** What the round send button does when clicked. */
export function sendButtonAction(options: { busy: boolean; sendable: boolean }): ComposerAction {
  if (options.busy) {
    return 'stop';
  }

  return options.sendable ? 'send' : 'none';
}

/** The composer's placeholder for the current mode. */
export function composerPlaceholder(options: { chatMode?: 'discuss' | 'build'; team: boolean }): string {
  if (options.chatMode === 'discuss') {
    return 'Describe what you want; Devr will plan it with you before changing anything.';
  }

  return options.team
    ? 'Describe what to build or change. Type @ to use a design system or skill.'
    : 'Describe what to build or change.';
}

/** Splits picked or dropped files into images and anything else. */
export function partitionImages<T extends { type: string }>(files: readonly T[]): { images: T[]; rejected: T[] } {
  const images: T[] = [];
  const rejected: T[] = [];

  for (const file of files) {
    (file.type.startsWith('image/') ? images : rejected).push(file);
  }

  return { images, rejected };
}
