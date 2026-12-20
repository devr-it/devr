import type { KeyboardEvent, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;

  /** Opens a row (details, edit). Rows become keyboard-focusable. */
  onRowClick?: (row: T) => void;

  /** Per-row buttons or a DropdownMenu, shown at the end of the row. */
  actions?: (row: T) => ReactNode;
  caption?: string;
}

/*
 * A table on wide screens and a list of cards on phones: the first column is
 * the card's title, the rest become label/value lines.
 */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, actions, caption }: DataTableProps<T>) {
  const [first, ...rest] = columns;

  const rowProps = (row: T) =>
    onRowClick
      ? {
          tabIndex: 0,
          onClick: () => onRowClick(row),
          onKeyDown: (event: KeyboardEvent) => event.key === 'Enter' && onRowClick(row),
        }
      : {};

  const stop = { onClick: (event: { stopPropagation: () => void }) => event.stopPropagation() };

  return (
    <>
      <div className="hidden overflow-x-auto rounded-xl border border-border bg-surface shadow-card md:block">
        <table className="w-full text-left text-sm">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead>
            <tr className="border-b border-border bg-surface-muted/60">
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn('px-5 py-3 text-xs font-medium text-muted', column.align === 'right' && 'text-right')}
                >
                  {column.header}
                </th>
              ))}
              {actions && (
                <th scope="col" className="w-12 px-5 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr
                key={rowKey(row)}
                {...rowProps(row)}
                className={cn('transition-colors hover:bg-surface-muted/60', onRowClick && 'cursor-pointer')}
              >
                {columns.map((column, index) => (
                  <td
                    key={column.key}
                    className={cn(
                      'px-5 py-3.5 align-middle',
                      index === 0 ? 'font-medium text-foreground' : 'text-muted',
                      column.align === 'right' && 'text-right tabular-nums',
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
                {actions && (
                  <td className="px-3 py-2 text-right" {...stop}>
                    {actions(row)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-3 md:hidden" aria-label={caption}>
        {rows.map((row) => (
          <li
            key={rowKey(row)}
            {...rowProps(row)}
            className={cn('rounded-xl border border-border bg-surface p-4 shadow-card', onRowClick && 'cursor-pointer active:bg-surface-muted')}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 font-medium text-foreground">{first.cell(row)}</div>
              {actions && (
                <div className="-mr-2 -mt-2" {...stop}>
                  {actions(row)}
                </div>
              )}
            </div>
            {rest.length > 0 && (
              <dl className="mt-3 space-y-1.5 text-sm">
                {rest.map((column) => (
                  <div key={column.key} className="flex justify-between gap-4">
                    <dt className="text-muted">{column.header}</dt>
                    <dd className="min-w-0 text-right text-foreground">{column.cell(row)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
