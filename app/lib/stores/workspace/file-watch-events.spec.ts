import { describe, expect, it, vi } from 'vitest';
import { applyFileWatchEvents } from './file-watch-events';
import type { FileMap } from '~/lib/common/file-tree';
import type { PathWatcherEvent } from '~/lib/devr-runtime/types';

const text = (value: string) => new TextEncoder().encode(value);

const event = (type: PathWatcherEvent['type'], path: string, buffer?: Uint8Array) =>
  ({ type, path, buffer }) as PathWatcherEvent;

describe('applyFileWatchEvents', () => {
  it('returns undefined when nothing changes', () => {
    const files: FileMap = { '/p/a.txt': { type: 'file', content: 'hi', isBinary: false }, '/p': { type: 'folder' } };

    expect(applyFileWatchEvents(files, [])).toBeUndefined();
    expect(applyFileWatchEvents(files, [event('add_dir', '/p/')])).toBeUndefined();
    expect(applyFileWatchEvents(files, [event('change', '/p/a.txt', text('hi'))])).toBeUndefined();
    expect(applyFileWatchEvents(files, [event('remove_file', '/p/missing')])).toBeUndefined();
    expect(applyFileWatchEvents(files, [event('update_directory', '/p')])).toBeUndefined();
  });

  it('adds folders and files without touching the input map', () => {
    const files: FileMap = {};

    const next = applyFileWatchEvents(files, [
      event('add_dir', '/p/src//'),
      event('add_file', '/p/src/a.ts', text('x')),
    ]);

    expect(files).toEqual({});
    expect(next).toEqual({
      '/p/src': { type: 'folder' },
      '/p/src/a.ts': { type: 'file', content: 'x', isBinary: false },
    });
  });

  it('keeps lock flags when a file changes', () => {
    const files: FileMap = { '/p/a': { type: 'file', content: 'old', isBinary: false, isLocked: true } };
    const next = applyFileWatchEvents(files, [event('change', '/p/a', text('new'))]);

    expect(next?.['/p/a']).toEqual({ type: 'file', content: 'new', isBinary: false, isLocked: true });
  });

  it('removes a folder with everything below it, but not look-alike siblings', () => {
    const files: FileMap = {
      '/p/lib': { type: 'folder' },
      '/p/lib/x.ts': { type: 'file', content: '', isBinary: false },
      '/p/library': { type: 'folder' },
    };

    expect(Object.keys(applyFileWatchEvents(files, [event('remove_dir', '/p/lib')])!)).toEqual(['/p/library']);
  });

  it('removes a file', () => {
    const files: FileMap = { '/p/a': { type: 'file', content: '', isBinary: false } };
    expect(applyFileWatchEvents(files, [event('remove_file', '/p/a')])).toEqual({});
  });

  it('flags binary content and stores no text for it', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 0, 1, 2, 3, 0, 0, 0, 0]);
    const next = applyFileWatchEvents({}, [event('add_file', '/p/i.png', png)]);

    expect(next?.['/p/i.png']).toEqual({ type: 'file', content: '', isBinary: true });
  });

  it('shows invalid UTF-8 that looks like text as empty', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const next = applyFileWatchEvents({}, [event('add_file', '/p/odd.txt', new Uint8Array([0x61, 0xff, 0x62]))]);

    expect(next?.['/p/odd.txt']).toMatchObject({ type: 'file', content: '' });
    spy.mockRestore();
  });

  it('applies events in order within one batch', () => {
    const next = applyFileWatchEvents({}, [
      event('add_file', '/p/a', text('1')),
      event('change', '/p/a', text('2')),
      event('remove_file', '/p/a'),
      event('add_file', '/p/b'),
    ]);

    expect(next).toEqual({ '/p/b': { type: 'file', content: '', isBinary: false } });
  });
});
