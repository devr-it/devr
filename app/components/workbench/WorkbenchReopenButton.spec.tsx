import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchReopenButton } from './WorkbenchReopenButton';

describe('reopen-workbench control', () => {
  it('is a labelled button that calls back once per press', () => {
    const reopen = vi.fn();
    render(<WorkbenchReopenButton onClick={reopen} />);

    const control = screen.getByRole('button', { name: /open workbench/i });
    fireEvent.click(control);

    expect(reopen).toHaveBeenCalledTimes(1);
    expect(control.getAttribute('type')).toBe('button');
  });
});
