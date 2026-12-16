import type { Terminal as Xterm } from '@xterm/xterm';
import { memo, useEffect as onChange } from 'react';
import { createScopedLogger as scoped } from '~/utils/logger';

const log = scoped('TerminalShortcuts');

/** How long to wait after a tab becomes active before focusing, so its element is laid out. */
const FOCUS_DELAY_MS = 100;

type ShortcutProps = {
  terminal: Xterm | null;
  isActive: boolean;

  /** Accepted for callers that pass it; nothing reconnects here. */
  onReconnect?(): void;
};

/** True for the paste chord: Ctrl+V, or Cmd+V on a Mac. */
export function isPasteChord(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'key'>): boolean {
  return event.key === 'v' && (event.ctrlKey || event.metaKey);
}

/** Pastes the clipboard's text into a terminal; quietly does nothing without clipboard access. */
async function pasteClipboard(term: Xterm) {
  const readText = navigator.clipboard?.readText?.bind(navigator.clipboard);

  if (!readText) {
    return;
  }

  try {
    const text = await readText();

    if (text) {
      term.paste(text);
    }
  } catch (error) {
    log.warn('Clipboard read was refused:', error);
  }
}

/**
 * Renders nothing. Gives the active terminal keyboard paste and moves focus
 * into it when its tab is selected.
 */
function TerminalShortcuts({ terminal, isActive }: ShortcutProps) {
  onChange(() => {
    if (!terminal) {
      return undefined;
    }

    const subscription = terminal.onKey(({ domEvent }) => {
      if (isActive && isPasteChord(domEvent)) {
        void pasteClipboard(terminal);
      }
    });

    return () => subscription.dispose();
  }, [isActive, terminal]);

  onChange(() => {
    if (!terminal || !isActive) {
      return;
    }

    setTimeout(() => terminal.focus(), FOCUS_DELAY_MS);
  }, [terminal, isActive]);

  return null;
}

export const TerminalManager = memo(TerminalShortcuts);
