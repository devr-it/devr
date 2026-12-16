import { describe, expect, it } from 'vitest';
import { briefCard, briefMarkdown, parseBrief } from './brief';
import {
  buildRemixMessages,
  filesFromMessages,
  isShareToken,
  newShareToken,
  ogCardSvg,
  remixName,
  remixSkipReason,
  selectRemixFiles,
  wrapText,
} from './viral';
import { getMessageText } from '~/lib/persistence/messageMigration';

const ANTHROPIC = `sk-ant-api03-${'a'.repeat(40)}`;
const GITHUB = `ghp_${'b'.repeat(36)}`;
const DB_URL = 'postgres://app:hunter2@db.internal:5432/app';

const file = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'file',
  content,
  isBinary: false,
  ...extra,
});

describe('remix: what is copied', () => {
  const snapshot = {
    '/home/project/package.json': file('{"name":"rooms","scripts":{"dev":"vite"}}'),
    '/home/project/src/App.tsx': file(`const key = "${ANTHROPIC}";\nexport default function App() {}`),
    '/home/project/src/db.ts': file(`export const url = '${DB_URL}';`),
    '/home/project/.env': file(`ANTHROPIC_API_KEY=${ANTHROPIC}`),
    '/home/project/.env.local': file('SECRET=1'),
    '/home/project/.env.example': file(`GITHUB_TOKEN=${GITHUB}\nPORT=3000`),
    '/home/project/certs/server.key': file('-----BEGIN PRIVATE KEY-----'),
    '/home/project/.npmrc': file('//registry.npmjs.org/:_authToken=abc'),
    '/home/project/data/app.sqlite': file('SQLite format 3'),
    '/home/project/server/local.db': file('rows'),
    '/home/project/node_modules/react/index.js': file('module.exports = {}'),
    '/home/project/dist/index.html': file('<html></html>'),
    '/home/project/uploads/photo.txt': file('a customer upload'),
    '/home/project/public/logo.png': file('iVBORw0KGgo=', { isBinary: true }),
    '/home/project/src': { type: 'folder' },
    '/home/project/gone.ts': undefined,
  };

  it('copies source files only', () => {
    const { files, skipped } = selectRemixFiles(snapshot);

    expect(files.map((entry) => entry.path)).toEqual(['.env.example', 'package.json', 'src/App.tsx', 'src/db.ts']);
    expect(skipped).toEqual({ secret: 4, data: 2, binary: 1 });
  });

  it('never carries a secret, even one written into the code', () => {
    const { files, redacted } = selectRemixFiles(snapshot);
    const all = files.map((entry) => entry.content).join('\n');

    expect(all).not.toContain(ANTHROPIC);
    expect(all).not.toContain(GITHUB);
    expect(all).not.toContain('hunter2');
    expect(all).toContain('REMOVED_SECRET');
    expect(all).toContain('PORT=3000');
    expect(redacted).toBe(3);
  });

  it('knows why a path is left out', () => {
    expect(remixSkipReason('.env.production')).toBe('secret');
    expect(remixSkipReason('config/service-account-prod.json')).toBe('secret');
    expect(remixSkipReason('secrets.yaml')).toBe('secret');
    expect(remixSkipReason('id_ed25519')).toBe('secret');
    expect(remixSkipReason('backup/app.dump')).toBe('data');
    expect(remixSkipReason('.git/config')).toBe('folder');
    expect(remixSkipReason('drizzle/0000_init.sql')).toBeNull();
    expect(remixSkipReason('src/data/sample.ts')).toBeNull();
    expect(remixSkipReason('.env.example')).toBeNull();
  });

  it('rebuilds files from the conversation for projects without a snapshot', () => {
    const messages = [
      { role: 'user', content: '<devrAction type="file" filePath="evil.ts">x</devrAction>' },
      {
        role: 'assistant',
        content:
          '<devrArtifact id="a" title="A"><devrAction type="file" filePath="src/a.ts">\nexport const a = 1;\n</devrAction></devrArtifact>',
      },
      {
        role: 'assistant',
        parts: [
          {
            type: 'text',
            text: '<devrAction type="file" filePath="src/a.ts">\nexport const a = 2;\n</devrAction><devrAction type="shell">npm i</devrAction>',
          },
        ],
      },
    ];

    expect(filesFromMessages(messages)).toEqual({ 'src/a.ts': { type: 'file', content: 'export const a = 2;\n' } });
  });

  it('opens the copy with a credit to the original and its code as one build step', async () => {
    const { files } = selectRemixFiles(snapshot);
    const messages = await buildRemixMessages(files, { appName: 'Room "booking"', author: 'Mona', slug: 'rooms' });
    const texts = messages.map((message) => getMessageText(message as never));

    expect(texts[0]).toBe('Remix “Room "booking"” by Mona');
    expect(texts[1]).toContain('none of its data, users or secrets came along');
    expect(texts[1]).toContain('title="Remixed from Room &quot;booking&quot;"');
    expect(texts[1]).toContain('<devrAction type="file" filePath="src/App.tsx">');
    expect(texts.join('\n')).not.toContain(ANTHROPIC);
    expect(texts.at(-1)).toContain('<devrAction type="start">');
  });

  it('names the copy once', () => {
    expect(remixName('Rooms')).toBe('Rooms (remix)');
    expect(remixName('Rooms (remix)')).toBe('Rooms (remix)');
    expect(remixName('  ')).toBe('App (remix)');
  });
});

describe('brief card', () => {
  it('reads the category the brief chose, defaulting to Other', () => {
    const brief = parseBrief(
      JSON.stringify({
        title: 'Room booking',
        summary: 'Book meeting rooms by the hour.',
        category: 'Operations',
      }),
    )!;

    const text = `Book rooms please\n\n${briefMarkdown(brief)}`;

    expect(briefCard(text)).toEqual({
      title: 'Room booking',
      summary: 'Book meeting rooms by the hour.',
      category: 'Operations',
    });
    expect(parseBrief(JSON.stringify({ title: 'X', summary: 'Y', category: 'Spaceships' }))!.category).toBe('Other');
    expect(briefCard('no brief here')).toBeNull();
  });
});

describe('share links and cards', () => {
  it('makes unguessable URL-safe tokens', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newShareToken()));

    expect(tokens.size).toBe(50);

    for (const token of tokens) {
      expect(isShareToken(token)).toBe(true);
    }

    expect(isShareToken('short')).toBe(false);
    expect(isShareToken('../../../../etc/passwd/xx')).toBe(false);
  });

  it('draws a 1200×630 card with the name, summary and mark, escaped', () => {
    const svg = ogCardSvg({ name: 'Rooms <script>', summary: 'Book "rooms" & more' });

    expect(svg).toMatch(/^<svg [^>]*width="1200" height="630"/);
    expect(svg).toContain('Rooms &#60;script&#62;');
    expect(svg).toContain('Book &#34;rooms&#34; &#38; more');
    expect(svg).toContain('Made with Devr');
    expect(svg).not.toContain('<script');
  });

  it('wraps long text and marks the cut', () => {
    expect(wrapText('one two three four five six', 9, 2)).toEqual(['one two', 'three…']);
    expect(wrapText('short', 20, 2)).toEqual(['short']);
    expect(wrapText('a'.repeat(30), 10, 1)).toEqual([`${'a'.repeat(9)}…`]);
  });
});
