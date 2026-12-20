import * as Ctx from '@radix-ui/react-context-menu';
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PropsWithChildren,
  type ReactNode,
} from 'react';
import { toast as notify } from 'react-toastify';
import {
  DEFAULT_HIDDEN_PATTERNS,
  buildTreeRows,
  countLineChanges,
  folderPathsOf,
  keepExistingFolders,
  relativeToRoot,
  targetFolderFor,
  toggleInSet,
  visibleTreeRows,
  type HiddenPattern,
  type TreeOptions,
  type TreeRow,
} from './file-tree-model';
import { confirmAction } from '~/components/ui/ConfirmHost';
import type { FileMap as ProjectFiles } from '~/lib/common/file-tree';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { workbenchStore as bench } from '~/lib/stores/workspace/workbench';
import type { FileHistory as ChangeTrail } from '~/types/actions';
import { classNames as cx } from '~/utils/classNames';
import { createScopedLogger, renderLogger } from '~/utils/logger';

/*
 * Workbench file explorer. The row model (ordering, hiding, collapsing) lives
 * in file-tree-model.ts; this file only draws rows and wires the per-row
 * context menu: create, copy path, lock/unlock, delete, and drop-to-upload.
 */

const log = createScopedLogger('file-tree');

const INDENT_PX = 8;

/** Keeps the row menu above the editor and preview overlays. */
const MENU_LAYER = { zIndex: 998 } as const;
const BASE_PADDING_PX = 6;

/*
 * rootFolder: only entries under this folder are listed.
 * hideRoot: leave out the row for rootFolder itself and start its children at depth 0.
 */
type FileTreeProps = Readonly<
  Pick<TreeOptions, 'rootFolder' | 'hideRoot'> & {
    /** Absolute path -> entry, as in the files store. */
    files?: ProjectFiles;

    /** Extra patterns on top of the defaults: a name to hide, or a RegExp tested on the full path. */
    hiddenFiles?: HiddenPattern[];

    /** Start with every folder closed (and close them again whenever the files change). */
    collapsed?: boolean;

    /** The highlighted row. */
    selectedFile?: string;

    /** Highlight a folder row when its path equals `selectedFile`. */
    allowFolderSelection?: boolean;

    /** Files drawn with an "unsaved" dot. */
    unsavedFiles?: ReadonlySet<string>;

    /** Line counts (+/-) shown next to changed files. */
    fileHistory?: Record<string, ChangeTrail>;
    className?: string;
    onFileSelect?(filePath: string): void;
  }
>;

const indentStyle = (depth: number) => ({ paddingLeft: `${BASE_PADDING_PX + depth * INDENT_PX}px` });

function copyText(text: string) {
  try {
    navigator.clipboard.writeText(text).catch((error: unknown) => log.error('Copy failed', error));
  } catch (error) {
    log.error('Copy failed', error);
  }
}

/** Run a store action that reports success as a boolean, toasting the outcome. */
async function runWithToast(action: () => boolean | Promise<boolean>, done: string, failed: string) {
  try {
    if (await action()) {
      notify.success(done);
    } else {
      notify.error(failed);
    }
  } catch (error) {
    notify.error(failed);
    log.error(failed, error);
  }
}

const FileTreeView = ({
  files = {},
  selectedFile,
  onFileSelect,
  rootFolder,
  hideRoot = false,
  collapsed = false,
  allowFolderSelection: foldersSelectable = false,
  hiddenFiles,
  unsavedFiles,
  fileHistory = {},
  className,
}: FileTreeProps) => {
  renderLogger.trace('FileTree render');

  const hidden = useMemo<HiddenPattern[]>(() => [...DEFAULT_HIDDEN_PATTERNS, ...(hiddenFiles ?? [])], [hiddenFiles]);

  const rows = useMemo(
    () => buildTreeRows(files, { rootFolder, hideRoot, hidden }),
    [files, rootFolder, hideRoot, hidden],
  );

  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(() =>
    collapsed ? folderPathsOf(rows) : new Set(),
  );

  useEffect(() => {
    setClosedFolders((previous) => (collapsed ? folderPathsOf(rows) : keepExistingFolders(previous, rows)));
  }, [rows, collapsed]);

  const shownRows = useMemo(() => visibleTreeRows(rows, closedFolders), [rows, closedFolders]);

  return (
    <div className={cx('text-sm', className, 'overflow-y-auto modern-scrollbar')}>
      {shownRows.map((row) => {
        const isFolder = row.kind === 'folder';

        return (
          <TreeItem
            key={row.fullPath}
            row={row}
            rootFolder={rootFolder}
            open={isFolder && !closedFolders.has(row.fullPath)}
            selected={selectedFile === row.fullPath && (!isFolder || foldersSelectable)}
            unsaved={!isFolder && unsavedFiles instanceof Set && unsavedFiles.has(row.fullPath)}
            history={isFolder ? undefined : fileHistory[row.fullPath]}
            onActivate={() => {
              if (isFolder) {
                setClosedFolders((previous) => toggleInSet(previous, row.fullPath));
              } else {
                onFileSelect?.(row.fullPath);
              }
            }}
          />
        );
      })}
    </div>
  );
};

export const FileTree = memo(FileTreeView);
export { FileTree as default };

interface TreeItemProps {
  row: TreeRow;
  rootFolder: string | undefined;
  open: boolean;
  selected: boolean;
  unsaved: boolean;
  history?: ChangeTrail;
  onActivate(): void;
}

function TreeItem({ row, rootFolder, open, selected, unsaved, history, onActivate }: TreeItemProps) {
  const isFolder = row.kind === 'folder';

  const locked = isFolder ? bench.isFolderLocked(row.fullPath).isLocked : bench.isFileLocked(row.fullPath).locked;

  const changes = useMemo(() => countLineChanges(history), [history]);

  const icon = isFolder
    ? open
      ? 'i-ph:caret-down scale-98'
      : 'i-ph:caret-right scale-98'
    : cx('i-ph:file-duotone scale-98', !selected && 'group-hover:text-devr-elements-item-contentActive');

  return (
    <RowMenu row={row} rootFolder={rootFolder} locked={locked}>
      <button
        type="button"
        aria-expanded={isFolder ? open : undefined}
        aria-current={selected ? 'true' : undefined}
        className={cx(
          'group flex items-center gap-1.5 w-full pr-2 border-2 border-transparent text-faded py-0.5',
          selected
            ? 'text-devr-elements-item-contentAccent bg-devr-elements-item-backgroundAccent'
            : 'bg-transparent text-devr-elements-item-contentDefault hover:text-devr-elements-item-contentActive hover:bg-devr-elements-item-backgroundActive',
        )}
        style={indentStyle(row.depth)}
        onClick={onActivate}
      >
        <span className={cx('scale-120 shrink-0', icon)} />
        <span className="flex items-center w-full min-w-0 text-left">
          <span className="flex-1 truncate pr-2">{row.name}</span>
          <span className="flex items-center gap-1 shrink-0">
            {changes.additions > 0 && <span className="text-xs text-green-500">+{changes.additions}</span>}
            {changes.deletions > 0 && <span className="text-xs text-red-500">-{changes.deletions}</span>}
            {locked && (
              <span
                className="shrink-0 i-ph:lock-simple scale-80 text-red-500"
                title={isFolder ? 'Folder is locked' : 'File is locked'}
                data-testid="tree-lock"
              />
            )}
            {unsaved && (
              <span
                className="shrink-0 i-ph:circle-fill scale-68 text-orange-500"
                title="Unsaved changes"
                data-testid="tree-unsaved"
              />
            )}
          </span>
        </span>
      </button>
    </RowMenu>
  );
}

type Draft = 'file' | 'folder' | null;

type RowMenuProps = PropsWithChildren<{ row: TreeRow; rootFolder: string | undefined; locked: boolean }>;

function RowMenu({ row, rootFolder, locked, children }: RowMenuProps) {
  const [draft, setDraft] = useState<Draft>(null);
  const [dropping, setDropping] = useState(false);
  const canEdit = useCanEdit();
  const isFolder = row.kind === 'folder';
  const noun = isFolder ? 'Folder' : 'File';
  const destination = targetFolderFor(row);

  const create = async (kind: 'file' | 'folder', name: string) => {
    setDraft(null);

    const target = `${destination === '/' ? '' : destination}/${name}`;

    if (kind === 'file') {
      await runWithToast(() => bench.createFile(target, ''), 'File created', 'Could not create the file');
    } else {
      await runWithToast(() => bench.createFolder(target), 'Folder created', 'Could not create the folder');
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete ${row.name}?`,
      description: isFolder ? 'This folder and everything in it will be deleted.' : 'This file will be deleted.',
      confirmLabel: 'Delete',
      destructive: true,
    });

    if (!ok) {
      return;
    }

    await runWithToast(
      () => (isFolder ? bench.deleteFolder(row.fullPath) : bench.deleteFile(row.fullPath)),
      `${noun} deleted`,
      `Could not delete the ${noun.toLowerCase()}`,
    );
  };

  const setLock = (lock: boolean) => {
    const action = () => {
      if (isFolder) {
        return lock ? bench.lockFolder(row.fullPath) : bench.unlockFolder(row.fullPath);
      }

      return lock ? bench.lockFile(row.fullPath) : bench.unlockFile(row.fullPath);
    };

    void runWithToast(
      action,
      `${noun} ${lock ? 'locked' : 'unlocked'}`,
      `Could not ${lock ? 'lock' : 'unlock'} the ${noun.toLowerCase()}`,
    );
  };

  // the row handles every drag event itself, so the browser never opens a dropped file
  const hover = (over: boolean) => (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropping(over);
  };

  const onDrop = async (event: DragEvent) => {
    hover(false)(event);

    if (!canEdit) {
      return;
    }

    const dropped = Array.from(event.dataTransfer.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);

    for (const file of dropped) {
      const target = `${destination === '/' ? '' : destination}/${file.name}`;

      await runWithToast(
        async () => bench.createFile(target, new Uint8Array(await file.arrayBuffer())),
        `Uploaded ${file.name}`,
        `Could not upload ${file.name}`,
      );
    }
  };

  return (
    <>
      <Ctx.Root>
        <Ctx.Trigger asChild>
          <div
            className={cx(
              'relative',
              dropping &&
                canEdit &&
                'bg-devr-elements-background-depth-2 border border-dashed border-devr-elements-item-contentAccent rounded-md',
            )}
            onDragOver={hover(true)}
            onDragLeave={hover(false)}
            onDrop={onDrop}
          >
            {children}
          </div>
        </Ctx.Trigger>
        <Ctx.Portal>
          <Ctx.Content
            style={MENU_LAYER}
            className="w-56 border border-devr-elements-borderColor rounded-md z-context-menu bg-devr-elements-background-depth-1 dark:bg-devr-elements-background-depth-2 data-[state=open]:animate-in animate-duration-100 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98"
          >
            {canEdit ? (
              <MenuGroup>
                <MenuItem icon="i-ph:file-plus" onSelect={() => setDraft('file')}>
                  New File
                </MenuItem>
                <MenuItem icon="i-ph:folder-plus" onSelect={() => setDraft('folder')}>
                  New Folder
                </MenuItem>
              </MenuGroup>
            ) : null}
            <MenuGroup divided={canEdit}>
              <MenuItem icon="i-ph:copy" onSelect={() => copyText(row.fullPath)}>
                Copy path
              </MenuItem>
              <MenuItem icon="i-ph:copy-simple" onSelect={() => copyText(relativeToRoot(row.fullPath, rootFolder))}>
                Copy relative path
              </MenuItem>
            </MenuGroup>
            {canEdit ? (
              <>
                <MenuGroup divided>
                  {locked ? (
                    <MenuItem icon="i-ph:lock-key-open" onSelect={() => setLock(false)}>
                      Unlock {noun}
                    </MenuItem>
                  ) : (
                    <MenuItem icon="i-ph:lock-simple" onSelect={() => setLock(true)}>
                      Lock {noun}
                    </MenuItem>
                  )}
                </MenuGroup>
                <MenuGroup divided>
                  <MenuItem icon="i-ph:trash" tone="danger" onSelect={() => void remove()}>
                    Delete {noun}
                  </MenuItem>
                </MenuGroup>
              </>
            ) : null}
          </Ctx.Content>
        </Ctx.Portal>
      </Ctx.Root>
      {draft && (
        <NameInput
          depth={row.kind === 'folder' ? row.depth + 1 : row.depth}
          icon={draft === 'file' ? 'i-ph:file-plus' : 'i-ph:folder-plus'}
          label={draft === 'file' ? 'New file name' : 'New folder name'}
          onSubmit={(name) => void create(draft, name)}
          onCancel={() => setDraft(null)}
        />
      )}
    </>
  );
}

function MenuGroup({ divided = false, children }: { divided?: boolean; children: ReactNode }) {
  return (
    <Ctx.Group className={cx('p-1', divided && 'border-t-px border-solid border-devr-elements-borderColor')}>
      {children}
    </Ctx.Group>
  );
}

type MenuItemProps = PropsWithChildren<{ icon: string; tone?: 'danger'; onSelect(): void }>;

function MenuItem({ icon, tone, onSelect, children: label }: MenuItemProps) {
  return (
    <Ctx.Item
      onSelect={onSelect}
      className={cx(
        'flex items-center gap-2 px-2 py-1.5 outline-0 text-sm cursor-pointer ws-nowrap rounded-md hover:bg-devr-elements-item-backgroundActive data-[highlighted]:bg-devr-elements-item-backgroundActive',
        tone === 'danger'
          ? 'text-red-500'
          : 'hover:text-devr-elements-item-contentActive text-devr-elements-item-contentDefault',
      )}
    >
      <span className={cx('size-4 shrink-0', icon)} />
      {label}
    </Ctx.Item>
  );
}

type NameInputProps = {
  depth: number;
  icon: string;

  /** Doubles as the field's placeholder and accessible name. */
  label: string;
  onSubmit(name: string): void;
  onCancel(): void;
};

/** Inline name field shown under a row while creating a file or folder. Enter saves, Escape or blur cancels. */
function NameInput({ depth, icon, label, onSubmit, onCancel }: NameInputProps) {
  const field = useRef<HTMLInputElement>(null);

  // The context menu hands focus back to its trigger as it closes, so take it a moment later.
  useEffect(() => {
    const timer = window.setTimeout(() => field.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, []);

  const keyActions: Partial<Record<string, (typed: string) => void>> = {
    Escape: () => onCancel(),
    Enter: (typed) => typed && onSubmit(typed),
  };

  const onKeyDown = (key: KeyboardEvent<HTMLInputElement>) => {
    const act = keyActions[key.key];

    if (act) {
      key.preventDefault();
      act(key.currentTarget.value.trim());
    }
  };

  return (
    <div
      className="flex items-center w-full px-2 py-0.5 bg-devr-elements-background-depth-4 border border-devr-elements-item-contentAccent text-devr-elements-textPrimary"
      style={indentStyle(depth)}
    >
      <span className={cx('scale-120 shrink-0 text-devr-elements-textTertiary', icon)} />
      <input
        ref={field}
        type="text"
        aria-label={label}
        placeholder={label}
        className="ml-2 flex-1 min-w-0 py-0.5 bg-transparent border-none outline-none text-sm text-devr-elements-textPrimary placeholder:text-devr-elements-textTertiary"
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          if (event.relatedTarget !== field.current) {
            onCancel();
          }
        }}
      />
    </div>
  );
}
