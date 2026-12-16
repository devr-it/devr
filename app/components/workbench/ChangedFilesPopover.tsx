import { Content, Portal, Root, Trigger } from '@radix-ui/react-popover';
import { memo, useEffect, useMemo, useState } from 'react';
import { toast as notify } from 'react-toastify';
import { changedFileIcon, diffStats, filterChangedFiles } from './workbench-model';
import type { FileHistory as ChangeTrail } from '~/types/actions';
import { getLanguageFromFilename as languageOf } from '~/utils/getLanguageFromExtension';

/** Typing settles for this long before the list filters. */
const SEARCH_SETTLE_MS = 300;

/** `value`, but only once it has stopped changing for `waitMs`. */
function useSettled<T>(value: T, waitMs: number): T {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const pending = setTimeout(setSettled, waitMs, value);
    return () => clearTimeout(pending);
  }, [value, waitMs]);

  return settled;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function ChangedFileRow({ path, trail, onOpen }: { path: string; trail: ChangeTrail; onOpen(): void }) {
  const stats = useMemo(() => diffStats(trail), [trail]);
  const touched = stats.additions > 0 || stats.deletions > 0;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full items-center gap-2 rounded-md bg-transparent px-3 py-2 text-left transition-colors hover:bg-devr-elements-background-depth-1"
    >
      <span className="h-5 w-5 shrink-0 text-devr-elements-textTertiary">
        <span className={`block ${changedFileIcon(languageOf(path))}`} />
      </span>
      <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
        <span className="grid min-w-0">
          <span className="truncate text-sm font-medium text-devr-elements-textPrimary">{baseName(path)}</span>
          <span className="truncate text-xs text-devr-elements-textTertiary">{path}</span>
        </span>
        {touched && (
          <span className="flex shrink-0 items-center gap-1 text-xs">
            {stats.additions > 0 && <span className="text-green-500">+{stats.additions}</span>}
            {stats.deletions > 0 && <span className="text-red-500">-{stats.deletions}</span>}
          </span>
        )}
      </span>
    </button>
  );
}

function EmptyList({ searching }: { searching: boolean }) {
  const [headline, hint] = searching
    ? ['No matching files', 'Try another search']
    : ['No modified files', 'Changes will appear here as you edit'];

  return (
    <div className="flex flex-col items-center p-4 text-center">
      <span className="i-ph:file-dashed mb-2 h-12 w-12 text-devr-elements-textTertiary" />
      <p className="m-0 text-sm font-medium text-devr-elements-textPrimary">{headline}</p>
      <p className="m-0 mt-1 text-xs text-devr-elements-textTertiary">{hint}</p>
    </div>
  );
}

type PopoverProps = {
  fileHistory: Record<string, ChangeTrail>;
  onSelectFile(path: string): void;
};

/** "File Changes" on the Changes tab: a searchable list of edited files, each opening its diff. */
export const ChangedFilesPopover = memo(({ fileHistory, onSelectFile }: PopoverProps) => {
  const [search, setSearch] = useState('');
  const appliedSearch = useSettled(search, SEARCH_SETTLE_MS);
  const entries = useMemo(() => Object.entries(fileHistory), [fileHistory]);
  const listed = useMemo(() => filterChangedFiles(entries, appliedSearch), [entries, appliedSearch]);
  const count = entries.length;

  const copyPaths = () =>
    Promise.resolve(listed.map(([path]) => path).join('\n'))
      .then((text) => navigator.clipboard.writeText(text))
      .then(
        () => notify('File list copied to clipboard', { icon: <span className="i-ph:check-circle text-accent-500" /> }),
        () => notify.error('Could not copy the file list'),
      );

  return (
    <div className="flex gap-2 items-center">
      <Root>
        <Trigger asChild>
          <button
            type="button"
            className="flex items-center gap-2 rounded-lg bg-devr-elements-background-depth-2 px-3 py-1.5 text-sm text-devr-elements-item-contentDefault transition-colors hover:bg-devr-elements-background-depth-3"
          >
            File Changes
            {count ? (
              <span
                aria-label={`${count} changed`}
                className="flex h-5 w-5 items-center justify-center rounded-full border border-accent-500/30 bg-accent-500/20 text-xs text-accent-500"
              >
                {count}
              </span>
            ) : null}
          </button>
        </Trigger>
        <Portal>
          <Content
            align="end"
            sideOffset={8}
            className="z-50 w-80 rounded-xl border border-devr-elements-borderColor bg-devr-elements-background-depth-2 shadow-xl outline-none"
          >
            <section className="p-2">
              <label className="relative mx-2 mb-2 block">
                <span className="sr-only">Search changed files</span>
                <input
                  type="text"
                  value={search}
                  placeholder={'Search files...'}
                  onChange={({ target }) => setSearch(target.value)}
                  className="w-full rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-1 py-1.5 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                />
                <span className="i-ph:magnifying-glass absolute left-2 top-1/2 -translate-y-1/2 text-devr-elements-textTertiary" />
              </label>

              <div className="overflow-y-auto max-h-60">
                {listed.length ? (
                  listed.map(([path, trail]) => (
                    <ChangedFileRow key={path} path={path} trail={trail} onOpen={() => onSelectFile(path)} />
                  ))
                ) : (
                  <EmptyList searching={search !== ''} />
                )}
              </div>
            </section>

            {count ? (
              <footer className="border-t border-devr-elements-borderColor p-2">
                <button
                  type="button"
                  onClick={() => void copyPaths()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-devr-elements-background-depth-1 px-3 py-1.5 text-sm text-devr-elements-textTertiary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
                >
                  Copy File List
                </button>
              </footer>
            ) : null}
          </Content>
        </Portal>
      </Root>
    </div>
  );
});
