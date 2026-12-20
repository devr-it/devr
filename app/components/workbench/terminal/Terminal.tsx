import '@xterm/xterm/css/xterm.css';
import { FitAddon as FitToHost } from '@xterm/addon-fit';
import { WebLinksAddon as ClickableLinks } from '@xterm/addon-web-links';
import { Terminal as Xterm } from '@xterm/xterm';
import { forwardRef, memo, useEffect, useImperativeHandle, useRef } from 'react';
import { terminalOptions, themeOverrides } from './terminal-options';
import { getTerminalTheme as pageTerminalTheme } from './theme';
import type { Theme as AppTheme } from '~/lib/stores/theme';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('XtermView');

/** How long to wait before a second attempt when xterm cannot open on the first try. */
const REOPEN_DELAY_MS = 100;

/** Runs one xterm step, logging instead of throwing when it fails. */
function guarded(step: 'open' | 'resize' | 'cleanup', id: string, run: () => void): void {
  try {
    run();
  } catch (problem) {
    log.error(`Terminal [${id}] ${step} failed`, problem);
  }
}

/** What the parent can do with a mounted terminal. */
export type TerminalRef = {
  /** Re-reads the page colours, e.g. after the theme stylesheet changed. */
  reloadStyles(): void;

  /** The xterm instance, once mounted. */
  getTerminal(): Xterm | undefined;
};

export type TerminalProps = {
  id: string;
  theme: AppTheme;
  className?: string;
  readonly?: boolean;

  /** Called once the xterm instance is open. */
  onTerminalReady?(xterm: Xterm): void;

  /** Called after every refit with the new grid size. */
  onTerminalResize?(columns: number, rowCount: number): void;
};

/**
 * One xterm.js terminal that fills its element and refits whenever the
 * element changes size. The xterm instance lives as long as the component;
 * `theme` and `readonly` are applied to it in place.
 */
const TerminalView = forwardRef<TerminalRef, TerminalProps>((props, handle) => {
  const { id, theme, className, readonly } = props;
  const mountPoint = useRef<HTMLDivElement>(null);
  const instance = useRef<Xterm>(undefined);

  // Callbacks are read through a ref so a new identity never rebuilds the terminal.
  const latest = useRef(props);
  latest.current = props;

  const currentTheme = () => pageTerminalTheme(themeOverrides(latest.current.readonly));

  useEffect(() => {
    const element = mountPoint.current;

    if (element === null) {
      return undefined;
    }

    const term = new Xterm(terminalOptions(readonly, currentTheme()));
    const fitter = new FitToHost();
    instance.current = term;

    for (const addon of [fitter, new ClickableLinks()]) {
      term.loadAddon(addon);
    }

    let reopen: ReturnType<typeof setTimeout> | undefined;

    try {
      term.open(element);
    } catch (problem) {
      log.error(`Could not open terminal [${id}], retrying`, problem);
      reopen = setTimeout(
        () =>
          guarded('open', id, () => {
            term.open(element);
            fitter.fit();
          }),
        REOPEN_DELAY_MS,
      );
    }

    const sizeWatcher = new ResizeObserver(() =>
      guarded('resize', id, () => {
        fitter.fit();
        latest.current.onTerminalResize?.(term.cols, term.rows);
      }),
    );
    sizeWatcher.observe(element);

    log.debug(`Terminal [${id}] attached`);
    latest.current.onTerminalReady?.(term);

    return () => {
      clearTimeout(reopen);
      sizeWatcher.disconnect();
      guarded('cleanup', id, () => term.dispose());
      instance.current = undefined;
    };
  }, []); // Built once; theme and readonly are applied by the effect below.

  useEffect(() => {
    const term = instance.current;

    if (term) {
      term.options.disableStdin = readonly === true;
      term.options.theme = currentTheme();
    }
  }, [readonly, theme]);

  useImperativeHandle(
    handle,
    (): TerminalRef => ({
      getTerminal: () => instance.current,
      reloadStyles() {
        if (instance.current) {
          instance.current.options.theme = currentTheme();
        }
      },
    }),
    [readonly],
  );

  return <div ref={mountPoint} className={className} />;
});

export const Terminal = memo(TerminalView);
