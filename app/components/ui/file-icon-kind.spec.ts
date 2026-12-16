import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FALLBACK_FILE_ICON, fileIconKind } from './file-icon-kind';

describe('fileIconKind', () => {
  it('picks an icon and colour from the extension, ignoring case and folders', () => {
    expect(fileIconKind('src/App.TSX')).toEqual({ icon: 'i-ph:file-js', color: 'text-blue-500' });
    expect(fileIconKind('index.js')).toEqual({ icon: 'i-ph:file-js', color: 'text-yellow-500' });
    expect(fileIconKind('styles/site.scss')).toEqual({ icon: 'i-ph:file-css', color: 'text-blue-400' });
    expect(fileIconKind('main.py').icon).toBe('i-ph:file-py');
    expect(fileIconKind('logo.svg')).toEqual({ icon: 'i-ph:file-code', color: 'text-green-400' });
    expect(fileIconKind('photo.JPEG').icon).toBe('i-ph:file-image');
    expect(fileIconKind('backup.tar.gz').icon).toBe('i-ph:file-zip');
  });

  it('recognises well-known files by their whole name before their extension', () => {
    expect(fileIconKind('package.json').icon).toBe('i-ph:package');
    expect(fileIconKind('apps/web/tsconfig.json').icon).toBe('i-ph:file-ts');
    expect(fileIconKind('README.md').icon).toBe('i-ph:book-open');
    expect(fileIconKind('LICENSE').icon).toBe('i-ph:scales');
    expect(fileIconKind('.gitignore').icon).toBe('i-ph:git-branch');
    expect(fileIconKind('Dockerfile.dev').icon).toBe('i-ph:file-code');
    expect(fileIconKind('data.json').icon).toBe('i-ph:brackets-curly');
  });

  it('marks environment files as secrets', () => {
    for (const name of ['.env', '.env.local', 'server/.env.production']) {
      expect(fileIconKind(name).icon, name).toBe('i-ph:file-lock');
    }
  });

  it('falls back to a plain file for anything unknown', () => {
    expect(fileIconKind('Makefile')).toBe(FALLBACK_FILE_ICON);
    expect(fileIconKind('notes.unknownext')).toBe(FALLBACK_FILE_ICON);
    fc.assert(
      fc.property(fc.string(), (name) => {
        const kind = fileIconKind(name);
        expect(kind.icon).toMatch(/^i-ph:/);
        expect(kind.color).toMatch(/^text-/);
      }),
    );
  });
});
