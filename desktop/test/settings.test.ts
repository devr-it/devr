import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Settings } from '../src/main/settings';

describe('Settings', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devr-settings-'));
    file = path.join(dir, 'settings.json');
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('starts empty and remembers several servers', async () => {
    const s = new Settings(file);
    expect(s.currentServer).toBeNull();

    s.connect('https://cloud.example.com/');
    s.connect('http://localhost:5173');
    s.connect('https://cloud.example.com');

    const reloaded = new Settings(file);
    expect(reloaded.servers.map((x) => x.url)).toEqual(['https://cloud.example.com', 'http://localhost:5173']);
    expect(reloaded.currentServer).toBe('https://cloud.example.com');
    expect(reloaded.servers[1]?.name).toBe('localhost:5173');
  });

  it('refuses invalid servers and falls back when the current one is removed', () => {
    const s = new Settings(file);
    expect(() => s.connect('http://example.com')).toThrow();

    s.connect('https://a.example.com');
    s.connect('https://b.example.com');
    s.remove('https://b.example.com');
    expect(s.currentServer).toBe('https://a.example.com');
  });

  it('drops invalid entries from a hand-edited file and survives corrupt JSON', async () => {
    await writeFile(
      file,
      JSON.stringify({ servers: [{ url: 'http://evil.com' }, { url: 'https://ok.example.com' }], currentServer: 'http://evil.com' }),
    );
    const s = new Settings(file);
    expect(s.servers.map((x) => x.url)).toEqual(['https://ok.example.com']);
    expect(s.currentServer).toBeNull();

    await writeFile(file, '{not json');
    expect(new Settings(file).servers).toEqual([]);
  });

  it('stores window bounds', async () => {
    const s = new Settings(file);
    s.setWindowBounds({ x: 10, y: 20, width: 1200, height: 800, maximized: false });
    expect(JSON.parse(await readFile(file, 'utf8')).window).toEqual({ x: 10, y: 20, width: 1200, height: 800, maximized: false });
  });
});
