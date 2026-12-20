import * as rtl from '@testing-library/react';
import * as fc from 'fast-check';
import { afterEach, expect, describe, it, vi } from 'vitest';
import * as tree from './FileTree';
import type { FileMap as Entries } from '~/lib/common/file-tree';
import { rememberAccess, showAccessFor } from '~/lib/stores/collab';

const lockedPaths = vi.hoisted(() => new Set<string>());

vi.mock('~/lib/stores/workspace/workbench', () => {
  const bench = {
    files: { get: () => Object.create(null) },
    isFolderLocked: (p: string) => ({ isLocked: lockedPaths.has(p) }),
    isFileLocked: (p: string) => ({ locked: lockedPaths.has(p) }),
  };
  return { workbenchStore: bench };
});

const BASE = '/srv/site';
const blank = { type: 'file', content: '', isBinary: false } as const;

type TreeProps = Parameters<typeof tree.FileTree>[0];

const draw = (props: TreeProps) => rtl.render(<tree.FileTree rootFolder={BASE} hideRoot {...props} />);
const rowLabels = (root: HTMLElement) => [...root.querySelectorAll('button')].map((b) => b.textContent);
const row = (name: string) => rtl.screen.getByRole('button', { name });

const sample: Entries = {
  [`${BASE}/web/index.ts`]: blank,
  [`${BASE}/web/parts/nav.ts`]: blank,
  [`${BASE}/notes.md`]: blank,
};

afterEach(() => {
  rtl.cleanup();
  lockedPaths.clear();
});

describe('ordering and hiding', () => {
  it('puts folders (with their children right below) ahead of loose files, whatever the insert order', () => {
    const ids = fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 2, maxLength: 5 });

    fc.assert(
      fc.property(ids, ids, fc.boolean(), (dirIds, looseIds, filesFirst) => {
        const looseEntries = looseIds.map((n) => [`${BASE}/loose${n}.txt`, blank] as const);
        const dirEntries = dirIds.map((n) => [`${BASE}/dir${n}/inner${n}.txt`, blank] as const);

        const files: Entries = Object.fromEntries(
          filesFirst ? [...looseEntries, ...dirEntries] : [...dirEntries, ...looseEntries],
        );

        const picked = vi.fn();

        const view = draw({ files, onFileSelect: picked });

        try {
          const asc = (list: number[]) => [...list].sort((x, y) => x - y);

          const want = [
            ...asc(dirIds).flatMap((n) => [`dir${n}`, `inner${n}.txt`]),
            ...asc(looseIds).map((n) => `loose${n}.txt`),
          ];
          expect(rowLabels(view.container)).toEqual(want);

          rtl.fireEvent.click(view.container.querySelectorAll('button')[1]);

          const head = asc(dirIds)[0];
          expect(picked).toHaveBeenCalledTimes(1);
          expect(picked).toHaveBeenCalledWith(`${BASE}/dir${head}/inner${head}.txt`);
        } finally {
          rtl.cleanup();
        }
      }),
      { numRuns: 25 },
    );
  });

  it('hides generated folders but not files whose names merely contain those folder names', () => {
    const stemArb = fc.stringMatching(/^[a-z][a-z0-9]{0,12}$/);

    fc.assert(
      fc.property(stemArb, fc.constantFrom('.next', '.astro'), (stem, generated) => {
        const keeper = `${stem}${generated}.txt`;

        const layout: Entries = {
          [`${BASE}/${generated}/chunk.js`]: blank,
          [`${BASE}/node_modules/${stem}/main.js`]: blank,
          [`${BASE}/${keeper}`]: blank,
        };

        const view = draw({ files: layout });

        try {
          expect(rowLabels(view.container)).toEqual([keeper]);
        } finally {
          rtl.cleanup();
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe('folder open state', () => {
  const fullList = ['web', 'parts', 'nav.ts', 'index.ts', 'notes.md'];

  it('toggles a folder on click and never reports it as a file selection', () => {
    const picked = vi.fn();
    const view = draw({ files: sample, onFileSelect: picked });

    expect(rowLabels(view.container)).toEqual(fullList);
    expect(row('web').getAttribute('aria-expanded')).toBe('true');

    rtl.fireEvent.click(row('web'));
    expect(rowLabels(view.container)).toEqual(['web', 'notes.md']);
    expect(row('web').getAttribute('aria-expanded')).toBe('false');

    rtl.fireEvent.click(row('web'));
    expect(rowLabels(view.container)).toEqual(fullList);
    expect(picked).not.toHaveBeenCalled();
  });

  it('opens with all folders shut when collapsed is passed', () => {
    const view = draw({ files: sample, collapsed: true });

    expect(rowLabels(view.container)).toEqual(['web', 'notes.md']);
  });

  it('remembers a closed folder across a files update', () => {
    const view = draw({ files: sample });

    rtl.fireEvent.click(row('parts'));
    expect(rowLabels(view.container)).not.toContain('nav.ts');

    view.rerender(<tree.FileTree rootFolder={BASE} hideRoot files={{ ...sample, [`${BASE}/added.ts`]: blank }} />);
    expect(rowLabels(view.container)).toEqual(['web', 'parts', 'index.ts', 'added.ts', 'notes.md']);
  });
});

describe('row markers', () => {
  it('flags the selected file, and a selected folder only when folder selection is on', () => {
    const view = draw({ files: sample, selectedFile: `${BASE}/notes.md` });
    expect(row('notes.md').getAttribute('aria-current')).toBe('true');

    view.rerender(<tree.FileTree rootFolder={BASE} hideRoot files={sample} selectedFile={`${BASE}/web`} />);
    expect(row('web').hasAttribute('aria-current')).toBe(false);

    view.rerender(
      <tree.FileTree rootFolder={BASE} hideRoot files={sample} selectedFile={`${BASE}/web`} allowFolderSelection />,
    );
    expect(row('web').getAttribute('aria-current')).toBe('true');
  });

  it('draws unsaved dots and lock icons only on the matching rows', () => {
    lockedPaths.add(`${BASE}/web`).add(`${BASE}/notes.md`);

    draw({ files: sample, unsavedFiles: new Set([`${BASE}/web/index.ts`]) });

    const index = row('index.ts');
    expect(index.querySelector('[data-testid="tree-unsaved"]')).toBeTruthy();
    expect(index.querySelector('[data-testid="tree-lock"]')).toBeNull();
    expect(row('web').querySelector('[data-testid="tree-lock"]')?.getAttribute('title')).toBe('Folder is locked');
    expect(row('notes.md').querySelector('[data-testid="tree-lock"]')?.getAttribute('title')).toBe('File is locked');
  });

  it('shows plus and minus line counts from the file history', () => {
    const history = {
      [`${BASE}/notes.md`]: {
        originalContent: 'one\ntwo',
        lastModified: 1,
        changes: [],
        versions: [{ timestamp: 1, content: 'one\nthree\nfour' }],
      },
    };

    draw({ files: sample, fileHistory: history });

    const text = rtl.screen.getByRole('button', { name: /notes\.md/ }).textContent ?? '';
    expect(text).toMatch(/\+[1-9]\d*/);
    expect(text).toMatch(/-[1-9]\d*/);
  });
});

describe('for someone who may only view', () => {
  it('offers copying a path and nothing that changes files', async () => {
    const menu = async () => {
      const view = draw({ files: sample });
      rtl.fireEvent.contextMenu(row('notes.md'));
      await rtl.screen.findByRole('menu');

      const labels = rtl.screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());
      view.unmount();

      return labels;
    };

    rememberAccess({ chatId: 'shared', access: 'view' });
    showAccessFor('shared');

    const viewer = await menu();
    expect(viewer.length).toBeGreaterThan(0);
    expect(viewer.every((label) => /^Copy/.test(label!))).toBe(true);

    showAccessFor(undefined);
    expect((await menu()).some((label) => /^Delete/.test(label!))).toBe(true);
  });
});
