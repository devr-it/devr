import { useStore } from '@nanostores/react';
import { diffLines } from 'diff';
import { memo, useEffect, useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import type { FileHistory } from '~/types/actions';

/*
 * The Changes tab: the selected file as it is now next to how it began in
 * this session, rendered as a single column of kept, added and removed lines
 * with the line number from each side.
 */

/** Past this size (per side) we do not try to diff. */
const DIFF_SIZE_LIMIT = 1_000_000;

/** How many saved versions a file keeps in its history. */
const HISTORY_DEPTH = 10;

const CONTROL_CHARS = /[\x00-\x08\x0E-\x1F]/;

export interface DiffRow {
  kind: 'same' | 'added' | 'removed';
  text: string;
  before?: number;
  after?: number;
}

const unixNewlines = (text: string) => text.replace(/\r\n/g, '\n');

/** A chunk's lines, without the empty piece after a trailing newline. */
function splitChunk(chunk: string): string[] {
  const pieces = unixNewlines(chunk).split('\n');
  return pieces.at(-1) === '' ? pieces.slice(0, -1) : pieces;
}

/** Rows for a unified diff; null when either side is binary or too large to compare. */
export function diffRows(before: string, after: string): DiffRow[] | null {
  const tooBig = Math.max(before.length, after.length) > DIFF_SIZE_LIMIT;

  if (tooBig || CONTROL_CHARS.test(before) || CONTROL_CHARS.test(after)) {
    return null;
  }

  const counters = { before: 1, after: 1 };

  return diffLines(unixNewlines(before), unixNewlines(after)).flatMap((chunk) => {
    const kind: DiffRow['kind'] = chunk.added ? 'added' : chunk.removed ? 'removed' : 'same';

    return splitChunk(chunk.value).map((text): DiffRow => {
      const row: DiffRow = { kind, text };

      if (kind !== 'added') {
        row.before = counters.before++;
      }

      if (kind !== 'removed') {
        row.after = counters.after++;
      }

      return row;
    });
  });
}

/** Equal once newline style and trailing whitespace are set aside. */
const sameText = (left: string, right: string) => unixNewlines(left).trimEnd() === unixNewlines(right).trimEnd();

/** The file's history after a new edit: started on the first change, one version per distinct content. */
export function recordVersion(history: FileHistory | undefined, original: string, current: string): FileHistory | null {
  const origin = history ? history.originalContent : original;
  const newest = history?.versions.at(-1)?.content;
  const unchanged = newest === undefined ? !history && sameText(origin, current) : sameText(newest, current);

  if (unchanged) {
    return null;
  }

  const timestamp = Date.now();
  const versions = (history?.versions ?? []).concat({ timestamp, content: current });

  return {
    originalContent: origin,
    lastModified: timestamp,
    changes: diffLines(origin, current),
    versions: versions.slice(-HISTORY_DEPTH),
    changeSource: 'auto-save',
  };
}

const TONE = {
  same: { row: '', mark: '', sign: ' ' },
  added: { row: 'bg-green-500/10', mark: 'text-green-600 dark:text-green-400', sign: '+' },
  removed: { row: 'bg-red-500/10', mark: 'text-red-600 dark:text-red-400', sign: '-' },
} as const;

const GUTTER = 'w-12 shrink-0 select-none pr-2 text-right text-devr-elements-textTertiary';

function Notice(props: { children: ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-devr-elements-background-depth-1 px-6 text-center text-[13px] text-devr-elements-textSecondary">
      {props.children}
    </div>
  );
}

function DiffLine({ row }: { row: DiffRow }) {
  const tone = TONE[row.kind];

  return (
    <div role="row" className={`flex min-w-max ${tone.row}`}>
      <span className={GUTTER}>{row.before ?? ''}</span>
      <span className={GUTTER}>{row.after ?? ''}</span>
      <span className={`w-5 shrink-0 select-none text-center ${tone.mark}`}>{tone.sign}</span>
      <span className="whitespace-pre pr-4 text-devr-elements-textPrimary">{row.text}</span>
    </div>
  );
}

type HistoryMap = Record<string, FileHistory>;

export const DiffView = memo(
  (props: { fileHistory: HistoryMap; setFileHistory: Dispatch<SetStateAction<HistoryMap>> }) => {
    const { fileHistory, setFileHistory } = props;
    const fileMap = useStore(workbenchStore.files);
    const path = useStore(workbenchStore.selectedFile);
    const openDoc = useStore(workbenchStore.currentDocument);

    const entry = path ? fileMap[path] : undefined;
    const isText = entry?.type === 'file';
    const onDisk = isText && !entry.isBinary ? entry.content : '';
    const live = openDoc?.value ?? '';

    // Record a version whenever the editor's text moves on.
    useEffect(() => {
      if (path && openDoc && isText) {
        setFileHistory((all) => {
          const updated = recordVersion(all[path], onDisk, live);
          return updated ? { ...all, [path]: updated } : all;
        });
      }
    }, [path, live, onDisk, setFileHistory]);

    const baseline = (path && fileHistory[path]?.originalContent) ?? onDisk;
    const rows = useMemo(() => diffRows(baseline, live), [baseline, live]);

    if (!path || !openDoc) {
      return <Notice>Select a file to see its changes.</Notice>;
    }

    if (!rows) {
      return <Notice>This file is binary or too large to compare.</Notice>;
    }

    const tally = { added: 0, removed: 0, same: 0 };
    rows.forEach((row) => tally[row.kind]++);

    const changed = tally.added + tally.removed > 0;

    return (
      <div className="flex h-full flex-col bg-devr-elements-background-depth-1">
        <header className="flex items-center gap-3 border-b border-devr-elements-borderColor px-4 py-2 text-[12.5px]">
          <span title={path} className="min-w-0 flex-1 truncate font-mono text-devr-elements-textPrimary">
            {path.slice(path.lastIndexOf('/') + 1)}
          </span>
          {changed ? (
            <>
              <span className={TONE.added.mark}>+{tally.added}</span>
              <span className={TONE.removed.mark}>−{tally.removed}</span>
            </>
          ) : (
            <span className="text-devr-elements-textTertiary">No changes</span>
          )}
        </header>
        {changed ? (
          <div role="table" aria-label="Changes" className="flex-1 overflow-auto font-mono text-[12.5px] leading-[1.6]">
            {rows.map((row, index) => (
              <DiffLine key={index} row={row} />
            ))}
          </div>
        ) : (
          <Notice>This file has not changed since you opened the project.</Notice>
        )}
      </div>
    );
  },
);
