import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeBlock } from './CodeBlock';

const { highlightCode, toastError } = vi.hoisted(() => ({
  highlightCode: vi.fn(
    async (code: string, language: string) => `<pre class="shiki ${language}"><code>${code}</code></pre>`,
  ),
  toastError: vi.fn(),
}));

vi.mock('~/utils/syntax-highlighter-client', () => ({ highlightCode }));
vi.mock('react-toastify', () => ({ toast: { error: toastError } }));

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

describe('CodeBlock', () => {
  it('highlights code once it has finished streaming', async () => {
    const { container } = render(<CodeBlock code="const a = 1;" language="typescript" />);

    await waitFor(() => expect(container.querySelector('pre.typescript')).not.toBeNull());
    expect(highlightCode).toHaveBeenCalledWith('const a = 1;', 'typescript', 'dark-plus');
  });

  it('does not highlight while streaming, and escapes the raw code', () => {
    const { container } = render(<CodeBlock code="<b>bold</b>" language="html" isStreaming />);

    expect(highlightCode).not.toHaveBeenCalled();
    expect(container.querySelector('b')).toBeNull();
    expect(container).toHaveTextContent('<b>bold</b>');
  });

  it('shows plain-text languages as they are, without the highlighter', () => {
    const { container } = render(<CodeBlock code="just text" language="text" />);

    expect(highlightCode).not.toHaveBeenCalled();
    expect(container.querySelector('pre code')).toHaveTextContent('just text');
  });

  it('copies the code and says so for a moment', async () => {
    vi.useFakeTimers();

    try {
      render(<CodeBlock code="echo hi" language="text" />);

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      });

      expect(writeText).toHaveBeenCalledWith('echo hi');
      expect(screen.getByRole('status')).toHaveTextContent('Copied');

      act(() => vi.advanceTimersByTime(2000));

      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a copy the browser refused instead of claiming success', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<CodeBlock code="x" language="text" />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    });

    expect(toastError).toHaveBeenCalledWith('Could not copy the code');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('has no copy button when copying is disabled', () => {
    render(<CodeBlock code="x" language="text" disableCopy />);

    expect(screen.queryByRole('button')).toBeNull();
  });
});
