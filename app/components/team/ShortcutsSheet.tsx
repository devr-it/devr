import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { OPEN_SHORTCUTS_EVENT, TOGGLE_TERMINAL_EVENT, openCommandPalette } from './studio-events';
import { toggleTheme } from '~/lib/stores/theme';
import {
  goTargets,
  isMacPlatform,
  isTypingTarget,
  keyLabel,
  SERVER_MAC_KEYS,
  SHORTCUTS,
  shortcutsFor,
  type ShortcutDef,
} from '~/lib/team/shortcuts';

/*
 * The "?" sheet, plus the Studio-wide keys it lists: "?" for this sheet,
 * "n" for a new project, "g" then a letter to go somewhere, the theme switch
 * and the terminal toggle. ⌘K and ⌘\ live with the palette and the rail.
 */

/** How long after "g" the second key still counts. */
const SEQUENCE_MS = 1200;

/** Mac keys on the server and while hydrating (see SERVER_MAC_KEYS), then the visitor's own. */
export function useIsMac() {
  const [mac, setMac] = useState(SERVER_MAC_KEYS);

  useEffect(() => setMac(isMacPlatform(navigator.platform || navigator.userAgent)), []);

  return mac;
}

export function Keycaps({ def, mac, className }: { def: ShortcutDef; mac: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 ${className ?? ''}`}>
      {def.keys.map((chord, chordIndex) => (
        <span key={chordIndex} className="inline-flex items-center gap-1">
          {chordIndex > 0 ? <span className="px-0.5 text-[11px] text-devr-elements-textTertiary">then</span> : null}
          {chord.map((token) => (
            <kbd
              key={token}
              className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[6px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-1.5 font-sans text-[11.5px] font-medium text-devr-elements-textSecondary shadow-[0_1px_0_var(--devr-elements-borderColor)]"
            >
              {keyLabel(token, mac)}
            </kbd>
          ))}
        </span>
      ))}
    </span>
  );
}

/** True while a modal dialog covers the page; single-letter keys stay quiet then. */
function modalIsOpen() {
  return document.querySelector('[role="dialog"][aria-modal="true"], [data-state="open"][role="dialog"]') !== null;
}

/**
 * What one keydown should do, or null when it is not ours. Returning an action
 * means the key is consumed: the caller cancels its default before running it.
 */
type KeyAction = (() => void) | null;

/** `role`: the signed-in person's; Team's keys are only there for the owner and admins. */
export function ShortcutsSheet({ role }: { role?: string }) {
  const [isShown, setShown] = useState(false);
  const go = useNavigate();
  const mac = useIsMac();
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusBefore = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Timestamp of a lone "g" still waiting for its second letter (0 = none).
    let gAt = 0;

    const hardLoad = (href: string) => {
      window.location.href = href;
    };

    const decide = (e: KeyboardEvent): KeyAction => {
      const withMod = e.metaKey || e.ctrlKey;

      if (withMod && e.altKey && e.shiftKey && e.code === 'KeyD') {
        return toggleTheme;
      }

      // Fires even inside inputs; only an open project's workspace reacts to it.
      if (withMod && !e.altKey && !e.shiftKey && e.code === 'Backquote') {
        return () => window.dispatchEvent(new Event(TOGGLE_TERMINAL_EVENT));
      }

      if (withMod || e.altKey || isTypingTarget(e.target)) {
        return null;
      }

      if (e.key === '?') {
        return () => setShown((was) => !was);
      }

      if (modalIsOpen()) {
        return null;
      }

      const letter = e.key.toLowerCase();
      const awaitingSecond = gAt !== 0 && Date.now() - gAt < SEQUENCE_MS;

      if (awaitingSecond) {
        gAt = 0;

        const target = goTargets(role)[letter];

        // "/" hosts the workbench, which wants a fresh document rather than a client hop.
        return target ? () => (target === '/' ? hardLoad(target) : go(target)) : null;
      }

      if (e.shiftKey) {
        return null;
      }

      if (letter === 'g') {
        gAt = Date.now();
        return null;
      }

      return letter === 'n' && window.location.pathname !== '/' ? () => hardLoad('/') : null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const action = e.defaultPrevented ? null : decide(e);

      if (action) {
        e.preventDefault();
        action();
      }
    };

    const reveal = () => setShown(true);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, reveal);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, reveal);
    };
  }, [go, role]);

  // While shown: focus the close button, Escape hides, and focus returns afterwards.
  useEffect(() => {
    if (!isShown) {
      return undefined;
    }

    focusBefore.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => closeButton.current?.focus());

    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }

      e.preventDefault();
      setShown(false);
    };

    window.addEventListener('keydown', onEscape);

    return () => {
      window.removeEventListener('keydown', onEscape);
      focusBefore.current?.focus?.();
    };
  }, [isShown]);

  if (!isShown || typeof document === 'undefined') {
    return null;
  }

  const groups = ['General', 'Go to', 'In a project'] as const;

  return createPortal(
    <div
      className="sy-fade fixed inset-0 z-[2000] flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => event.target === event.currentTarget && setShown(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="sy-pop flex max-h-[85vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[20px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-lg)]"
      >
        <header className="flex items-center justify-between gap-4 border-b border-devr-elements-borderColor px-6 py-4">
          <div>
            <h2
              id="shortcuts-title"
              className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary"
            >
              Keyboard shortcuts
            </h2>
            <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">
              Press <Keycaps def={SHORTCUTS.find((item) => item.id === 'shortcuts')!} mac={mac} /> any time to see these
              again.
            </p>
          </div>
          <button
            ref={closeButton}
            type="button"
            aria-label="Close"
            onClick={() => setShown(false)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-devr-elements-textTertiary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
          >
            <span aria-hidden="true" className="i-ph:x text-[16px]" />
          </button>
        </header>
        <div className="grid gap-x-8 gap-y-6 overflow-y-auto px-6 py-5 sm:grid-cols-2">
          {groups.map((group) => (
            <section key={group} className={group === 'General' ? 'sm:row-span-2' : undefined}>
              <h3 className="mb-2 text-[11.5px] font-medium uppercase tracking-[0.06em] text-devr-elements-textTertiary">
                {group}
              </h3>
              <dl className="divide-y divide-devr-elements-borderColor">
                {shortcutsFor(role)
                  .filter((item) => item.group === group)
                  .map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 py-2">
                      <dt className="min-w-0 text-[13.5px] text-devr-elements-textPrimary">{item.label}</dt>
                      <dd>
                        <Keycaps def={item} mac={mac} className="shrink-0" />
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
        </div>
        <footer className="flex items-center justify-between gap-3 border-t border-devr-elements-borderColor px-6 py-3 text-[12.5px] text-devr-elements-textTertiary">
          <span className="min-w-0">Letter keys work whenever you are not typing.</span>
          <button
            type="button"
            onClick={() => {
              setShown(false);
              openCommandPalette();
            }}
            className="shrink-0 whitespace-nowrap rounded-full px-2 py-1 font-medium text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
          >
            Open search
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
