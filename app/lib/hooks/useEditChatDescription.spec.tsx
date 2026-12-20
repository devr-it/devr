// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { toast } from 'react-toastify';
import { beforeEach, expect, it, vi } from 'vitest';

const persistence = vi.hoisted(() => ({
  db: {} as object | undefined,
  updateChatDescription: vi.fn(async () => undefined),
  getMessagesById: vi.fn(async () => ({ description: 'Stored title' })),
  invalidateChatCache: vi.fn(),
}));

vi.mock('react-toastify', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock('~/lib/persistence', async () => {
  const { atom } = await import('nanostores');

  return {
    get db() {
      return persistence.db;
    },
    chatId: atom<string | undefined>('open-chat'),
    description: atom<string | undefined>('Open title'),
    updateChatDescription: persistence.updateChatDescription,
    getMessagesById: persistence.getMessagesById,
    invalidateChatCache: persistence.invalidateChatCache,
  };
});

const { useEditChatDescription } = await import('./useEditChatDescription');
const { description } = await import('~/lib/persistence');

const submitEvent = () => ({ preventDefault: vi.fn() }) as unknown as React.FormEvent;
const typed = (value: string) => ({ target: { value } }) as React.ChangeEvent<HTMLInputElement>;

beforeEach(() => {
  vi.clearAllMocks();
  persistence.db = {};
  description.set('Open title');
});

it('saves a trimmed Arabic title for the open chat and updates the header', async () => {
  const { result } = renderHook(() => useEditChatDescription({ syncWithGlobalStore: true }));

  act(() => result.current.toggleEditMode());
  act(() => result.current.handleChange(typed('  تطبيق الوقود  ')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(persistence.updateChatDescription).toHaveBeenCalledWith(persistence.db, 'open-chat', 'تطبيق الوقود');
  expect(persistence.invalidateChatCache).toHaveBeenCalled();
  expect(description.get()).toBe('تطبيق الوقود');
  expect(result.current.currentDescription).toBe('تطبيق الوقود');
  expect(result.current.editing).toBe(false);
  expect(toast.success).toHaveBeenCalled();
});

it('renames a sidebar chat by id without touching the header', async () => {
  const { result } = renderHook(() =>
    useEditChatDescription({ initialDescription: 'Old', customChatId: 'other-chat', syncWithGlobalStore: false }),
  );

  act(() => result.current.handleChange(typed('New')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(persistence.updateChatDescription).toHaveBeenCalledWith(persistence.db, 'other-chat', 'New');
  expect(description.get()).toBe('Open title');
});

it('closes without saving when nothing changed, and stays open on an invalid title', async () => {
  const { result } = renderHook(() => useEditChatDescription({ initialDescription: 'Same' }));

  act(() => result.current.toggleEditMode());
  await act(() => result.current.handleSubmit(submitEvent()));
  expect(result.current.editing).toBe(false);

  act(() => result.current.toggleEditMode());
  act(() => result.current.handleChange(typed('   ')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(result.current.editing).toBe(true);
  expect(toast.error).toHaveBeenCalledWith('Description must be between 1 and 100 characters.');
  expect(persistence.updateChatDescription).not.toHaveBeenCalled();
});

it('uses the latest initial description when checking for changes', async () => {
  const { result, rerender } = renderHook(
    (props: { initial: string }) => useEditChatDescription({ initialDescription: props.initial, customChatId: 'c' }),
    { initialProps: { initial: 'First' } },
  );

  rerender({ initial: 'Second' });
  act(() => result.current.handleChange(typed('First')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(persistence.updateChatDescription).toHaveBeenCalledWith(persistence.db, 'c', 'First');
});

it('puts the saved title back when saving fails', async () => {
  persistence.updateChatDescription.mockRejectedValueOnce(new Error('disk full'));

  const { result } = renderHook(() => useEditChatDescription({ initialDescription: 'Old', customChatId: 'c' }));

  act(() => result.current.handleChange(typed('New')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(toast.error).toHaveBeenCalledWith('Failed to update chat description: disk full');
  expect(result.current.currentDescription).toBe('Old');
});

it('says so when chats are not stored', async () => {
  persistence.db = undefined;

  const { result } = renderHook(() => useEditChatDescription({ initialDescription: 'Old', customChatId: 'c' }));

  act(() => result.current.handleChange(typed('New')));
  await act(() => result.current.handleSubmit(submitEvent()));

  expect(toast.error).toHaveBeenCalledWith('Chat persistence is not available');
});

it('on Escape shows the stored title and leaves editing', async () => {
  const { result } = renderHook(() => useEditChatDescription({ initialDescription: 'Old', customChatId: 'c' }));

  act(() => result.current.toggleEditMode());
  act(() => result.current.handleChange(typed('Half typed')));
  await act(() => result.current.handleKeyDown({ key: 'Escape' } as React.KeyboardEvent<HTMLInputElement>));

  expect(persistence.getMessagesById).toHaveBeenCalledWith(persistence.db, 'c');
  expect(result.current.currentDescription).toBe('Stored title');
  expect(result.current.editing).toBe(false);
});
