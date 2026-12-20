import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Workbench } from './Workbench.client';
import { TOGGLE_TERMINAL_EVENT } from '~/components/team/studio-events';
import { rememberAccess, sharedSandbox, showAccessFor } from '~/lib/stores/collab';
import { chatStore } from '~/lib/stores/conversation/chat';
import { visualFileChange } from '~/lib/stores/workspace/visual-edits';

const store = await vi.hoisted(async () => {
  const { atom } = await import('nanostores');
  const { vi } = await import('vitest');

  const currentView = atom<string>('code');
  const userSelectedView = atom<string | undefined>(undefined);
  const showTerminal = atom(false);

  return {
    showWorkbench: atom(true),
    showTerminal,
    currentView,
    userSelectedView,
    previews: atom<unknown[]>([]),
    files: atom({}),
    selectedFile: atom<string | undefined>(undefined),
    currentDocument: atom(undefined),
    unsavedFiles: atom(new Set<string>()),
    setDocuments: vi.fn(),
    setSelectedFile: vi.fn<(path: string | undefined) => void>(),
    toggleTerminal: vi.fn(() => showTerminal.set(!showTerminal.get())),
    selectWorkbenchView: vi.fn((view: string, how: { userInitiated?: boolean } = {}) => {
      // Only a person's own pick is remembered; automatic switches just change the view.
      if (how.userInitiated) {
        userSelectedView.set(view);
      }

      currentView.set(view);
    }),
  };
});

/* The real store boots a runtime; the panel only uses these members. */
vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: store }));

/* The panes and drawers have their own specs; here they only say which one is mounted. */
vi.mock('./EditorPanel', () => ({ EditorPanel: () => <div>editor pane</div> }));
vi.mock('./DiffView', () => ({ DiffView: () => <div>changes pane</div> }));
vi.mock('./Preview', () => ({ Preview: () => <div>preview pane</div> }));
vi.mock('./terminal/TerminalTabs', () => ({ DEFAULT_TERMINAL_SIZE: 25, TerminalTabs: () => null }));
vi.mock('~/components/workbench/WorkspacePanels', () => ({
  DataPanel: () => <div>data pane</div>,
  SettingsPanel: () => <div>settings pane</div>,
}));
vi.mock('./WorkbenchMenu', () => ({ WorkbenchMenu: () => <button type="button">More actions</button> }));
vi.mock('~/components/workbench/SplitHandle', () => ({ SplitHandle: () => null }));
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => null,
}));

beforeEach(() => {
  store.showWorkbench.set(true);
  store.showTerminal.set(false);
  store.currentView.set('code');
  store.userSelectedView.set(undefined);
  store.previews.set([]);
  chatStore.setKey('showChat', true);
  vi.clearAllMocks();
});

afterEach(() => {
  visualFileChange.set(null);
});

const shownView = () => store.currentView.get();

describe('Workbench', () => {
  it('stays out of the way until a chat starts', () => {
    const { container } = render(<Workbench chatStarted={false} />);

    expect(container.childElementCount).toBe(0);
  });

  it('switches tabs as the person picks them, and remembers the choice', async () => {
    render(<Workbench chatStarted />);

    expect(screen.getByText('editor pane')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Changes'));

    expect(store.selectWorkbenchView).toHaveBeenCalledWith('diff', { userInitiated: true });
    expect(await screen.findByText('changes pane')).toBeInTheDocument();
    expect(screen.getByText('File Changes')).toBeInTheDocument();
  });

  it('opens Data and Settings over the panes', () => {
    render(<Workbench chatStarted />);

    fireEvent.click(screen.getByText('Data'));
    expect(screen.getByText('data pane')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Settings'));
    expect(screen.getByText('settings pane')).toBeInTheDocument();
    expect(screen.queryByText('data pane')).not.toBeInTheDocument();
  });

  it('moves to the preview once when the app first serves', async () => {
    render(<Workbench chatStarted />);

    act(() => store.previews.set([{ port: 3000 }]));

    expect(shownView()).toBe('preview');
    expect(await screen.findByText('preview pane')).toBeInTheDocument();
  });

  it('leaves a tab the person picked when the app starts serving', () => {
    render(<Workbench chatStarted />);

    fireEvent.click(screen.getByText('Code'));
    act(() => store.previews.set([{ port: 3000 }]));

    expect(shownView()).toBe('code');
  });

  it('honours an explicit request for the preview after the person picked another tab', () => {
    render(<Workbench chatStarted />);

    fireEvent.click(screen.getByText('Code'));
    act(() => store.currentView.set('preview'));

    expect(shownView()).toBe('preview');
  });

  it('toggles the logs from its button and from the command palette', () => {
    render(<Workbench chatStarted />);

    const logs = screen.getByRole('button', { name: 'Logs' });
    fireEvent.click(logs);
    expect(logs).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      window.dispatchEvent(new Event(TOGGLE_TERMINAL_EVENT));
    });
    expect(logs).toHaveAttribute('aria-pressed', 'false');
  });

  it('hides the chat to focus on the app, and closes', () => {
    render(<Workbench chatStarted />);

    fireEvent.click(screen.getByRole('button', { name: 'Focus on the app' }));
    expect(chatStore.get().showChat).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(store.showWorkbench.get()).toBe(false);

    // Closing with the chat hidden brings the chat back, so the screen is never empty.
    expect(chatStore.get().showChat).toBe(true);
  });

  it('marks the page as a workspace while open', () => {
    const { unmount } = render(<Workbench chatStarted />);
    expect(document.documentElement.dataset.workspace).toBe('');

    act(() => store.showWorkbench.set(false));
    expect(document.documentElement.dataset.workspace).toBeUndefined();

    act(() => store.showWorkbench.set(true));
    unmount();
    expect(document.documentElement.dataset.workspace).toBeUndefined();
  });

  it('counts visual edits from the preview as file changes', () => {
    render(<Workbench chatStarted />);
    fireEvent.click(screen.getByText('Changes'));

    act(() => {
      visualFileChange.set({ path: '/home/project/src/App.tsx', before: 'a', after: 'b', label: 'Text', at: 1 });
    });
    act(() => {
      visualFileChange.set({ path: '/home/project/src/App.css', before: 'x', after: 'y', label: 'Colour', at: 2 });
    });

    expect(screen.getByLabelText('2 changed')).toBeInTheDocument();
  });

  it('has no logs or terminal for a viewer of a shared sandbox', () => {
    rememberAccess({ chatId: 'shared', access: 'view' });
    showAccessFor('shared');
    sharedSandbox.set(true);

    const { unmount } = render(<Workbench chatStarted />);
    expect(screen.queryByText('Logs')).toBeNull();
    unmount();

    // In the browser's own runtime the copy is theirs to run.
    sharedSandbox.set(false);
    render(<Workbench chatStarted />);
    expect(screen.getByText('Logs')).toBeInTheDocument();
    showAccessFor(undefined);
  });
});
