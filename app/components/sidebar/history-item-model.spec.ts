import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  chatHref,
  isOpenChat,
  isPlainClick,
  relativeTime,
  rowSubtitle,
  rowTooltip,
  tileColor,
  tileLetter,
} from './history-item-model';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('history row', () => {
  it('links by url id, or by record id for rows saved without one', () => {
    expect(chatHref({ urlId: 'abc' })).toBe('/chat/abc');
    expect(chatHref({ urlId: '12', useRecordId: true })).toBe('/chat/12?by=record');
  });

  it('marks the open project by active id, or by matching route and lookup kind', () => {
    const entry = { id: '7', urlId: 'shop' };

    expect(isOpenChat(entry, { activeChatId: '7', byRecord: false })).toBe(true);
    expect(isOpenChat(entry, { urlId: 'shop', byRecord: false })).toBe(true);
    expect(isOpenChat(entry, { urlId: 'shop', byRecord: true })).toBe(false);
    expect(isOpenChat({ ...entry, useRecordId: true }, { urlId: 'shop', byRecord: true })).toBe(true);
    expect(isOpenChat(entry, { urlId: 'other', byRecord: false })).toBe(false);
  });

  it('gives every id a stable palette colour', () => {
    fc.assert(
      fc.property(fc.string(), (id) => {
        expect(tileColor(id)).toMatch(/^#[0-9A-F]{6}$/);
        expect(tileColor(id)).toBe(tileColor(id));
      }),
    );
  });

  it('uses the first letter of the title, or ? when there is none', () => {
    expect(tileLetter('  coffee shop')).toBe('C');
    expect(tileLetter('   ')).toBe('?');
  });

  it('describes how long ago a project changed', () => {
    expect(relativeTime(undefined, NOW)).toBe('');
    expect(relativeTime('not a date', NOW)).toBe('');
    expect(relativeTime(ago(10_000), NOW)).toBe('just now');
    expect(relativeTime(ago(5 * 60_000), NOW)).toBe('5 min ago');
    expect(relativeTime(ago(3 * 3_600_000), NOW)).toBe('3 h ago');
    expect(relativeTime(ago(2 * 86_400_000), NOW)).toBe('2 d ago');
    expect(relativeTime(ago(30 * 86_400_000), NOW)).toBe(new Date(NOW - 30 * 86_400_000).toLocaleDateString());
  });

  it('joins owner and time, skipping what is missing', () => {
    expect(rowSubtitle({ ownerName: 'Sara', timestamp: ago(60_000) }, NOW)).toBe('Sara · 1 min ago');
    expect(rowSubtitle({ timestamp: ago(60_000) }, NOW)).toBe('1 min ago');
    expect(rowSubtitle({}, NOW)).toBe('');
    expect(rowTooltip('Shop', 'Sara')).toBe('Shop · by Sara');
    expect(rowTooltip('Shop')).toBe('Shop');
  });

  it('treats only unmodified left clicks as plain', () => {
    const click = {
      button: 0,
      defaultPrevented: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };

    expect(isPlainClick(click)).toBe(true);
    expect(isPlainClick({ ...click, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
    expect(isPlainClick({ ...click, defaultPrevented: true })).toBe(false);
  });
});
