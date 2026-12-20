import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PortDropdown } from './PortDropdown';
import type { PreviewInfo } from '~/lib/stores/preview/previews';

const previews = [5173, 3000].map((port) => ({
  port,
  ready: true,
  baseUrl: `http://localhost:${port}`,
})) as PreviewInfo[];

function Harness({ onPick, onPicked }: { onPick: (index: number) => void; onPicked: (value: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  return (
    <div>
      <span>outside</span>
      <PortDropdown
        previews={previews}
        activePreviewIndex={active}
        isDropdownOpen={open}
        setIsDropdownOpen={setOpen}
        setActivePreviewIndex={(index) => {
          onPick(index);
          setActive(index);
        }}
        setHasSelectedPreview={onPicked}
      />
    </div>
  );
}

describe('PortDropdown', () => {
  it('shows the active port and lists every port lowest first', () => {
    render(<Harness onPick={vi.fn()} onPicked={vi.fn()} />);

    const trigger = screen.getByRole('button');
    expect(trigger).toHaveTextContent('5173');

    fireEvent.click(trigger);
    expect(screen.getByText('Ports')).toBeInTheDocument();

    const rows = screen.getAllByText(/^(3000|5173)$/).filter((node) => node.closest('.dropdown-animation'));
    expect(rows.map((node) => node.textContent)).toEqual(['3000', '5173']);
  });

  it('selects by original index, closes and reports the pick', () => {
    const onPick = vi.fn();
    const onPicked = vi.fn();
    render(<Harness onPick={onPick} onPicked={onPicked} />);

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByText('3000'));

    expect(onPick).toHaveBeenCalledWith(1);
    expect(onPicked).toHaveBeenCalledWith(true);
    expect(screen.queryByText('Ports')).toBeNull();
    expect(screen.getByRole('button')).toHaveTextContent('3000');
  });

  it('closes on a press outside, not inside', () => {
    render(<Harness onPick={vi.fn()} onPicked={vi.fn()} />);

    fireEvent.click(screen.getByRole('button'));
    fireEvent.mouseDown(screen.getByText('Ports'));
    expect(screen.getByText('Ports')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText('outside'));
    expect(screen.queryByText('Ports')).toBeNull();
  });

  it('shows only the plug when no preview is selected', () => {
    render(
      <PortDropdown
        previews={[]}
        activePreviewIndex={0}
        isDropdownOpen={false}
        setIsDropdownOpen={vi.fn()}
        setActivePreviewIndex={vi.fn()}
        setHasSelectedPreview={vi.fn()}
      />,
    );

    expect(screen.getByRole('button').textContent).toBe('');
  });
});
