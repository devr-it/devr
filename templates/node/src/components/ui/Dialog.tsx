import { useId, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useModal } from './useModal';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;

  /** Buttons, right-aligned: cancel first, then the main action. */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl' };

/** A centred modal for short tasks: a form, a confirmation, details. */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md' }: DialogProps) {
  const modal = useModal(open, onClose);
  const titleId = useId();

  return (
    <dialog
      {...modal}
      aria-labelledby={titleId}
      className={cn(
        'w-[calc(100%-2rem)] rounded-2xl border border-border bg-surface p-0 text-foreground shadow-pop backdrop:bg-black/40 backdrop:backdrop-blur-[2px] open:animate-pop-in',
        widths[size],
      )}
    >
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <div className="flex items-start justify-between gap-4 px-6 pb-2 pt-5">
            <div>
              <h2 id={titleId} className="text-lg font-semibold">
                {title}
              </h2>
              {description && <p className="mt-1 text-sm text-muted">{description}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-2 rounded-lg p-1.5 text-muted transition hover:bg-surface-muted hover:text-foreground"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          {children && <div className="overflow-y-auto px-6 py-3">{children}</div>}
          {footer && <div className="flex flex-col-reverse gap-2 px-6 pb-5 pt-3 sm:flex-row sm:justify-end">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
