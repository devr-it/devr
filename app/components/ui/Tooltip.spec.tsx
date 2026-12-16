import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import WithTooltip, { Tooltip } from './Tooltip';

describe('WithTooltip', () => {
  it('describes its child when it gets keyboard focus', async () => {
    render(
      <WithTooltip tooltip="Rename chat">
        <button type="button">Edit</button>
      </WithTooltip>,
    );

    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.focus(screen.getByRole('button', { name: 'Edit' }));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Rename chat');
  });

  it('applies the width cap and extra classes to the bubble', async () => {
    render(
      <WithTooltip tooltip="Wide" maxWidth={120} className="extra-class">
        <button type="button">Hover me</button>
      </WithTooltip>,
    );

    fireEvent.focus(screen.getByRole('button'));
    await screen.findByRole('tooltip');

    const bubble = document.querySelector('[data-side]') as HTMLElement;

    expect(bubble).toHaveClass('extra-class');
    expect(bubble.style.maxWidth).toBe('120px');
  });
});

describe('Tooltip', () => {
  it('shows its content on focus', async () => {
    render(
      <Tooltip content="Copy code" delayDuration={0}>
        <button type="button">Copy</button>
      </Tooltip>,
    );

    fireEvent.focus(screen.getByRole('button'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Copy code');
  });
});
