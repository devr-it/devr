import JSZip from 'jszip';
import * as vt from 'vitest';
import {
  EXPO_SCRIPTS_NOTE,
  filePathAttribute,
  isArchiveClutter,
  isExpoProject,
  looksBinary,
  sharedRootFolder,
  skippedBinaryNote,
  withoutRunnableScripts,
} from './zip-entries';
import { createChatFromZip as importZip } from './zipImport';
import { getMessageText as textOf } from '~/lib/common/messages/conversation';
import { MarkupDecoder as Parser } from '~/lib/runtime/transcript/markup-decoder';

const { describe, expect, it } = vt;

const bytes = (text: string) => new TextEncoder().encode(text);

/** Packs `entries` (archive path -> body) into a .zip upload. */
async function archive(entries: Record<string, string | Uint8Array>): Promise<File> {
  const packed = Object.entries(entries).reduce((zipFile, [name, body]) => zipFile.file(name, body), new JSZip());
  const data = await packed.generateAsync({ type: 'uint8array' });

  return new File([new Uint8Array(data)], 'project.zip');
}

/** Imports an archive built from `entries`; `body` is the text of the message that writes the files. */
async function importEntries(entries: Record<string, string | Uint8Array>) {
  const chat = await importZip(await archive(entries));
  return { chat, body: textOf(chat.messages[1]) };
}

/** The files the chat's own parser would write for an assistant message. */
function writtenFiles(text: string): Record<string, string> {
  const written: Record<string, string> = {};

  new Parser({
    onEvent(event) {
      if (event.kind !== 'action' || event.phase !== 'close') {
        return;
      }

      const { action } = event.data;

      if (action.type === 'file') {
        written[action.filePath] = action.content;
      }
    },
  }).parse('m', text);

  return written;
}

describe('looksBinary', () => {
  it('treats text, tabs, newlines and escape codes as text', () => {
    expect(looksBinary(bytes('const a = 1;\n\tb\r\n\u001b[31mred\f'))).toBe(false);
    expect(looksBinary(bytes('مرحبا بالعالم'))).toBe(false);
    expect(looksBinary(new Uint8Array())).toBe(false);
  });

  it('flags NUL and other control bytes', () => {
    expect(looksBinary(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00))).toBe(true);
    expect(looksBinary(Uint8Array.of(0x41, 0x01))).toBe(true);
  });

  it('only inspects the first 8 KiB', () => {
    const late = new Uint8Array(9000).fill(0x41);
    late[8500] = 0;
    expect(looksBinary(late)).toBe(false);
  });
});

describe('isArchiveClutter', () => {
  it.each([
    ['__MACOSX/app/._index.ts', true],
    ['app/._index.ts', true],
    ['app/node_modules/react/index.js', true],
    ['apps/web/.git/HEAD', true],
    ['app/src/index.ts', false],
    ['app/.gitignore', false],
  ])('%s -> %s', (entry, expected) => {
    expect(isArchiveClutter(entry)).toBe(expected);
  });
});

describe('sharedRootFolder', () => {
  it('finds the single wrapping folder', () => {
    expect(sharedRootFolder(['app/a.ts', 'app/src/b.ts'])).toBe('app/');
  });

  it('is empty when entries sit at the root or in different folders', () => {
    expect(sharedRootFolder([])).toBe('');
    expect(sharedRootFolder(['README.md'])).toBe('');
    expect(sharedRootFolder(['a/x.ts', 'b/y.ts'])).toBe('');
    expect(sharedRootFolder(['app/x.ts', 'app'])).toBe('');
    expect(sharedRootFolder(['/abs.ts'])).toBe('');
  });

  it('does not take "app" as the folder of "apple/..."', () => {
    expect(sharedRootFolder(['app/x.ts', 'apple/y.ts'])).toBe('');
  });
});

describe('Expo handling', () => {
  it('recognises Expo by config file or dependency', () => {
    expect(isExpoProject([{ path: 'app.json', content: '{}' }])).toBe(true);
    expect(isExpoProject([{ path: 'package.json', content: '{"devDependencies":{"expo":"52"}}' }])).toBe(true);
    expect(isExpoProject([{ path: 'package.json', content: '{"dependencies":{"react":"19"}}' }])).toBe(false);
    expect(isExpoProject([{ path: 'package.json', content: 'not json' }])).toBe(false);
    expect(isExpoProject([{ path: 'nested/app.json', content: '{}' }])).toBe(false);
  });

  it('replaces every script with the note and keeps the rest', () => {
    const result = JSON.parse(withoutRunnableScripts('{"name":"x","scripts":{"start":"expo start"},"private":true}'));
    expect(result).toEqual({ name: 'x', scripts: { _note: EXPO_SCRIPTS_NOTE }, private: true });
    expect(withoutRunnableScripts('{oops')).toBe('{oops');
  });
});

describe('skippedBinaryNote', () => {
  it('lists skipped files with the right noun', () => {
    expect(skippedBinaryNote([])).toBe('');
    expect(skippedBinaryNote(['a.png'])).toBe('\n\nSkipped 1 binary file:\n- a.png');
    expect(skippedBinaryNote(['a.png', 'b.ico'])).toBe('\n\nSkipped 2 binary files:\n- a.png\n- b.ico');
  });
});

describe('filePathAttribute', () => {
  it('quotes so the value never closes the attribute early', () => {
    expect(filePathAttribute('src/a.ts')).toBe('filePath="src/a.ts"');
    expect(filePathAttribute('say "hi".txt')).toBe(`filePath='say "hi".txt'`);
    expect(filePathAttribute(`it's "x".txt`)).toBe('filePath="it\'s &quot;x&quot;.txt"');
  });
});

describe('createChatFromZip with awkward archives', () => {
  it('writes files whose names hold quotes, angle brackets and ampersands under their own names', async () => {
    const names = ['notes/say "hi".txt', 'notes/a<b>&c.txt', 'notes/plain.txt'];

    const { body } = await importEntries(
      Object.fromEntries(names.map((name, index) => [`project/${name}`, `body ${index}`])),
    );

    expect(writtenFiles(body)).toEqual({
      'notes/say "hi".txt': 'body 0\n',
      'notes/a<b>&c.txt': 'body 1\n',
      'notes/plain.txt': 'body 2\n',
    });
  });

  it('keeps file contents that contain Devr tags intact', async () => {
    const content = 'before </devrAction> middle <devrArtifact id="x"> after';
    const { body } = await importEntries({ 'docs/tags.txt': content });

    expect(writtenFiles(body)).toEqual({ 'tags.txt': `${content}\n` });
  });

  it('ignores macOS resource forks when finding the wrapping folder', async () => {
    const { chat, body } = await importEntries({
      'my-app/src/index.ts': 'export {};',
      'my-app/README.md': '# app',
      '__MACOSX/my-app/._README.md': Uint8Array.of(0, 5, 22),
    });

    expect(body).toContain('filePath="src/index.ts"');
    expect(body).toContain('filePath="README.md"');
    expect([chat.skippedIgnored, chat.skippedBinary, chat.totalFiles]).toEqual([1, 0, 3]);
  });

  it('rejects an archive whose files are all binary or ignored', async () => {
    await expect(importEntries({ 'a.png': Uint8Array.of(0, 1, 2) })).rejects.toThrow(/No readable text files/);
  });
});
