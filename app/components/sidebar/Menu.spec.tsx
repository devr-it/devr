import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { atom } from 'nanostores';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryItem as RealRow } from './HistoryItem';
import { Menu } from './Menu.client';

const mocks = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  deleteById: vi.fn(async (_db: unknown, _id: string) => undefined),
  duplicate: vi.fn(async (_id: string) => undefined),
  confirm: vi.fn(async (_options: { title: string; description: string }) => true),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  db: { kind: 'indexeddb' } as Record<string, unknown>,
}));

vi.mock('react-toastify', () => ({ toast: mocks.toast }));
vi.mock('~/components/ui/ConfirmHost', () => ({ confirmAction: mocks.confirm }));
vi.mock('~/lib/persistence', async () => {
  const { atom: makeAtom } = await import('nanostores');

  return {
    db: mocks.db,
    chatId: makeAtom<string | undefined>(undefined),
    getAllChatRecords: vi.fn(async () => mocks.records),
    deleteById: mocks.deleteById,
    invalidateChatCache: vi.fn(),
    isServerDatabase: (db: { kind?: string }) => db?.kind === 'team-server',
    migrateChatMessages: (record: unknown) => record,
    getChatHistoryTitle: () => 'Untitled chat',
    useChatHistory: () => ({ duplicateCurrentChat: mocks.duplicate, exportChat: vi.fn() }),
  };
});
vi.mock('./HistoryItem', () => ({
  // A bare row exposing the same callbacks as the real one, typed from it.
  HistoryItem: (props: ComponentProps<typeof RealRow>) => (
    <div data-testid="row">
      <span>{props.item.description}</span>
      {props.selectionMode && props.onToggleSelection ? (
        <input
          type="checkbox"
          aria-label={`select ${props.item.description}`}
          checked={props.isSelected}
          onChange={() => props.onToggleSelection?.(props.item.id)}
        />
      ) : null}
      {props.onDelete ? (
        <button onClick={(event) => props.onDelete?.(event)}>delete {props.item.description}</button>
      ) : null}
      <button onClick={() => props.onDuplicate?.(props.item.id)}>duplicate {props.item.description}</button>
    </div>
  ),
}));
vi.mock('~/components/chat/load-transcript', () => ({
  loadTranscript: vi.fn(async () => undefined),
  transcriptModule: atom({ component: null }),
}));
vi.mock('~/lib/performance/prefetch', () => ({ prefetchComponent: vi.fn() }));
vi.mock('~/components/team/StudioMark', () => ({ StudioMark: () => <span>Devr</span> }));
vi.mock('~/components/team/StudioRail', () => ({ useStudioUser: () => null }));
vi.mock('~/components/ui/ThemeSwitch', () => ({ ThemeSwitch: () => null }));
vi.mock('~/components/ui/SettingsButton', () => ({ HelpButton: () => null }));
vi.mock('~/lib/stores/profile', async () => ({ profileStore: (await import('nanostores')).atom({ username: 'Ada' }) }));
vi.mock('~/components/ui/PersonAvatar', () => ({ PersonAvatar: () => null }));
vi.mock('framer-motion', async () => {
  const { forwardRef } = await import('react');

  const Div = forwardRef<HTMLDivElement, Record<string, unknown>>(
    ({ variants: _v, initial: _i, animate, ...rest }, ref) => (
      <div ref={ref} data-state={animate as string} {...(rest as object)} />
    ),
  );

  return { motion: { div: Div }, cubicBezier: () => (t: number) => t };
});

const message = { id: 'm', role: 'user', parts: [] };
const today = new Date().toISOString();

async function openPanel() {
  render(<Menu />);

  act(() => {
    window.dispatchEvent(new Event('studio:toggle-sidebar'));
  });
  await waitFor(() => expect(screen.queryAllByTestId('row').length).toBeGreaterThan(0));
}

beforeEach(() => {
  mocks.records = [
    { id: '1', urlId: 'shop', description: 'Coffee shop', timestamp: today, messages: [message] },
    { id: '2', urlId: 'inv', description: 'Invoice tool', timestamp: today, messages: [message] },
    { id: '3', urlId: 'empty', description: 'Never started', timestamp: today, messages: [] },
  ];
  mocks.deleteById.mockClear();
  mocks.confirm.mockReset();
  mocks.confirm.mockResolvedValue(true);
  Object.values(mocks.toast).forEach((fn) => fn.mockClear());
});

describe('Menu', () => {
  it('opens on the header event and lists projects that have messages under a date heading', async () => {
    await openPanel();

    expect(screen.getByRole('region', { name: 'Today' })).toBeInTheDocument();
    expect(screen.getAllByTestId('row').map((row) => row.firstChild?.textContent)).toEqual([
      'Coffee shop',
      'Invoice tool',
    ]);
    expect(screen.getByText('Your projects')).toBeInTheDocument();
    expect(screen.queryByText('Never started')).not.toBeInTheDocument();
  });

  it('opens from ?projects=1 and removes the parameter', async () => {
    window.history.replaceState(null, '', '/?projects=1&x=2');
    render(<Menu />);

    await waitFor(() => expect(screen.getAllByTestId('row')).toHaveLength(2));
    expect(window.location.search).toBe('?x=2');
    window.history.replaceState(null, '', '/');
  });

  it('filters by the search box', async () => {
    await openPanel();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'invoice' } });

    await waitFor(() => expect(screen.getAllByTestId('row')).toHaveLength(1));

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No projects match.')).toBeInTheDocument();
  });

  it('deletes a project only after confirmation', async () => {
    await openPanel();

    mocks.confirm.mockResolvedValueOnce(false);
    await act(async () => fireEvent.click(screen.getByText('delete Coffee shop')));
    expect(mocks.deleteById).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByText('delete Coffee shop')));
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ destructive: true, description: expect.stringContaining('Coffee shop') }),
    );
    expect(mocks.deleteById).toHaveBeenCalledWith(mocks.db, '1');
    expect(mocks.toast.success).toHaveBeenCalledWith('Project deleted');
  });

  it('deletes the selected projects together', async () => {
    await openPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Select projects' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Deselect all' })).toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete selected' })));

    const [question] = mocks.confirm.mock.calls[0];
    expect(question.title).toBe('Delete 2 projects?');
    expect(question.description).toContain('Coffee shop and Invoice tool');
    expect(mocks.deleteById.mock.calls.map(([, id]) => id)).toEqual(['1', '2']);
    expect(mocks.toast.success).toHaveBeenCalledWith('2 projects deleted');
    expect(screen.getByRole('button', { name: 'Select projects' })).toBeInTheDocument();
  });

  it('reloads the list after duplicating', async () => {
    await openPanel();

    mocks.records = [
      ...mocks.records,
      { id: '4', urlId: 'copy', description: 'Copy', timestamp: today, messages: [message] },
    ];
    await act(async () => fireEvent.click(screen.getByText('duplicate Coffee shop')));

    expect(mocks.duplicate).toHaveBeenCalledWith('1');
    await waitFor(() => expect(screen.getAllByTestId('row')).toHaveLength(3));
  });

  it('closes from its own button', async () => {
    await openPanel();

    const panel = screen.getByRole('button', { name: 'Hide projects' }).closest('[data-state]')!;
    expect(panel).toHaveAttribute('data-state', 'shown');

    fireEvent.click(within(panel as HTMLElement).getByRole('button', { name: 'Hide projects' }));
    expect(panel).toHaveAttribute('data-state', 'hidden');
  });

  describe('in a team', () => {
    beforeEach(() => {
      mocks.records = [
        { id: '1', description: 'Mine', ownerId: 'me', access: 'owner', timestamp: today, messages: [message] },
        { id: '2', description: 'Theirs', ownerId: 'else', access: 'edit', timestamp: today, messages: [message] },
        { id: '3', description: 'Nobody’s', access: 'owner', timestamp: today, messages: [message] },
      ];
    });

    afterEach(() => {
      delete mocks.db.user;
      mocks.db.kind = 'indexeddb';
    });

    const signIn = (role: string) => {
      mocks.db.kind = 'team-server';
      mocks.db.user = { id: 'me', role, name: 'Ada', email: 'ada@example.com' };
    };

    it('lets a member delete only their own projects, alone or together', async () => {
      signIn('member');
      await openPanel();

      expect(screen.getAllByText(/^delete /).map((button) => button.textContent)).toEqual(['delete Mine']);

      fireEvent.click(screen.getByRole('button', { name: 'Select projects' }));
      expect(screen.getAllByRole('checkbox')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete selected' })));

      expect(mocks.deleteById.mock.calls.map(([, id]) => id)).toEqual(['1']);
    });

    it('has no selecting when there is nothing the member may delete', async () => {
      signIn('member');
      mocks.records = mocks.records.slice(1);
      await openPanel();

      expect(screen.queryByRole('button', { name: 'Select projects' })).toBeNull();
    });

    it('lets an admin delete any', async () => {
      signIn('admin');
      await openPanel();

      expect(screen.getAllByText(/^delete /)).toHaveLength(3);
    });
  });
});
