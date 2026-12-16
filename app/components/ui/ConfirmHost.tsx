import { useEffect, useState } from 'react';
import { ConfirmationDialog } from './Dialog';

/*
 * Promise-based confirmation in Devr's own dialog, instead of the browser's
 * confirm() box: `if (await confirmAction({ ... })) { ... }`. <ConfirmHost/> is
 * mounted once in root.tsx.
 */

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;

  /** The confirm button stays off until this exact text is typed (for actions that can't be undone). */
  typeToConfirm?: string;
}

type Pending = ConfirmOptions & { resolve: (value: boolean) => void };

let show: ((request: Pending) => void) | null = null;

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (!show) {
    // Nothing mounted (tests, server render): never perform the action silently.
    return Promise.resolve(false);
  }

  return new Promise((resolve) => show?.({ ...options, resolve }));
}

export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    show = (request) =>
      setPending((current) => {
        current?.resolve(false);
        return request;
      });

    return () => {
      show = null;
    };
  }, []);

  const finish = (value: boolean) => {
    pending?.resolve(value);
    setPending(null);
  };

  if (!pending) {
    return null;
  }

  return (
    <ConfirmationDialog
      isOpen
      title={pending.title}
      description={pending.description}
      confirmLabel={pending.confirmLabel ?? (pending.destructive ? 'Delete' : 'Continue')}
      variant={pending.destructive ? 'destructive' : 'default'}
      typeToConfirm={pending.typeToConfirm}
      onClose={() => finish(false)}
      onConfirm={() => finish(true)}
    />
  );
}
