import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ColorSchemeDialog } from './ColorSchemeDialog';
import { defaultDesignScheme, type DesignScheme } from '~/types/design-scheme';

const saved: DesignScheme = { palette: { primary: '#112233' }, features: ['shadow'], font: ['serif'] };

function open(props: Partial<Parameters<typeof ColorSchemeDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const setDesignScheme = vi.fn();

  const view = render(
    <ColorSchemeDialog
      open
      onOpenChange={onOpenChange}
      setDesignScheme={setDesignScheme}
      designScheme={saved}
      {...props}
    />,
  );

  return { onOpenChange, setDesignScheme, ...view };
}

describe('ColorSchemeDialog', () => {
  it('shows the saved colours merged with the defaults', () => {
    open();

    expect(screen.getByRole('dialog')).toHaveAccessibleName('Design Palette & Features');
    expect(screen.getByLabelText('Change Primary color')).toHaveValue('#112233');
    expect(screen.getByLabelText('Change Accent color')).toHaveValue(defaultDesignScheme.palette.accent);
    expect(screen.getByText('11 colors • 1 fonts • 1 features')).toBeInTheDocument();
  });

  it('saves edited colours, fonts and features, then closes', () => {
    const { setDesignScheme, onOpenChange } = open();

    fireEvent.change(screen.getByLabelText('Change Primary color'), { target: { value: '#ff0000' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Typography' }));
    fireEvent.click(screen.getByRole('button', { name: /Monospace/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Aa Serif' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Features' }));
    fireEvent.click(screen.getByRole('button', { name: /Rounded Corners/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(setDesignScheme).toHaveBeenCalledExactlyOnceWith({
      palette: { ...defaultDesignScheme.palette, primary: '#ff0000' },
      font: ['monospace'],
      features: ['shadow', 'rounded'],
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('marks the selected options as pressed', () => {
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Features' }));

    expect(screen.getByRole('tab', { name: 'Features' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /Soft Shadow/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Subtle Border/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('resets to the default scheme', () => {
    const { setDesignScheme } = open();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(setDesignScheme).toHaveBeenCalledWith(defaultDesignScheme);
  });

  it('discards unsaved edits on cancel', () => {
    const { setDesignScheme, onOpenChange, rerender } = open();

    fireEvent.change(screen.getByLabelText('Change Primary color'), { target: { value: '#ff0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(setDesignScheme).not.toHaveBeenCalled();

    const props = { onOpenChange, setDesignScheme, designScheme: saved };
    rerender(<ColorSchemeDialog open={false} {...props} />);
    rerender(<ColorSchemeDialog open {...props} />);

    expect(screen.getByLabelText('Change Primary color')).toHaveValue('#112233');
  });

  it('starts from the defaults without a saved scheme', () => {
    open({ designScheme: undefined });

    expect(screen.getByLabelText('Change Primary color')).toHaveValue(
      defaultDesignScheme.palette.primary.toLowerCase(),
    );
  });
});
