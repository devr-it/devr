import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as fc from 'fast-check';
import * as toastify from 'react-toastify';
import { vi, it, expect, describe, beforeEach } from 'vitest';
import { ImportZipButton as ZipButton } from './ImportZipButton';
import { ZIP_AUTORUN_KEY } from './import-choices';
import type { ZipImportResult } from '~/utils/zipImport';

const zipImport = vi.hoisted(() => ({ createChatFromZip: vi.fn() }));

vi.mock('~/utils/zipImport', () => zipImport);
vi.mock('react-toastify', () => {
  const toast = {
    loading: vi.fn(() => 'progress-id'),
    dismiss: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  };
  return { toast };
});

const { toast } = toastify;

type ZipSummary = ZipImportResult;

const archiveResult = (extra: Partial<ZipSummary> = {}): ZipSummary =>
  Object.assign(
    { messages: [], totalFiles: 2, skippedBinary: 0, skippedIgnored: 0, hasPackageJson: false, hasExpoConfig: false },
    extra,
  );

function pick(container: HTMLElement, fileName: string) {
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');

  if (!picker) {
    throw new Error('no file input rendered');
  }

  fireEvent.change(picker, { target: { files: [new File(['PK'], fileName)] } });

  return picker;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  zipImport.createChatFromZip.mockResolvedValue(archiveResult());
});

describe('<ZipButton>', () => {
  it('stores the right autorun prompt before the chat opens, for every kind of archive (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/),
        fc.constantFrom('.zip', '.ZIP', '.Zip'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (stem, ext, hasPackageJson, hasExpoConfig, withHandler) => {
          vi.mocked(toast.success).mockReset();
          window.localStorage.setItem(ZIP_AUTORUN_KEY, 'left over');
          zipImport.createChatFromZip.mockResolvedValue(archiveResult({ hasPackageJson, hasExpoConfig }));

          const seenOnOpen: (string | null)[] = [];

          const importChat = vi.fn(async (): Promise<void> => {
            seenOnOpen.push(window.localStorage.getItem(ZIP_AUTORUN_KEY));
          });

          const view = render(<ZipButton importChat={withHandler ? importChat : undefined} />);

          try {
            pick(view.container, stem + ext);
            await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));

            let queued: unknown = null;

            if (hasExpoConfig === true) {
              queued = expect.stringMatching(/Expo\/React Native project/);
            } else if (hasPackageJson) {
              queued = 'Install the dependencies and start the development server.';
            }

            if (withHandler) {
              expect(importChat).toHaveBeenCalledExactlyOnceWith(stem, []);
              expect(seenOnOpen).toEqual([queued]);
              expect(window.localStorage.getItem(ZIP_AUTORUN_KEY)).toEqual(queued);
            } else {
              expect(importChat).not.toHaveBeenCalled();
              expect(window.localStorage.getItem(ZIP_AUTORUN_KEY)).toBe('left over');
            }
          } finally {
            view.unmount();
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it('without an import handler still reports success and queues nothing', async () => {
    const view = render(<ZipButton />);

    pick(view.container, 'site.zip');

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('ZIP imported successfully'));
    expect(window.localStorage.getItem(ZIP_AUTORUN_KEY)).toBeNull();
    expect(toast.dismiss).toHaveBeenCalledWith('progress-id');
  });

  it('warns about skipped binaries and clears the picker so the same archive can be picked again', async () => {
    zipImport.createChatFromZip.mockResolvedValue(archiveResult({ totalFiles: 5, skippedBinary: 3 }));

    const view = render(<ZipButton importChat={vi.fn(async () => undefined)} />);
    const picker = pick(view.container, 'assets.zip');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.info).toHaveBeenCalledWith('Skipping 3 binary files');
    await waitFor(() => expect(picker.value).toBe(''));
  });

  it('shows the failure, dismisses the progress toast and becomes clickable again', async () => {
    zipImport.createChatFromZip.mockRejectedValue(new Error('Corrupt archive'));

    const importChat = vi.fn(async () => undefined);
    const view = render(<ZipButton importChat={importChat} />);

    pick(view.container, 'broken.zip');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Corrupt archive'));
    expect(toast.dismiss).toHaveBeenCalledWith('progress-id');
    expect(importChat).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTitle('Import ZIP')).not.toBeDisabled());
  });

  it('is disabled and says so while an archive is being read', async () => {
    const pending = Promise.withResolvers<ZipSummary>();
    zipImport.createChatFromZip.mockReturnValue(pending.promise);

    const view = render(<ZipButton />);

    pick(view.container, 'big.zip');

    await waitFor(() => expect(screen.getByTitle('Import ZIP')).toBeDisabled());
    expect(screen.getByTitle('Import ZIP').textContent).toContain('Importing…');
    expect(toast.loading).toHaveBeenCalledWith('Importing big.zip…');

    pending.resolve(archiveResult());
    await waitFor(() => expect(screen.getByTitle('Import ZIP')).not.toBeDisabled());
  });
});
