/*
 * Properties of the restore window: for any chat length, snapshot position
 * and rewind target, the shown and archived messages split the history at
 * the snapshot and never reach past the rewind target.
 */
import type { UIMessage as ChatTurn } from 'ai';
import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as snap from './chat-snapshot';

function history(count: number): ChatTurn[] {
  const turns = Array.from({ length: count }, (_, at) => ({ id: `turn${at}`, role: at % 2 ? 'assistant' : 'user' }));

  return turns.map((turn) => ({ ...turn, parts: [] }) as ChatTurn);
}

const ids = (list: ChatTurn[]) => list.map((entry) => entry.id);

/** A chat length plus two positions inside it. */
const layout = fc
  .integer({ min: 2, max: 24 })
  .chain((count) => fc.tuple(fc.constant(count), fc.nat(count - 1), fc.nat(count - 1)));

describe('restore window', () => {
  it('archives up to the snapshot and shows only what follows it, up to the rewind target', () => {
    fc.assert(
      fc.property(layout, ([count, savedAt, rewindAt]) => {
        const chat = history(count);
        const snapshot = { chatIndex: chat[savedAt].id, files: {} };
        const range = snap.getSnapshotHistoryRange(chat, snapshot, chat[rewindAt].id);
        const { archived, visible } = snap.prepareSnapshotMessages(chat, snapshot, range);
        const stop = rewindAt + 1;

        expect(range.end).toBe(stop);

        if (savedAt > rewindAt) {
          expect(range.start).toBe(-1);
          expect(archived).toHaveLength(0);
          expect(ids(visible)).toEqual(ids(chat.slice(0, stop)));

          return;
        }

        expect(range.start).toBe(savedAt);
        expect(ids(archived)).toEqual(ids(chat.slice(0, savedAt + 1)));

        const [, note, ...rest] = visible;

        expect(note.id).toBe(chat[savedAt].id);
        expect(ids(rest)).toEqual(ids(chat.slice(savedAt + 1, stop)));
      }),
    );
  });

  it('covers the whole chat when there is no rewind target or it is unknown', () => {
    fc.assert(
      fc.property(layout, fc.constantFrom<string | null>(null, 'not-in-chat'), ([count, savedAt], rewind) => {
        const chat = history(count);
        const range = snap.getSnapshotHistoryRange(chat, { chatIndex: chat[savedAt].id, files: {} }, rewind);

        expect(range).toEqual({ start: savedAt, end: count });
      }),
    );
  });

  it('never archives anything when the snapshot keeps its messages', () => {
    fc.assert(
      fc.property(layout, ([count, savedAt, rewindAt]) => {
        const chat = history(count);
        const snapshot = { chatIndex: chat[savedAt].id, files: {}, preserveMessagesOnRestore: true };
        const range = snap.getSnapshotHistoryRange(chat, snapshot, chat[rewindAt].id);
        const { archived, visible } = snap.prepareSnapshotMessages(chat, snapshot, range);

        expect(archived).toEqual([]);
        expect(visible).toEqual(chat.slice(0, rewindAt + 1));
      }),
    );
  });
});
