import { useStore } from '@nanostores/react';
import { useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import {
  collectLocks,
  headerCheckState,
  keepVisible,
  plural,
  projectRelative,
  visibleLocks,
  type LockFilter,
  type LockedItem,
} from './lock-list';
import { Checkbox } from '~/components/ui/Checkbox';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { classNames as cx } from '~/utils/classNames';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';

const FIELD =
  'h-6 rounded border border-devr-elements-borderColor bg-devr-elements-background-depth-2 text-xs text-devr-elements-textPrimary focus:outline-none';

const TICK = 'h-3 w-3 rounded border-devr-elements-borderColor';

const ROW =
  'group flex items-center gap-2 rounded px-2 py-1 text-devr-elements-textTertiary transition-colors hover:bg-devr-elements-background-depth-2';

const FILTERS: ReadonlyArray<[LockFilter, string]> = [
  ['all', 'All'],
  ['files', 'Files'],
  ['folders', 'Folders'],
];

const LABELS = {
  search: 'Search…',
  pickAll: 'Select all items',
  unlockPicked: 'Unlock all selected items',
  empty: 'Nothing is locked here',
};

function release(item: LockedItem) {
  if (item.type === 'folder') {
    workbench.unlockFolder(item.path);
  } else {
    workbench.unlockFile(item.path);
  }
}

/* The Locks tab beside the file tree: find, select and unlock what the AI may not change. */
export function LockManager() {
  const tree = useStore(workbench.files);
  const [show, setShow] = useState<LockFilter>('all');
  const [needle, setNeedle] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const allLocks = useMemo(() => collectLocks(tree), [tree]);
  const rows = useMemo(() => visibleLocks(allLocks, show, needle), [allLocks, show, needle]);

  // Only rows on screen can be selected; anything filtered out or unlocked elsewhere drops away.
  const chosen = useMemo(() => keepVisible(picked, rows), [picked, rows]);

  const flip = (path: string) =>
    setPicked(chosen.has(path) ? new Set([...chosen].filter((p) => p !== path)) : new Set([...chosen, path]));

  const releaseChosen = () => {
    const targets = rows.filter(({ path }) => chosen.has(path));

    if (!targets.length) {
      toast.error('Select something to unlock first.');
      return;
    }

    targets.forEach(release);
    setPicked(new Set());
    toast.success(`Unlocked ${plural(targets.length, 'item')}.`);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center gap-1 border-b border-devr-elements-borderColor px-2 py-1">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search locked items</span>
          <span className="i-ph:magnifying-glass pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-devr-elements-textTertiary" />
          <input
            type="text"
            placeholder={LABELS.search}
            value={needle}
            onChange={({ target }) => setNeedle(target.value)}
            className={cx(FIELD, 'w-full min-w-0 py-0.5 pl-6 pr-2')}
          />
        </label>
        <select
          aria-label="Show"
          value={show}
          onChange={({ target }) => setShow(target.value as LockFilter)}
          className={cx(FIELD, 'px-1 py-0.5')}
        >
          {FILTERS.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </div>

      <div className="flex justify-between items-center px-2 py-1 text-xs text-devr-elements-textSecondary">
        <label className="flex items-center gap-2">
          <Checkbox
            aria-label={LABELS.pickAll}
            checked={headerCheckState(chosen, rows)}
            disabled={!rows.length}
            onCheckedChange={(state) => setPicked(new Set(state === true ? rows.map(({ path }) => path) : []))}
            className={TICK}
          />
          <span>All</span>
        </label>
        {chosen.size ? (
          <button
            type="button"
            title={LABELS.unlockPicked}
            onClick={releaseChosen}
            className="flex items-center gap-1 rounded bg-devr-elements-button-secondary-background px-2 py-0.5 text-xs text-devr-elements-button-secondary-text hover:bg-devr-elements-button-secondary-backgroundHover"
          >
            Unlock all
          </button>
        ) : null}
      </div>

      <div className="modern-scrollbar flex-1 overflow-auto p-1">
        {rows.length ? (
          <ul className="flex flex-col gap-1">
            {rows.map((item) => {
              const shown = projectRelative(item.path, PROJECT_ROOT);
              const on = chosen.has(item.path);
              const icon = item.type === 'folder' ? 'i-ph:folder-duotone' : 'i-ph:file-text-duotone';

              return (
                <li key={item.path} className={cx(ROW, on && 'bg-devr-elements-background-depth-2')}>
                  <Checkbox
                    aria-label={`Select ${shown}`}
                    checked={on}
                    onCheckedChange={() => flip(item.path)}
                    className={TICK}
                  />
                  <span aria-hidden="true" className={`shrink-0 text-xs ${icon}`} />
                  <span className="flex-1 truncate text-xs" title={item.path}>
                    {shown}
                  </span>
                  <button
                    type="button"
                    title="Unlock"
                    aria-label={`Unlock ${shown}`}
                    onClick={() => {
                      release(item);
                      toast.success(`${shown} unlocked`);
                    }}
                    className="flex items-center rounded bg-transparent px-1 py-0.5 text-xs hover:bg-devr-elements-background-depth-3"
                  >
                    <span aria-hidden className="i-ph:lock-open text-xs" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-devr-elements-textTertiary">
            <span aria-hidden className="i-ph:lock-open-duotone text-lg opacity-50" />
            <p className="m-0">{LABELS.empty}</p>
          </div>
        )}
      </div>

      <footer className="flex items-center justify-between border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2 py-1 text-xs text-devr-elements-textTertiary">
        {plural(rows.length, 'item')} • {chosen.size} selected
      </footer>
    </div>
  );
}
