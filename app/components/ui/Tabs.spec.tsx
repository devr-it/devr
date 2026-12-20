import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { tabPanelProps, Tabs } from './Tabs';

const ITEMS = [
  { id: 'members', label: 'Members', count: 5 },
  { id: 'connections', label: 'Connections' },
  { id: 'activity', label: 'Activity' },
] as const;

type Id = (typeof ITEMS)[number]['id'];

function Harness({ start = 'members' as Id }) {
  const [selected, setSelected] = useState<Id>(start);

  return (
    <>
      <Tabs items={ITEMS} selected={selected} onSelect={setSelected} label="Team" idPrefix="t" />
      <div {...tabPanelProps('t', selected)}>{selected} panel</div>
    </>
  );
}

describe('Tabs', () => {
  it('is a labelled tablist with one selected tab in the Tab order', () => {
    render(<Harness />);

    expect(screen.getByRole('tablist', { name: 'Team' })).toBeInTheDocument();

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    expect(tabs[0]).toHaveTextContent('Members5');
  });

  it('links each tab and the panel', () => {
    render(<Harness start="activity" />);

    const panel = screen.getByRole('tabpanel');
    const selected = screen.getByRole('tab', { selected: true });
    expect(panel).toHaveAttribute('aria-labelledby', selected.id);
    expect(selected).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveTextContent('activity panel');
  });

  it('moves focus and selection with the arrow keys, Home and End', () => {
    render(<Harness />);

    const [members, connections, activity] = screen.getAllByRole('tab');
    members.focus();

    fireEvent.keyDown(members, { key: 'ArrowRight' });
    expect(connections).toHaveFocus();
    expect(connections).toHaveAttribute('aria-selected', 'true');
    expect(connections).toHaveAttribute('tabindex', '0');
    expect(members).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(connections, { key: 'End' });
    expect(activity).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('activity panel');

    fireEvent.keyDown(activity, { key: 'ArrowRight' });
    expect(members).toHaveFocus();

    fireEvent.keyDown(members, { key: 'ArrowLeft' });
    expect(activity).toHaveFocus();

    fireEvent.keyDown(activity, { key: 'Home' });
    expect(members).toHaveAttribute('aria-selected', 'true');
  });

  it('selects on click', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
  });
});
