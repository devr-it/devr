/*
 * Reopening a chat from its saved snapshot: the restored note in front of
 * the later messages, the commands that bring the project back up, and the
 * file tree written into the runtime.
 */
import type * as Ai from 'ai';
import { expect, it, describe } from 'vitest';
import * as snap from './chat-snapshot';
import * as mm from '~/lib/common/messages/conversation';
import type * as persisted from '~/lib/persistence/storage/types';
import * as constants from '~/utils/constants';

const ROOT = constants.WORK_DIR;

function turn(id: string, text = '', role: 'user' | 'assistant' = 'assistant'): Ai.UIMessage {
  return { id, role, parts: text ? [{ type: 'text', text }] : [] } as Ai.UIMessage;
}

const plainFile = (content: string) => ({ type: 'file' as const, isBinary: false, content });
const folder = { type: 'folder' as const };

describe('getSnapshotHistoryRange and prepareSnapshotMessages', () => {
  const chat = [turn('p'), turn('q'), turn('r'), turn('s'), turn('t')];

  it('spans the whole chat when the rewind target is absent or unknown', () => {
    const saved: persisted.Snapshot = { chatIndex: 'r', files: {} };

    expect(snap.getSnapshotHistoryRange(chat, saved, null)).toStrictEqual({ start: 2, end: 5 });
    expect(snap.getSnapshotHistoryRange(chat, saved, 'unheard-of')).toStrictEqual({ start: 2, end: 5 });
  });

  it('reports start -1 when the snapshot message is missing or lies past the rewind target', () => {
    expect(snap.getSnapshotHistoryRange(chat, { chatIndex: 'vanished', files: {} }, null)).toEqual({
      start: -1,
      end: 5,
    });
    expect(snap.getSnapshotHistoryRange(chat, { chatIndex: 's', files: {} }, 'q')).toEqual({ start: -1, end: 2 });
  });

  it('shows everything up to the end, unarchived, when there is no usable snapshot message', () => {
    const saved: persisted.Snapshot = { chatIndex: 'vanished', files: {} };
    const split = snap.prepareSnapshotMessages(chat, saved, { start: -1, end: 4 });

    expect(split.archived).toHaveLength(0);
    expect(split.visible.map((entry) => entry.id)).toEqual(['p', 'q', 'r', 's']);
  });

  it('puts a hidden request and the restored note with its summary ahead of the later messages', () => {
    const saved: persisted.Snapshot = { chatIndex: 'q', files: {}, summary: 'Made a recipe box' };
    const { archived, visible } = snap.prepareSnapshotMessages(chat, saved, { start: 1, end: 5 });

    expect(archived.map((entry) => entry.id)).toEqual(['p', 'q']);
    expect(visible.slice(1).map((entry) => entry.id)).toEqual(['q', 'r', 's', 't']);

    const [ask, note] = visible as Array<Ai.UIMessage & { annotations?: unknown[] }>;

    expect(ask.role).toBe('user');
    expect(mm.getMessageFlags(ask)).toEqual(['no-store', 'hidden']);
    expect(note.role).toBe('assistant');
    expect(mm.getMessageText(note)).toBe(snap.RESTORED_NOTICE_TEXT);
    expect(mm.getMessageAnnotations(note)).toEqual([
      { type: 'chatSummary', chatId: 'q', summary: 'Made a recipe box' },
    ]);
    expect(note.annotations).toEqual(['no-store', { type: 'chatSummary', chatId: 'q', summary: 'Made a recipe box' }]);
  });

  it('adds no summary to the note when the snapshot has none', () => {
    const { visible } = snap.prepareSnapshotMessages(chat, { chatIndex: 'q', files: {} }, { start: 1, end: 3 });
    const note = visible[1] as Ai.UIMessage & { annotations?: unknown[] };

    expect(visible.map((entry) => entry.id).slice(1)).toEqual(['q', 'r']);
    expect(mm.getMessageAnnotations(note)).toEqual([]);
    expect(note.annotations).toEqual(['no-store']);
    expect(mm.hasMessageFlag(note, 'no-store')).toBe(true);
  });

  it('leaves every message on screen when the snapshot says to keep them', () => {
    const saved: persisted.Snapshot = { chatIndex: 'q', files: {}, preserveMessagesOnRestore: true };

    expect(snap.prepareSnapshotMessages(chat, saved, { start: 1, end: 4 })).toEqual({
      archived: [],
      visible: chat.slice(0, 4),
    });
  });
});

describe('getRestoredProjectCommands', () => {
  const manifest = JSON.stringify({ name: 'shelf', scripts: { start: 'node server.js', preview: 'vite preview' } });

  const saved: persisted.Snapshot = {
    chatIndex: 'any',
    files: {
      [`${ROOT}/package.json`]: plainFile(manifest),
      [`${ROOT}/pnpm-lock.yaml`]: plainFile('lockfileVersion: 9'),
      [`${ROOT}/node_modules/dep/package.json`]: plainFile(JSON.stringify({ scripts: { dev: 'nope' } })),
      [`${ROOT}/lib`]: folder,
    },
  };

  it('works out install and start from the project files, skipping node_modules', async () => {
    const commands = await snap.getRestoredProjectCommands(saved, [turn('u', 'hello', 'user')]);

    expect(commands).toMatchObject({
      setupCommand: 'pnpm install --no-frozen-lockfile',
      startCommand: 'pnpm run start',
    });
  });

  it('returns nothing when an assistant message already starts the project', async () => {
    const starter = turn('a', `ok <devrAction type="start">pnpm run start</devrAction>`);

    await expect(snap.getRestoredProjectCommands(saved, [starter])).resolves.toBeUndefined();
  });

  it('still runs the commands when only a user message mentions a start action', async () => {
    const quoted = turn('u', `<devrAction type="start">x</devrAction>`, 'user');

    await expect(snap.getRestoredProjectCommands(saved, [quoted])).resolves.toBeDefined();
  });

  it('serves a static page when there is no manifest', async () => {
    const pageOnly: persisted.Snapshot = { chatIndex: 'any', files: { [`${ROOT}/site/index.html`]: plainFile('<p>') } };

    expect(await snap.getRestoredProjectCommands(pageOnly, [])).toMatchObject({
      startCommand: expect.stringContaining('serve'),
    });
  });

  it('has nothing to run without a manifest or a page', async () => {
    const notesOnly: persisted.Snapshot = { chatIndex: 'any', files: { '/elsewhere/todo.txt': plainFile('- eggs') } };

    expect(await snap.getRestoredProjectCommands(notesOnly, [])).toBeUndefined();
  });
});

describe('buildSnapshotTree', () => {
  const base = '/srv/app';

  it('nests files and folders under the workdir and records them by normalised path', () => {
    const { tree, restoredFiles } = snap.buildSnapshotTree(
      [
        [`${base}/lib/./util.js`, plainFile('export const n = 1')],
        ['notes.txt', plainFile('plain')],
        [`${base}/media`, folder],
        [`${base}/icon.raw`, { type: 'file', isBinary: true, content: btoa('\u0003\u0004\u0005') }],
        [`${base}/dropped`, undefined],
        [`${base}/`, plainFile('ignored')],
      ],
      base,
    );

    expect(tree).toEqual({
      lib: { directory: { 'util.js': { file: { contents: 'export const n = 1' } } } },
      'notes.txt': { file: { contents: 'plain' } },
      media: { directory: {} },
      'icon.raw': { file: { contents: Uint8Array.of(3, 4, 5) } },
    });
    expect(Object.keys(restoredFiles).sort()).toEqual([
      `${base}/icon.raw`,
      `${base}/lib/util.js`,
      `${base}/media`,
      `${base}/notes.txt`,
    ]);
  });

  it('rejects a path that climbs out of the project', () => {
    expect(() => snap.buildSnapshotTree([[`${base}/../secrets`, plainFile('k')]], base)).toThrow(
      /Invalid snapshot path/,
    );
  });

  it('rejects a file that would have to act as a folder', () => {
    const clash: Array<[string, ReturnType<typeof plainFile>]> = [
      ['top', plainFile('1')],
      ['top/inner', plainFile('2')],
    ];

    for (const entries of [clash, [...clash].reverse()]) {
      expect(() => snap.buildSnapshotTree(entries, base)).toThrow(/Invalid snapshot directory/);
    }
  });

  it('rejects explicit file and directory aliases', () => {
    expect(() =>
      snap.buildSnapshotTree(
        [
          ['src', plainFile('a')],
          ['./src', folder],
        ],
        base,
      ),
    ).toThrow(/Invalid snapshot directory/);
  });

  it('rejects null bytes in filenames', () => {
    expect(() => snap.buildSnapshotTree([['bad\0name', folder]], base)).toThrow(/Invalid snapshot path/);
  });

  it('does not let a __proto__ segment reach the object prototype', () => {
    const { tree } = snap.buildSnapshotTree([['__proto__/polluted', plainFile('p')]], base);

    expect(Object.getPrototypeOf(tree)).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
