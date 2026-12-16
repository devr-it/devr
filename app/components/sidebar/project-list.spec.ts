import { describe, expect, it } from 'vitest';
import {
  allVisibleSelected,
  dateLabel,
  describeNames,
  filterProjects,
  groupByDate,
  sortNewestFirst,
  toggleAllVisible,
  toggleSelected,
  toProjectEntries,
} from './project-list';
import type { ChatHistoryEntry } from '~/lib/persistence';

const entry = (id: string, timestamp: string, description = id, ownerName?: string): ChatHistoryEntry => ({
  id,
  urlId: id,
  timestamp,
  description,
  ownerName,
});

// Wednesday 10 June 2026, noon local time.
const now = new Date(2026, 5, 10, 12);
const at = (month: number, day: number, year = 2026, hour = 9) => new Date(year, month, day, hour).toISOString();

describe('toProjectEntries', () => {
  const message = { id: 'm', role: 'user', parts: [] } as never;

  it('skips records without messages and titles untitled ones', () => {
    const rows = toProjectEntries(
      [
        { id: '1', urlId: 'one', timestamp: 't', description: 'Shop', messages: [message] },
        { id: '2', urlId: 'two', timestamp: 't', description: '  ', messages: [message] },
        { id: '3', urlId: 'three', timestamp: 't', description: 'Empty', messages: [] },
      ],
      (record) => `title of ${record.id}`,
    );

    expect(rows.map((row) => [row.id, row.urlId, row.description])).toEqual([
      ['1', 'one', 'Shop'],
      ['2', 'two', 'title of 2'],
    ]);
  });

  it('links by record id when a record without urlId shares its id with another urlId', () => {
    const rows = toProjectEntries(
      [
        { id: 'a', urlId: 'b', timestamp: 't', messages: [message] },
        { id: 'b', timestamp: 't', messages: [message] },
        { id: 'c', timestamp: 't', messages: [message], ownerName: 'Mona' },
      ],
      () => 'x',
    );

    expect(rows.map((row) => [row.id, row.urlId, row.useRecordId, row.ownerName])).toEqual([
      ['a', 'b', false, undefined],
      ['b', 'b', true, undefined],
      ['c', 'c', false, 'Mona'],
    ]);
  });
});

describe('filterProjects', () => {
  const items = [entry('1', at(5, 1), 'Coffee Shop', 'Mona'), entry('2', at(5, 1), 'Invoice tool', 'Omar')];

  it('returns everything for an empty query', () => {
    expect(filterProjects(items, '   ')).toBe(items);
  });

  it('matches every word against the title and owner, ignoring case', () => {
    expect(filterProjects(items, 'SHOP').map((i) => i.id)).toEqual(['1']);
    expect(filterProjects(items, 'omar').map((i) => i.id)).toEqual(['2']);
    expect(filterProjects(items, 'invoice  omar').map((i) => i.id)).toEqual(['2']);
    expect(filterProjects(items, 'invoice mona')).toEqual([]);
  });
});

describe('sortNewestFirst', () => {
  it('orders by date, newest first, with unreadable dates last', () => {
    const sorted = sortNewestFirst([entry('old', at(0, 1)), entry('bad', 'not a date'), entry('new', at(5, 9))]);

    expect(sorted.map((i) => i.id)).toEqual(['new', 'old', 'bad']);
  });
});

describe('dateLabel', () => {
  it.each([
    [new Date(2026, 5, 10, 1), 'Today'],
    [new Date(2026, 5, 9, 23), 'Yesterday'],
    [new Date(2026, 5, 7, 8), 'Sun'],
    [new Date(2026, 5, 2), 'Past 30 Days'],
    [new Date(2026, 1, 3), 'Feb'],
    [new Date(2025, 11, 24), 'Dec 2025'],
    [new Date('nope'), 'Older'],
  ])('%s → %s', (date, label) => {
    expect(dateLabel(date, now)).toBe(label);
  });
});

describe('groupByDate', () => {
  it('sorts rows and groups consecutive ones under one label', () => {
    const groups = groupByDate(
      [
        entry('feb', at(1, 3)),
        entry('today-early', at(5, 10, 2026, 1)),
        entry('yesterday', at(5, 9)),
        entry('today-late', at(5, 10, 2026, 11)),
        entry('last-year', at(10, 2, 2025)),
      ],
      now,
    );

    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['Today', ['today-late', 'today-early']],
      ['Yesterday', ['yesterday']],
      ['Feb', ['feb']],
      ['Nov 2025', ['last-year']],
    ]);
  });

  it('returns no groups for no rows', () => {
    expect(groupByDate([], now)).toEqual([]);
  });
});

describe('selection', () => {
  it('toggles one id', () => {
    expect(toggleSelected(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleSelected(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('selects all visible rows, keeping hidden selections', () => {
    expect(toggleAllVisible(['hidden', 'a'], ['a', 'b'])).toEqual(['hidden', 'a', 'b']);
  });

  it('clears only the visible rows once they are all selected', () => {
    expect(allVisibleSelected(['hidden', 'a', 'b'], ['a', 'b'])).toBe(true);
    expect(toggleAllVisible(['hidden', 'a', 'b'], ['a', 'b'])).toEqual(['hidden']);
  });

  it('never counts an empty list as all selected', () => {
    expect(allVisibleSelected(['a'], [])).toBe(false);
  });
});

describe('describeNames', () => {
  it.each([
    [[], ''],
    [['A'], 'A'],
    [['A', 'B'], 'A and B'],
    [['A', 'B', 'C'], 'A, B and C'],
    [['A', 'B', 'C', 'D', 'E'], 'A, B, C and 2 more'],
  ])('%j → %s', (names, text) => {
    expect(describeNames(names)).toBe(text);
  });
});
