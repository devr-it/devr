import { useRef, type KeyboardEvent } from 'react';
import { tabIndexForKey } from './tabs-logic';
import { classNames } from '~/utils/classNames';

/*
 * A row of tabs in Devr's segmented look (the Hub's), following the ARIA tabs
 * pattern: one tab in the Tab order (roving tabindex), arrow keys, Home and End
 * move between tabs and select them, and each tab names the panel it controls.
 * Callers render the panel with `tabPanelProps(idPrefix, selected)`.
 */

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: string;
  count?: number;
}

export function tabId(idPrefix: string, id: string) {
  return `${idPrefix}-tab-${id}`;
}

export function tabPanelProps(idPrefix: string, selected: string) {
  return {
    id: `${idPrefix}-panel`,
    role: 'tabpanel' as const,
    'aria-labelledby': tabId(idPrefix, selected),
    tabIndex: 0,
  };
}

export function Tabs<T extends string>({
  items,
  selected,
  onSelect,
  label,
  idPrefix,
  className,
}: {
  items: readonly TabItem<T>[];
  selected: T;
  onSelect: (id: T) => void;
  label: string;
  idPrefix: string;
  className?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = tabIndexForKey(event.key, index, items.length);

    if (next === null) {
      return;
    }

    event.preventDefault();
    buttons.current[next]?.focus();
    onSelect(items[next].id);
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      className={classNames(
        'flex max-w-full gap-0.5 overflow-x-auto rounded-[12px] bg-devr-elements-background-depth-3 p-1 [scrollbar-width:none]',
        className,
      )}
    >
      {items.map((item, index) => {
        const isSelected = item.id === selected;

        return (
          <button
            key={item.id}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="tab"
            id={tabId(idPrefix, item.id)}
            aria-selected={isSelected}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={classNames(
              'inline-flex h-8 flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] px-1.5 text-[13px] outline-none transition-colors sm:flex-none sm:px-3',
              'focus-visible:ring-2 focus-visible:ring-accent-500/50',
              isSelected
                ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
                : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            )}
          >
            {item.icon ? (
              <span aria-hidden="true" className={classNames(item.icon, 'hidden text-[15px] sm:inline-block')} />
            ) : null}
            {item.label}
            {item.count !== undefined ? (
              <span className="text-[11.5px] tabular-nums text-devr-elements-textTertiary">{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
