import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LockManager } from './LockManager';

const { files, unlockFile, unlockFolder, toast } = await vi.hoisted(async () => {
  const { map } = await import('nanostores');

  return {
    files: map<Record<string, { type: string; isLocked?: boolean }>>({}),
    unlockFile: vi.fn(),
    unlockFolder: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() },
  };
});

vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: { files, unlockFile, unlockFolder } }));
vi.mock('react-toastify', () => ({ toast }));

describe('LockManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    files.set({
      '/home/project/src/app.ts': { type: 'file', isLocked: true },
      '/home/project/docs': { type: 'folder', isLocked: true },
      '/home/project/free.ts': { type: 'file', isLocked: false },
    });
  });

  it('lists locked items relative to the project and follows the store without polling', () => {
    render(<LockManager />);

    expect(screen.getByText('src/app.ts')).toBeInTheDocument();
    expect(screen.getByText('docs')).toBeInTheDocument();
    expect(screen.queryByText('free.ts')).not.toBeInTheDocument();

    act(() => files.setKey('/home/project/free.ts', { type: 'file', isLocked: true }));
    expect(screen.getByText('free.ts')).toBeInTheDocument();
    expect(screen.getByText(/3 items/)).toBeInTheDocument();
  });

  it('unlocks one item with the right store call', () => {
    render(<LockManager />);

    fireEvent.click(screen.getByLabelText('Unlock docs'));
    fireEvent.click(screen.getByLabelText('Unlock src/app.ts'));

    expect(unlockFolder).toHaveBeenCalledWith('/home/project/docs');
    expect(unlockFile).toHaveBeenCalledWith('/home/project/src/app.ts');
    expect(toast.success).toHaveBeenCalledWith('docs unlocked');
  });

  it('unlocks only the selected rows that are still visible', () => {
    render(<LockManager />);

    fireEvent.click(screen.getByLabelText('Select all items'));
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();

    // Filtering hides the folder; it must not be unlocked with the rest.
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'files' } });
    expect(screen.getByText(/1 selected/)).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Unlock all selected items'));

    expect(unlockFile).toHaveBeenCalledExactlyOnceWith('/home/project/src/app.ts');
    expect(unlockFolder).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Unlocked 1 item.');
  });
});
