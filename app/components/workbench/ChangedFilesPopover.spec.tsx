import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangedFilesPopover } from './ChangedFilesPopover';
import type { FileHistory } from '~/types/actions';

const toasts = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock('react-toastify', () => ({ toast: toasts }));

const history = (before: string, after: string): FileHistory => ({
  originalContent: before,
  lastModified: 0,
  changes: [],
  versions: [{ timestamp: 0, content: after }],
});

const changed = {
  '/home/project/src/App.tsx': history('a\nb\n', 'a\nB\nc\n'),
  '/home/project/src/styles.css': history('x\n', 'x\n'),
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  toasts.mockClear();
  toasts.error.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ChangedFilesPopover', () => {
  it('counts the changed files and lists them with their line stats', () => {
    render(<ChangedFilesPopover fileHistory={changed} onSelectFile={vi.fn()} />);

    expect(screen.getByLabelText('2 changed')).toBeInTheDocument();
    fireEvent.click(screen.getByText('File Changes'));

    expect(screen.getByText('App.tsx')).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();
    expect(screen.getByText('styles.css')).toBeInTheDocument();
  });

  it('shows no counter and an empty note with nothing changed', () => {
    render(<ChangedFilesPopover fileHistory={{}} onSelectFile={vi.fn()} />);

    expect(screen.queryByLabelText(/changed/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('File Changes'));
    expect(screen.getByText('No modified files')).toBeInTheDocument();
    expect(screen.queryByText('Copy File List')).not.toBeInTheDocument();
  });

  it('filters once typing settles, and opens a file', () => {
    const onSelectFile = vi.fn();
    render(<ChangedFilesPopover fileHistory={changed} onSelectFile={onSelectFile} />);
    fireEvent.click(screen.getByText('File Changes'));

    fireEvent.change(screen.getByPlaceholderText('Search files...'), { target: { value: 'CSS' } });
    expect(screen.getByText('App.tsx')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByText('App.tsx')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('styles.css'));
    expect(onSelectFile).toHaveBeenCalledWith('/home/project/src/styles.css');
  });

  it('copies the listed paths, and says so when the clipboard refuses', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    render(<ChangedFilesPopover fileHistory={changed} onSelectFile={vi.fn()} />);
    fireEvent.click(screen.getByText('File Changes'));

    await act(async () => {
      fireEvent.click(screen.getByText('Copy File List'));
    });
    expect(writeText).toHaveBeenCalledWith('/home/project/src/App.tsx\n/home/project/src/styles.css');
    expect(toasts).toHaveBeenCalledWith('File list copied to clipboard', expect.anything());

    await act(async () => {
      fireEvent.click(screen.getByText('Copy File List'));
    });
    expect(toasts.error).toHaveBeenCalledWith('Could not copy the file list');
  });
});
