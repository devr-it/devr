import { createContext, useContext } from 'react';

export interface ToastInput {
  title: string;
  description?: string;
  tone?: 'success' | 'danger' | 'neutral';
}

export const ToastContext = createContext<(toast: ToastInput) => void>(() => undefined);

/** toast({ title: 'Order saved' }) after a change succeeds; tone 'danger' when it fails. Needs <ToastProvider> around the app. */
export const useToast = () => useContext(ToastContext);
