import { format } from 'date-fns/format';
import { isSameDay } from 'date-fns/isSameDay';
import { isSameWeek } from 'date-fns/isSameWeek';
import { isSameYear } from 'date-fns/isSameYear';
import { subDays } from 'date-fns/subDays';
import type { ChatHistoryEntry, ChatHistoryItem } from '~/lib/persistence';

/*
 * What the projects panel shows: which records become rows, which rows match
 * the search, how they are ordered and grouped by date, and how the
 * multi-select set changes. No React or storage here.
 */

export interface ProjectGroup {
  label: string;
  items: ChatHistoryEntry[];
}

type StoredRecord = Pick<
  ChatHistoryItem,
  'id' | 'urlId' | 'timestamp' | 'description' | 'messages' | 'ownerName' | 'ownerId' | 'access'
>;

/**
 * Rows for the stored records that have messages. A record without a urlId is
 * opened by its id; when that id is also some other record's urlId, the row
 * links by record id so the two cannot be confused.
 */
export function toProjectEntries<T extends StoredRecord>(records: T[], titleOf: (record: T) => string) {
  const urlIds = new Set(records.map((record) => record.urlId).filter(Boolean));

  return records
    .filter((record) => (record.messages?.length ?? 0) > 0)
    .map((record): ChatHistoryEntry => ({
      id: record.id,
      urlId: record.urlId || record.id,
      useRecordId: !record.urlId && urlIds.has(record.id),
      timestamp: record.timestamp,
      description: record.description?.trim() ? record.description : titleOf(record),
      ownerName: record.ownerName,
      ownerId: record.ownerId,
      access: record.access,
    }));
}

const timeOf = (entry: ChatHistoryEntry) => {
  const time = Date.parse(entry.timestamp);

  return Number.isNaN(time) ? -Infinity : time;
};

/** Newest first; rows without a readable date go last. */
export function sortNewestFirst(items: ChatHistoryEntry[]): ChatHistoryEntry[] {
  return items.toSorted((a, b) => timeOf(b) - timeOf(a));
}

/** Every word of the query must appear in the title or (in a team) the owner's name, ignoring case. */
export function filterProjects(items: ChatHistoryEntry[], query: string): ChatHistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  if (words.length === 0) {
    return items;
  }

  return items.filter((item) => {
    const haystack = `${item.description ?? ''} ${item.ownerName ?? ''}`.toLowerCase();

    return words.every((word) => haystack.includes(word));
  });
}

/** Today, Yesterday, a weekday this week, Past 30 Days, a month this year, then month and year. */
export function dateLabel(date: Date, now: Date): string {
  if (Number.isNaN(date.getTime())) {
    return 'Older';
  }

  if (isSameDay(date, now)) {
    return 'Today';
  }

  if (isSameDay(date, subDays(now, 1))) {
    return 'Yesterday';
  }

  if (isSameWeek(date, now)) {
    return format(date, 'EEE');
  }

  if (date > subDays(now, 30)) {
    return 'Past 30 Days';
  }

  return isSameYear(date, now) ? format(date, 'LLL') : format(date, 'LLL yyyy');
}

/** Rows sorted newest first and cut into consecutive date groups. */
export function groupByDate(items: ChatHistoryEntry[], now = new Date()): ProjectGroup[] {
  const groups: ProjectGroup[] = [];

  for (const item of sortNewestFirst(items)) {
    const label = dateLabel(new Date(item.timestamp), now);
    const last = groups.at(-1);

    if (last?.label === label) {
      last.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }

  return groups;
}

export function toggleSelected(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id];
}

export function allVisibleSelected(selected: readonly string[], visibleIds: readonly string[]): boolean {
  return visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
}

/** Selects every visible row, or, when they are all selected already, clears just those. */
export function toggleAllVisible(selected: readonly string[], visibleIds: readonly string[]): string[] {
  if (allVisibleSelected(selected, visibleIds)) {
    return selected.filter((id) => !visibleIds.includes(id));
  }

  return [...new Set([...selected, ...visibleIds])];
}

/** "a", "a and b", "a, b, c and 2 more": names for a confirmation message. */
export function describeNames(names: string[], shown = 3): string {
  if (names.length <= 1) {
    return names[0] ?? '';
  }

  if (names.length <= shown) {
    return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  }

  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
}
