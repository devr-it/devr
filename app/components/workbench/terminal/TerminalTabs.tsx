/*
 * The resizable terminal area under the editor.
 *
 * Tab 0 is the build terminal, where Devr runs install/dev commands; the person
 * can open a few extra shells next to it. Minimizing shrinks the panel to its
 * title bar, and the panel follows `workbenchStore.showTerminal` both ways.
 * Each tab carries a "send to chat" menu that pins terminal output (or one of
 * Devr's recorded commands) to the next prompt.
 */
import { useStore } from '@nanostores/react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { Terminal as XTerm } from '@xterm/xterm';
import { Fragment, memo, useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { Panel, type PanelImperativeHandle as PanelHandle } from 'react-resizable-panels';
import { Terminal, type TerminalRef as TerminalHandle } from './Terminal';
import { TerminalManager as TerminalShortcuts } from './TerminalManager';
import {
  BUILD_TAB,
  canOpenTab,
  closeTab,
  commandsForTab,
  initialTabs,
  latestFailure,
  openTab,
  scrollbackText,
  selectTab,
  tabName,
  type TabsState,
} from './terminal-tabs';
import { IconButton as ToolbarIcon } from '~/components/ui/IconButton';
import { toast as notify } from '~/components/ui/use-toast';
import {
  addTerminalContext,
  terminalCommandHistory,
  type TerminalCommandRecord,
} from '~/lib/stores/terminal/terminalContext';
import { themeStore as colorScheme } from '~/lib/stores/theme';
import { workbenchStore as bench } from '~/lib/stores/workspace/workbench';
import { classNames as cx } from '~/utils/classNames';

/** Percentage of the workbench column the panel gets when it opens. */
export const DEFAULT_TERMINAL_SIZE = 25;

/** Pixel height of the title bar, which is all that shows while minimized. */
const BAR_PX = 34;
const MINIMIZED = `${BAR_PX}px`;
const OPENED = `${DEFAULT_TERMINAL_SIZE}%`;

/** How many recorded commands the send-to-chat menu offers. */
const RECENT_COMMANDS_SHOWN = 10;

/** Hooks a freshly cleared xterm up to the shell its tab stands for. */
function connectShell(tab: number, xterm: XTerm) {
  if (tab === BUILD_TAB) {
    bench.attachDevrTerminal(xterm);
    return;
  }

  bench.attachTerminal(xterm, tabName(tab));
}

/* ---------------------------------------------------------------- sizing */

/** Panel height management: minimize/restore, and following the store's showTerminal flag. */
function usePanelHeight(visible: boolean) {
  const handle = useRef<PanelHandle>(null);
  const [minimized, setMinimized] = useState(!visible);

  const show = (open: boolean) => {
    handle.current?.resize(open ? OPENED : MINIMIZED);
    bench.toggleTerminal(open);
  };

  // someone else (a shortcut, a command run) toggled the store
  useEffect(() => {
    const panel = handle.current;
    const px = panel?.getSize().inPixels;

    if (panel === null || px === undefined) {
      return;
    }

    if (visible === px <= BAR_PX) {
      panel.resize(visible ? OPENED : MINIMIZED);
    }
  }, [visible]);

  // the person dragged the splitter: report the new state back to the store
  const onResize = (px: number) => {
    const nowMinimized = px <= BAR_PX + 1;
    setMinimized(nowMinimized);

    if (bench.showTerminal.get() === nowMinimized) {
      bench.toggleTerminal(!nowMinimized);
    }
  };

  return { handle, minimized, show, onResize };
}

/* ------------------------------------------------------------------ panel */

export const TerminalTabs = memo(() => {
  const visible = useStore(bench.showTerminal);
  const scheme = useStore(colorScheme);
  const recorded = useStore(terminalCommandHistory);
  const height = usePanelHeight(visible);

  const handles = useRef(new Map<number, TerminalHandle>());
  const [tabs, setTabs] = useState<TabsState>(initialTabs);
  const [ready, setReady] = useState<Map<number, XTerm>>(() => new Map());

  const xtermFor = useCallback((tab: number) => handles.current.get(tab)?.getTerminal(), []);

  const closeShell = (tab: number) => {
    const xterm = xtermFor(tab);

    if (xterm) {
      bench.detachTerminal(xterm);
    }

    handles.current.delete(tab);
    setReady((before) => {
      const after = new Map(before);
      after.delete(tab);

      return after;
    });
    setTabs((before) => closeTab(before, tab));
  };

  const restartShell = () => {
    const xterm = xtermFor(tabs.active);

    if (xterm) {
      xterm.clear();
      xterm.focus();
      connectShell(tabs.active, xterm);
    }
  };

  // theme colours are read when styles load, so repaint on every theme switch
  useEffect(() => colorScheme.subscribe(() => handles.current.forEach((handle) => handle.reloadStyles())), []);

  // extra shells die with the panel; the build shell belongs to the store and lives on
  useEffect(() => {
    const open = handles.current;

    return () => {
      for (const [tab, handle] of open) {
        const xterm = handle.getTerminal();

        if (xterm && tab !== BUILD_TAB) {
          bench.detachTerminal(xterm);
        }
      }
    };
  }, []);

  return (
    <Panel
      panelRef={height.handle}
      minSize={MINIMIZED}
      defaultSize={visible ? DEFAULT_TERMINAL_SIZE : MINIMIZED}
      onResize={({ inPixels }) => height.onResize(inPixels)}
    >
      {height.minimized && <RestoreBar onRestore={() => height.show(true)} />}

      <div className={cx('h-full', height.minimized && 'hidden')}>
        <div className="flex h-full flex-col bg-devr-elements-terminals-background">
          <div
            role="tablist"
            aria-label="Terminals"
            className="flex min-h-[34px] items-center gap-1.5 border-y border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-2"
          >
            {tabs.tabs.map((tab) => (
              <ShellTab
                key={tab}
                label={tabName(tab)}
                selected={tab === tabs.active}
                onPick={() => setTabs((before) => selectTab(before, tab))}
                onDismiss={tab === BUILD_TAB ? undefined : () => closeShell(tab)}
              >
                <SendToChat
                  source={tabName(tab)}
                  readXterm={() => xtermFor(tab)}
                  recorded={commandsForTab(recorded, tab)}
                />
              </ShellTab>
            ))}

            {canOpenTab(tabs) && (
              <ToolbarIcon
                size="md"
                icon="i-ph:plus"
                title="New terminal"
                onClick={() => setTabs((before) => openTab(before))}
              />
            )}
            <ToolbarIcon size="md" icon="i-ph:arrow-clockwise" title="Reset Terminal" onClick={restartShell} />
            <ToolbarIcon
              size="md"
              icon="i-ph:minus"
              title="Minimize terminal"
              className="ml-auto"
              onClick={() => height.show(false)}
            />
          </div>

          {tabs.tabs.map((tab) => (
            <Fragment key={tab}>
              <Terminal
                id={`terminal_${tab}`}
                theme={scheme}
                className={cx(
                  'h-full overflow-hidden',
                  tab === BUILD_TAB ? 'modern-scrollbar-invert' : 'modern-scrollbar',
                  tab !== tabs.active && 'hidden',
                )}
                ref={(handle) => {
                  if (handle) {
                    handles.current.set(tab, handle);
                  }
                }}
                onTerminalReady={(xterm) => {
                  setReady((before) => new Map(before).set(tab, xterm));
                  connectShell(tab, xterm);
                }}
                onTerminalResize={(columns, lines) => bench.onTerminalResize(columns, lines)}
              />
              <TerminalShortcuts terminal={ready.get(tab) ?? null} isActive={tab === tabs.active} />
            </Fragment>
          ))}
        </div>
      </div>
    </Panel>
  );
});

/* ------------------------------------------------------------ title bars */

function RestoreBar(props: { onRestore(): void }) {
  return (
    <div className="flex h-full min-h-[34px] items-center justify-end border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2">
      <button
        type="button"
        title="Expand terminal"
        onClick={props.onRestore}
        className="flex items-center gap-2 rounded-md bg-transparent px-3 py-1 text-sm text-devr-elements-textPrimary hover:bg-devr-elements-terminals-buttonBackground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-devr-elements-focus"
      >
        <span className="i-ph:terminal-window-duotone block text-lg" />
        Terminal
        <span className="i-ph:caret-up block text-sm" />
      </button>
    </div>
  );
}

/** One tab chip; `children` holds its extra controls (the send-to-chat menu). */
type ShellTabProps = PropsWithChildren<{
  label: string;
  selected: boolean;
  onPick(): void;

  /** Absent for the build terminal, which cannot be closed. */
  onDismiss?(): void;
}>;

function ShellTab({ label, selected, children, onPick, onDismiss }: ShellTabProps) {
  const chipLook = selected
    ? 'bg-devr-elements-terminals-buttonBackground hover:text-devr-elements-textPrimary'
    : 'bg-devr-elements-background-depth-2 hover:bg-devr-elements-terminals-buttonBackground';

  return (
    <div className={cx('flex items-center gap-1 rounded-full px-1.5 py-1 text-devr-elements-textSecondary', chipLook)}>
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        onClick={onPick}
        className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap bg-transparent px-1.5 text-sm"
      >
        <span className="i-ph:terminal-window-duotone block text-lg" />
        {label}
      </button>
      {children}
      {onDismiss ? (
        <button
          type="button"
          title={`Close ${label}`}
          aria-label={`Close ${label}`}
          onClick={onDismiss}
          className="rounded-full p-1 bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary hover:bg-devr-elements-item-backgroundActive"
        >
          <span className="i-ph:x block text-xs" />
        </button>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------- send to chat */

/** Every row of the xterm buffer, right-trimmed. */
function bufferRows(xterm: XTerm): string[] {
  const { active } = xterm.buffer;

  return Array.from({ length: active.length }, (_, row) => active.getLine(row)?.translateToString(true) ?? '');
}

function pinCommand(record: TerminalCommandRecord, kind: 'command' | 'error') {
  const { terminalName, command, exitCode, output } = record;
  addTerminalContext({ terminalName, kind, command, exitCode, text: output });
}

const ROW_CLASS =
  'cursor-pointer rounded-md px-3 py-2 text-sm outline-none hover:bg-devr-elements-item-backgroundActive focus:bg-devr-elements-item-backgroundActive';

function Row(props: PropsWithChildren<{ danger?: boolean; onPick(): void }>) {
  return (
    <Menu.Item
      onSelect={props.onPick}
      className={cx(ROW_CLASS, props.danger ? 'text-red-400' : 'text-devr-elements-textPrimary')}
    >
      {props.children}
    </Menu.Item>
  );
}

/** Two overlapping rounded squares: "copy this into the chat". */
function SendGlyph() {
  const stroke = { stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

  return (
    <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" {...stroke}>
      <rect width={12} height={12} x={8} y={8} rx={2} />
      <path d="M4 14V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2M8 16H6a2 2 0 0 1-2-2" />
    </svg>
  );
}

type SendToChatProps = {
  /** The tab's label, recorded on whatever gets pinned. */
  source: string;
  readXterm(): XTerm | undefined;

  /** Devr's commands that ran in this tab, newest first. */
  recorded: TerminalCommandRecord[];
};

function SendToChat({ source, readXterm, recorded }: SendToChatProps) {
  const lastFailure = latestFailure(recorded);

  const pinScrollback = (scope: 'last-lines' | 'session') => {
    const xterm = readXterm();

    if (xterm) {
      addTerminalContext({ terminalName: source, kind: scope, text: scrollbackText(bufferRows(xterm), scope) });
    }
  };

  const pinSelection = () => {
    const picked = readXterm()?.getSelection() ?? '';

    if (picked.trim() === '') {
      notify.info('Select some terminal output first.');
    } else {
      addTerminalContext({ terminalName: source, kind: 'selection', text: picked });
    }
  };

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button
          type="button"
          title={`Add ${source} output to chat`}
          aria-label={`Add ${source} output to chat`}
          className="rounded-md bg-transparent p-1.5 text-devr-elements-textSecondary hover:bg-devr-elements-item-backgroundActive hover:text-devr-elements-textPrimary"
        >
          <SendGlyph />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="start"
          sideOffset={5}
          className="z-50 min-w-[220px] max-h-[70vh] overflow-y-auto p-1 rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 shadow-lg"
        >
          {lastFailure ? (
            <Row danger onPick={() => pinCommand(lastFailure, 'error')}>
              <span className="inline-block mr-2 i-ph:warning-circle" />
              Send error to chat
            </Row>
          ) : null}
          <Row onPick={() => pinScrollback('last-lines')}>Attach last 100 lines</Row>
          <Row onPick={() => pinScrollback('session')}>Attach whole session</Row>
          <Row onPick={pinSelection}>Attach selected output</Row>

          {recorded.length === 0 ? null : (
            <>
              <Menu.Separator className="my-1 h-px bg-devr-elements-borderColor" />
              <div className="px-3 py-1 text-xs text-devr-elements-textTertiary">Recent Devr commands</div>
              {recorded.slice(0, RECENT_COMMANDS_SHOWN).map((record) => {
                const failed = record.exitCode !== 0;

                return (
                  <Row key={record.id} onPick={() => pinCommand(record, 'command')}>
                    <span className={cx('mr-2 inline-block', failed ? 'i-ph:warning text-red-400' : 'i-ph:terminal')} />
                    <span className="inline-block truncate align-bottom max-w-[240px]">
                      {failed ? `${record.command} (exit ${record.exitCode})` : record.command}
                    </span>
                  </Row>
                );
              })}
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
