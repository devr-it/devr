import { fireEvent, render, screen } from '@testing-library/react';
import { atom } from 'nanostores';
import { forwardRef, useEffect, useImperativeHandle } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  showTerminal: undefined as unknown as ReturnType<typeof atom<boolean>>,
  toggleTerminal: vi.fn(),
  attachDevrTerminal: vi.fn(),
  attachTerminal: vi.fn(),
  detachTerminal: vi.fn(),
  onTerminalResize: vi.fn(),
}));

vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: store }));

vi.mock('react-resizable-panels', () => ({
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('./TerminalManager', () => ({ TerminalManager: () => null }));

vi.mock('./Terminal', () => ({
  Terminal: forwardRef(
    (
      { id, className, onTerminalReady }: { id: string; className?: string; onTerminalReady?: (t: unknown) => void },
      ref,
    ) => {
      const xterm = { id, clear: vi.fn(), focus: vi.fn() };

      useImperativeHandle(ref, () => ({ getTerminal: () => xterm, reloadStyles: vi.fn() }));
      useEffect(() => onTerminalReady?.(xterm), []);

      return <div data-testid={id} className={className} />;
    },
  ),
}));

const { TerminalTabs } = await import('./TerminalTabs');

beforeEach(() => {
  vi.clearAllMocks();
  store.showTerminal = atom(true);
});

const tabs = () => screen.getAllByRole('tab').map((tab) => tab.textContent);

describe('TerminalTabs', () => {
  it('starts the build shell in the first terminal', () => {
    render(<TerminalTabs />);

    expect(tabs()).toEqual(['Terminal']);
    expect(store.attachDevrTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal_0' }));
    expect(screen.queryByLabelText('Close Terminal')).toBeNull();
  });

  it('opens, switches and closes extra terminals without renaming the others', () => {
    render(<TerminalTabs />);

    fireEvent.click(screen.getByTitle('New terminal'));
    fireEvent.click(screen.getByTitle('New terminal'));
    expect(tabs()).toEqual(['Terminal', 'Terminal 1', 'Terminal 2']);
    expect(store.attachTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal_1' }), 'Terminal 1');
    expect(screen.getByTestId('terminal_2')).not.toHaveClass('hidden');
    expect(screen.getByTestId('terminal_0')).toHaveClass('hidden');

    fireEvent.click(screen.getByText('Terminal 1'));
    expect(screen.getByTestId('terminal_1')).not.toHaveClass('hidden');

    fireEvent.click(screen.getByLabelText('Close Terminal 1'));
    expect(store.detachTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal_1' }));
    expect(tabs()).toEqual(['Terminal', 'Terminal 2']);
    expect(screen.queryByTestId('terminal_1')).toBeNull();
    expect(screen.getByTestId('terminal_0')).not.toHaveClass('hidden');
  });

  it('allows three extra terminals at most', () => {
    render(<TerminalTabs />);

    for (let count = 0; count < 3; count++) {
      fireEvent.click(screen.getByTitle('New terminal'));
    }

    expect(tabs()).toHaveLength(4);
    expect(screen.queryByTitle('New terminal')).toBeNull();
  });

  it('restarts the shell of the active terminal on reset', () => {
    render(<TerminalTabs />);
    fireEvent.click(screen.getByTitle('New terminal'));
    store.attachTerminal.mockClear();

    fireEvent.click(screen.getByTitle('Reset Terminal'));
    expect(store.attachTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal_1' }), 'Terminal 1');

    fireEvent.click(screen.getByText('Terminal'));
    fireEvent.click(screen.getByTitle('Reset Terminal'));
    expect(store.attachDevrTerminal).toHaveBeenCalledTimes(2);
  });

  it('hides the terminal when minimized', () => {
    render(<TerminalTabs />);

    fireEvent.click(screen.getByTitle('Minimize terminal'));
    expect(store.toggleTerminal).toHaveBeenCalledWith(false);
  });

  it('shows only the expand bar when the terminal starts hidden', () => {
    store.showTerminal = atom(false);
    render(<TerminalTabs />);

    fireEvent.click(screen.getByTitle('Expand terminal'));
    expect(store.toggleTerminal).toHaveBeenCalledWith(true);
  });

  it('detaches the extra shells, not the build shell, when the panel goes away', () => {
    const { unmount } = render(<TerminalTabs />);
    fireEvent.click(screen.getByTitle('New terminal'));

    unmount();
    expect(store.detachTerminal).toHaveBeenCalledTimes(1);
    expect(store.detachTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal_1' }));
  });
});
