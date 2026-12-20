import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { HistoryItem } from './HistoryItem';
import type { ChatHistoryEntry } from '~/lib/persistence';

const project = (more: Partial<ChatHistoryEntry>): ChatHistoryEntry => ({
  id: 'p1',
  urlId: 'shop',
  description: 'Coffee shop',
  timestamp: new Date().toISOString(),
  ...more,
});

const draw = (item: ChatHistoryEntry, more: Partial<Parameters<typeof HistoryItem>[0]> = {}) =>
  render(
    <MemoryRouter>
      <HistoryItem item={item} exportChat={vi.fn()} {...more} />
    </MemoryRouter>,
  );

const action = (name: string) => screen.queryByRole('button', { name });

describe('HistoryItem', () => {
  it('offers neither Rename nor Delete on a project shared to view', () => {
    draw(project({ access: 'view' }));
    expect(action('Export')).toBeTruthy();
    expect(action('Rename')).toBeNull();
    expect(action('Delete')).toBeNull();
  });

  it('offers Rename to editors, and Delete when the panel allows it', () => {
    const first = draw(project({ access: 'edit' }));
    expect(action('Rename')).toBeTruthy();
    expect(action('Delete')).toBeNull();
    first.unmount();

    draw(project({}), { onDelete: vi.fn() });
    expect(action('Rename')).toBeTruthy();
    expect(action('Delete')).toBeTruthy();
  });

  it('shows a checkbox only on projects that can be picked', () => {
    const first = draw(project({}), { selectionMode: true });
    expect(screen.queryByRole('checkbox')).toBeNull();
    first.unmount();

    draw(project({}), { selectionMode: true, onToggleSelection: vi.fn() });
    expect(screen.getByRole('checkbox')).toBeTruthy();
  });
});
