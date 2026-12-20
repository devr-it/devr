import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import { createChatFromFileContents, createChatFromFolder } from './folderImport';
import { getMessageText as textOf } from '~/lib/common/messages/conversation';

type Kind = 'bare' | 'site' | 'app';

function picked(dir: string, rel: string, body: string): File {
  const f = new File([body], rel.split('/').pop()!);
  Object.defineProperty(f, 'webkitRelativePath', { value: `${dir}/${rel}` });

  return f;
}

function layout(kind: Kind): Array<[string, string]> {
  const rows: Array<[string, string]> = [['docs/readme.md', 'hello there']];

  if (kind === 'site') {
    rows.push(['index.html', '<p>Page</p>']);
  }

  if (kind === 'app') {
    rows.push(['package.json', JSON.stringify({ scripts: { dev: 'vite --port 4000' } })]);
  }

  return rows;
}

const pathsIn = (text: string) => [...text.matchAll(/filePath="([^"]+)"/g)].map((m) => m[1]);

describe('createChatFromFolder', () => {
  it('builds alternating user/assistant turns, strips the folder prefix and adds start commands when detected', async () => {
    const dirName = fc.stringMatching(/^[a-z][a-z0-9_]{0,14}$/);

    await fc.assert(
      fc.asyncProperty(dirName, fc.constantFrom<Kind>('bare', 'site', 'app'), async (dir, kind) => {
        const rows = layout(kind);

        const chat = await createChatFromFolder(
          rows.map(([rel, body]) => picked(dir, rel, body)),
          [],
          dir,
        );

        const roles = chat.map((m) => m.role);

        expect(roles).toEqual(kind === 'bare' ? ['user', 'assistant'] : ['user', 'assistant', 'user', 'assistant']);
        expect(textOf(chat[0])).toContain(`"${dir}"`);
        expect(pathsIn(textOf(chat[1]))).toEqual(rows.map(([rel]) => rel));

        if (kind === 'app') {
          expect(textOf(chat[3])).toContain('npm run dev');
        }

        if (kind === 'site') {
          expect(textOf(chat[3])).toContain('npx --yes serve');
        }
      }),
      { numRuns: 25 },
    );
  });

  it('lists skipped binary files in the import message', async () => {
    const chat = await createChatFromFolder([picked('pics', 'a.txt', 'x')], ['logo.png', 'font.woff2'], 'pics');
    const body = textOf(chat[1]);

    expect(body).toContain('Skipped 2 binary files');
    expect(body).toContain('- logo.png');
    expect(body).toContain('- font.woff2');
  });
});

describe('createChatFromFileContents', () => {
  it('produces the same message shape from already-read contents', async () => {
    const chat = await createChatFromFileContents([{ path: 'src/one.txt', content: 'first' }], [], 'desk');

    expect(chat).toHaveLength(2);
    expect(pathsIn(textOf(chat[1]))).toEqual(['src/one.txt']);
    expect(textOf(chat[1])).toContain('first');
  });
});
