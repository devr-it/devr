import { useCallback, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { ToastContext, type ToastInput } from './toast-context';

const icons = { success: CircleCheck, danger: CircleAlert, neutral: Info };
const colors = { success: 'text-success', danger: 'text-danger', neutral: 'text-primary-ink' };

/** Wrap the app once; then call useToast() anywhere. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Array<ToastInput & { id: number }>>([]);

  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);

  const toast = useCallback(
    (input: ToastInput) => {
      const id = Date.now() + Math.random();
      setToasts((current) => [...current.slice(-2), { ...input, id }]);
      setTimeout(() => dismiss(id), 4000);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 bottom-20 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:bottom-6 sm:right-6 sm:items-end lg:bottom-6"
      >
        {toasts.map(({ id, title, description, tone = 'success' }) => {
          const Icon = icons[tone];

          return (
            <div
              key={id}
              className="pointer-events-auto flex w-full max-w-sm animate-pop-in items-start gap-3 rounded-xl border border-border bg-surface p-4 shadow-pop"
            >
              <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', colors[tone])} aria-hidden="true" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium text-foreground">{title}</p>
                {description && <p className="mt-0.5 text-muted">{description}</p>}
              </div>
              <button type="button" onClick={() => dismiss(id)} aria-label="Dismiss" className="text-muted hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
