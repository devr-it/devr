import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export type MenuItem =
  | { label: string; icon?: LucideIcon; onSelect: () => void; tone?: 'danger'; disabled?: boolean }
  | { separator: true };

export interface DropdownMenuProps {
  items: MenuItem[];

  /** The trigger's content, e.g. <MoreHorizontal /> or a name with a chevron. */
  trigger: ReactNode;

  /** Accessible name for the trigger, required when it is only an icon. */
  label: string;
  className?: string;
}

/** A small menu of actions: arrow keys move, Enter picks, Escape closes. It never gets cut off by a table or card. */
export function DropdownMenu({ items, trigger, label, className }: DropdownMenuProps) {
  const [position, setPosition] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus = false) => {
    setPosition(null);

    if (refocus) {
      button.current?.focus();
    }
  };

  const open = () => {
    const rect = button.current!.getBoundingClientRect();
    const up = window.innerHeight - rect.bottom < 240 && rect.top > 240;
    setPosition({ top: up ? rect.top - 6 : rect.bottom + 6, right: window.innerWidth - rect.right, up });
  };

  useEffect(() => {
    if (!position) {
      return;
    }

    menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();

    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) {
        close();
      }
    };
    const dismiss = () => close();

    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);

    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [position]);

  const onKeyDown = (event: KeyboardEvent) => {
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const go = (next: number) => buttons[(next + buttons.length) % buttons.length]?.focus();

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      go(index + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      go(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      go(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      go(-1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') {
      close();
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(position)}
        aria-controls={position ? id : undefined}
        onClick={() => (position ? close() : open())}
        className={cn(
          'inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg px-2 text-sm text-muted transition hover:bg-surface-muted hover:text-foreground aria-expanded:bg-surface-muted [&>svg]:h-4 [&>svg]:w-4',
          className,
        )}
      >
        {trigger}
      </button>
      {position && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          style={{ top: position.top, right: position.right }}
          className={cn(
            'fixed z-50 min-w-44 rounded-xl border border-border bg-surface p-1 shadow-pop',
            position.up ? '-translate-y-full animate-fade-in' : 'animate-pop-in',
          )}
        >
          {items.map((item, index) =>
            'separator' in item ? (
              <div key={index} role="separator" className="my-1 h-px bg-border" />
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  close(true);
                  item.onSelect();
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm outline-none transition focus:bg-surface-muted disabled:opacity-50',
                  item.tone === 'danger' ? 'text-danger' : 'text-foreground',
                )}
              >
                {item.icon && <item.icon className="h-4 w-4 opacity-70" aria-hidden="true" />}
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
