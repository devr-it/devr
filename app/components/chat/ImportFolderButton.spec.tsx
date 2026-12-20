import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import * as fc from 'fast-check';
import { it, vi, expect } from 'vitest';
import * as picker from './ImportFolderButton';
import * as migration from '~/lib/common/messages/conversation';
import * as fileUtils from '~/utils/fileUtils';

vi.mock('~/utils/fileUtils', async (loadReal) => {
  const real = await loadReal<typeof import('~/utils/fileUtils')>();
  return { ...real, isBinaryFile: () => Promise.resolve(false) };
});

/** A File as a folder picker hands it over: name plus its path inside the chosen folder. */
function picked(insideFolder: string): File {
  const leaf = insideFolder.slice(insideFolder.lastIndexOf('/') + 1);
  const entry = new File(['// sample'], leaf);
  Object.defineProperty(entry, 'webkitRelativePath', { value: insideFolder });

  return entry;
}

function importedPaths(message: migration.AnyMessage): string[] {
  return [...migration.getMessageText(message).matchAll(/filePath="([^"]+)"/g)].map((hit) => hit[1]);
}

it('ignores generated folders relative to the chosen root, so the file cap only counts real sources', async () => {
  const rootArb = fc.constantFrom('node_modules', 'build', 'dist', '.next');

  await fc.assert(
    fc.asyncProperty(rootArb, fc.integer({ min: 0, max: 8 }), async (root, surplus) => {
      const onImport = vi.fn((_title: string, _msgs: migration.AnyMessage[]) => Promise.resolve());
      const view = render(<picker.ImportFolderButton importChat={onImport} />);

      try {
        const vendored = Array.from({ length: fileUtils.MAX_FILES + surplus }, (_, n) =>
          picked(`${root}/node_modules/pkg${n}/index.js`),
        );

        const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [...vendored, picked(`${root}/src/app.ts`)] } });

        await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));

        const [title, msgs] = onImport.mock.calls[0];
        expect(title).toBe(root);
        expect(importedPaths(msgs[1])).toEqual(['src/app.ts']);
      } finally {
        cleanup();
      }
    }),
    { numRuns: 10 },
  );
});
