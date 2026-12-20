import type { MouseEvent as ReactMouseEvent, UIEvent as ReactUIEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import * as row from './history-item-model';
import { loadTranscript as warmTranscript } from '~/components/chat/load-transcript';
import { Checkbox as Tick } from '~/components/ui/Checkbox';
import Hint from '~/components/ui/Tooltip';
import * as hooks from '~/lib/hooks';
import * as storage from '~/lib/persistence';
import { classNames as cx } from '~/utils/classNames';

type RowCallbacks = {
  onDelete?: (event: ReactUIEvent) => void;
  onDuplicate?: (id: string) => void;
  onOpen?: () => void;
};

/** Without `onToggleSelection` the row cannot be picked (it stays in the list, without a checkbox). */
type RowSelection = { selectionMode?: boolean; isSelected?: boolean; onToggleSelection?: (id: string) => void };
type RowData = { item: storage.ChatHistoryEntry; activeChatId?: string; exportChat: (id?: string) => void };

/*
 * One project in the sidebar: a link to it, with export, duplicate, rename and delete on hover.
 * Rename is for those who can edit it; Delete shows only when the panel passes `onDelete`.
 */
export function HistoryItem(props: RowData & RowCallbacks & RowSelection) {
  const { item: project, activeChatId: openId, exportChat: exportProject } = props;
  const picking = props.selectionMode ?? false;
  const pickable = picking && Boolean(props.onToggleSelection);
  const ticked = props.isSelected ?? false;

  const routeParams = useParams();
  const [query] = useSearchParams();
  const routeId = routeParams.id;

  const current = row.isOpenChat(project, {
    activeChatId: openId,
    urlId: routeId,
    byRecord: query.get('by') === 'record',
  });

  const naming = hooks.useEditChatDescription({
    customChatId: project.id,
    initialDescription: project.description,
    syncWithGlobalStore: current,
  });

  const title = naming.currentDescription;

  // Warm the project and the transcript code while the pointer is on the row.
  const preload = () => {
    if (picking || current) {
      return;
    }

    if (!project.useRecordId) {
      storage.prefetchChat(storage.db, project.urlId, project.id);
    }

    warmTranscript().catch(() => undefined);
  };

  const flipTick = () => props.onToggleSelection?.(project.id);

  const onLinkClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (picking) {
      event.preventDefault();
      return;
    }

    if (!row.isPlainClick(event)) {
      return;
    }

    // The first save can list a build while it is still on the home route; stay put.
    if (current && !routeId) {
      event.preventDefault();
      return;
    }

    props.onOpen?.();
  };

  const rowLook = [
    'group relative flex items-center justify-between overflow-hidden rounded-[12px] px-2 py-1.5 text-sm text-devr-elements-textPrimary transition-colors hover:bg-devr-elements-background-depth-2',
    current ? 'bg-accent-500/10 hover:bg-accent-500/12' : '',
    pickable ? 'cursor-pointer' : '',
  ];

  return (
    <div className={cx(...rowLook)} onMouseEnter={preload} onClick={pickable ? flipTick : undefined}>
      {pickable ? (
        <div className="mr-2 flex items-center" onClick={(event) => event.stopPropagation()}>
          <Tick
            id={`select-${project.id}`}
            className="h-4 w-4"
            aria-label={`Select ${title}`}
            checked={ticked}
            onCheckedChange={flipTick}
          />
        </div>
      ) : null}

      {naming.editing ? (
        <form className="flex flex-1 items-center gap-2" onSubmit={naming.handleSubmit}>
          <input
            autoFocus
            type="text"
            aria-label="Project name"
            className="flex-1 rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-1.5 text-sm text-devr-elements-textPrimary focus:outline-none focus:ring-1 focus:ring-devr-elements-borderColorActive/50"
            value={title}
            onBlur={naming.handleBlur}
            onChange={naming.handleChange}
            onKeyDown={naming.handleKeyDown}
          />
          <button
            type="submit"
            aria-label="Save name"
            className="i-ph:check h-4 w-4 text-gray-500 transition-colors hover:text-accent-500"
            onMouseDown={naming.handleSubmit}
          />
        </form>
      ) : (
        <>
          <Link
            className="relative flex w-full min-w-0 items-center"
            to={row.chatHref(project)}
            onFocus={preload}
            onClick={onLinkClick}
          >
            <span
              aria-hidden="true"
              style={{ background: row.tileColor(project.id) }}
              className="mr-2.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] text-[13px] font-semibold text-white"
            >
              {row.tileLetter(title)}
            </span>
            <Hint tooltip={row.rowTooltip(title, project.ownerName)}>
              <span className="min-w-0 flex-1 pr-2 group-hover:pr-24">
                <span className={`block truncate text-[13px] ${current ? 'font-semibold' : 'font-medium'}`}>
                  {title}
                </span>
                <span className="block truncate text-[11.5px] text-devr-elements-textTertiary">
                  {row.rowSubtitle(project)}
                </span>
              </span>
            </Hint>
          </Link>
          {picking ? null : (
            <div className="absolute bottom-0 right-2 top-0 flex items-center px-2">
              <div className="flex items-center gap-2.5 rounded-full bg-devr-elements-background-depth-1 px-2 py-1 text-gray-400 opacity-0 shadow-[var(--studio-shadow-sm)] transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 dark:text-gray-500">
                <RowAction label="Export" icon="i-ph:download-simple" run={() => exportProject(project.id)} />
                {props.onDuplicate ? (
                  <RowAction label="Duplicate" icon="i-ph:copy" run={() => props.onDuplicate?.(project.id)} />
                ) : null}
                {project.access === 'view' ? null : (
                  <RowAction label="Rename" icon="i-ph:pencil-fill" run={naming.toggleEditMode} />
                )}
                {props.onDelete ? (
                  <RowAction label="Delete" icon="i-ph:trash" danger run={(event) => props.onDelete?.(event)} />
                ) : null}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

type RowActionProps = {
  label: string;
  icon: string;
  danger?: boolean;
  run: (event: ReactMouseEvent<HTMLButtonElement>) => void;
};

/* A hover icon button that acts without following the row's link. */
function RowAction({ label, icon, danger = false, run }: RowActionProps) {
  const hoverTone = danger
    ? 'hover:text-red-500 dark:hover:text-red-400'
    : 'hover:text-accent-500 dark:hover:text-accent-400';

  const act = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // The button sits inside the row's link: keep the click from navigating or bubbling.
    event.stopPropagation();
    event.preventDefault();
    run(event);
  };

  return (
    <Hint tooltip={label} position="bottom" sideOffset={4}>
      <button
        type="button"
        aria-label={label}
        className={cx('h-4 w-4 text-gray-400 transition-colors dark:text-gray-500', hoverTone, icon)}
        onClick={act}
      />
    </Hint>
  );
}
