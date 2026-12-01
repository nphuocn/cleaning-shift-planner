/**
 * Minimal toast system.
 *
 * Every API failure the user triggers surfaces here, with the server's
 * machine-readable code turned into a human title - so an exception is never
 * swallowed silently, which is half the point of the demo.
 */

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from '../api';
import { errorTitle } from './format';

export type ToastTone = 'info' | 'ok' | 'warn' | 'danger';

export interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  body?: string;
}

interface ToastApi {
  push: (toast: Omit<Toast, 'id'>) => void;
  success: (title: string, body?: string) => void;
  info: (title: string, body?: string) => void;
  warn: (title: string, body?: string) => void;
  /** Turns any thrown value into a toast and returns the ApiError if it was one. */
  error: (error: unknown, fallbackTitle?: string) => ApiError | null;
  dismiss: (id: number) => void;
  toasts: Toast[];
}

const ToastContext = createContext<ToastApi | null>(null);

let nextToastId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<Toast, 'id'>) => {
      const id = nextToastId++;
      setToasts((current) => [...current.slice(-4), { ...toast, id }]);
      // Errors stay longer: they usually carry something to read.
      const ttl = toast.tone === 'danger' ? 9000 : 5000;
      window.setTimeout(() => dismiss(id), ttl);
    },
    [dismiss],
  );

  const value = useMemo<ToastApi>(
    () => ({
      toasts,
      push,
      dismiss,
      success: (title, body) => push({ tone: 'ok', title, ...(body ? { body } : {}) }),
      info: (title, body) => push({ tone: 'info', title, ...(body ? { body } : {}) }),
      warn: (title, body) => push({ tone: 'warn', title, ...(body ? { body } : {}) }),
      error: (error, fallbackTitle) => {
        if (error instanceof ApiError) {
          push({ tone: 'danger', title: errorTitle(error.code), body: error.message });
          return error;
        }
        push({
          tone: 'danger',
          title: fallbackTitle ?? 'Something went wrong',
          body: error instanceof Error ? error.message : String(error),
        });
        return null;
      },
    }),
    [toasts, push, dismiss],
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (context === null) {
    throw new Error('useToast must be used inside a ToastProvider');
  }
  return context;
}

export function ToastViewport() {
  const { toasts, dismiss } = useToast();
  if (toasts.length === 0) return null;

  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.tone}`} role={toast.tone === 'danger' ? 'alert' : 'status'}>
          <div>
            <strong>{toast.title}</strong>
            {toast.body !== undefined && <p>{toast.body}</p>}
          </div>
          <button type="button" className="subtle tiny" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
