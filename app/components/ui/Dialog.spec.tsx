import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmationDialog, Dialog, DialogDescription, DialogRoot, DialogTitle } from './Dialog';

describe('Dialog', () => {
  it('renders title, description and content when open', () => {
    render(
      <DialogRoot open>
        <Dialog>
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a new name.</DialogDescription>
          <p>body</p>
        </Dialog>
      </DialogRoot>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Rename');
    expect(dialog).toHaveAccessibleDescription('Pick a new name.');
    expect(screen.getByText('body')).toBeInTheDocument();
  });

  it('renders nothing when closed', () => {
    render(
      <DialogRoot open={false}>
        <Dialog>
          <DialogTitle>Hidden</DialogTitle>
        </Dialog>
      </DialogRoot>,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('calls onClose and the root from the close button', () => {
    const onClose = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <DialogRoot open onOpenChange={onOpenChange}>
        <Dialog onClose={onClose}>
          <DialogTitle>Title</DialogTitle>
        </Dialog>
      </DialogRoot>,
    );

    fireEvent.click(screen.getByTitle('Close'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('can hide the close button and report backdrop clicks', () => {
    const onBackdrop = vi.fn();
    render(
      <DialogRoot open>
        <Dialog showCloseButton={false} onBackdrop={onBackdrop} backdropClassName="test-backdrop">
          <DialogTitle>Title</DialogTitle>
        </Dialog>
      </DialogRoot>,
    );

    expect(screen.queryByTitle('Close')).toBeNull();
    fireEvent.click(document.querySelector('.test-backdrop')!);
    expect(onBackdrop).toHaveBeenCalledTimes(1);
  });
});

describe('ConfirmationDialog', () => {
  it('confirms or cancels', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmationDialog
        isOpen
        title="Delete chat?"
        description={'Line one\nLine two'}
        onConfirm={onConfirm}
        onClose={onClose}
        confirmLabel="Delete"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('waits for the typed phrase before confirming, by click or Enter', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmationDialog
        isOpen
        title="Delete project"
        description="This can't be undone."
        typeToConfirm="my-app"
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const confirm = screen.getByRole('button', { name: 'Delete' });
    const input = screen.getByLabelText('Type my-app to confirm');

    expect(confirm).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'my-app' } });
    expect(confirm).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('locks both buttons while loading', () => {
    render(
      <ConfirmationDialog isOpen isLoading title="Working" description="" onConfirm={vi.fn()} onClose={vi.fn()} />,
    );

    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });
});
