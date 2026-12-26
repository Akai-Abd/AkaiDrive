import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  variant: ToastVariant;
  message: string;
}

export interface ToastApi {
  success: (msg: string) => void;
  error: (msg: string) => void;
  info: (msg: string) => void;
}

interface ToastContextValue {
  toast: ToastApi;
}

const MAX_TOASTS = 4;
const TOAST_DURATION_MS: Record<ToastVariant, number> = {
  success: 4000,
  info: 4000,
  error: 6000,
};

const TOAST_META: Record<ToastVariant, { borderClass: string; iconClass: string; Icon: LucideIcon }> = {
  success: {
    borderClass: 'border-emerald-500/30',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    Icon: CheckCircle2,
  },
  error: {
    borderClass: 'border-rose-500/35',
    iconClass: 'text-rose-600 dark:text-rose-400',
    Icon: AlertCircle,
  },
  info: {
    borderClass: 'border-indigo-500/30',
    iconClass: 'text-indigo-600 dark:text-indigo-400',
    Icon: Info,
  },
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const clearTimer = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearTimer],
  );

  const enqueue = useCallback((variant: ToastVariant, message: string) => {
    const id = nextIdRef.current++;

    setToasts((prev) => {
      const next = [...prev, { id, variant, message }];
      return next.length > MAX_TOASTS ? next.slice(next.length - MAX_TOASTS) : next;
    });
  }, []);

  useEffect(() => {
    const activeIds = new Set(toasts.map((item) => item.id));
    timersRef.current.forEach((timer, id) => {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer);
        timersRef.current.delete(id);
      }
    });

    for (const item of toasts) {
      if (!timersRef.current.has(item.id)) {
        const timer = window.setTimeout(() => {
          timersRef.current.delete(item.id);
          setToasts((prev) => prev.filter((existing) => existing.id !== item.id));
        }, TOAST_DURATION_MS[item.variant]);
        timersRef.current.set(item.id, timer);
      }
    }
  }, [toasts]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const toast = useMemo<ToastApi>(
    () => ({
      success: (msg: string) => enqueue('success', msg),
      error: (msg: string) => enqueue('error', msg),
      info: (msg: string) => enqueue('info', msg),
    }),
    [enqueue],
  );

  const contextValue = useMemo<ToastContextValue>(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <div
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        aria-relevant="additions text"
        aria-atomic="false"
        className="pointer-events-none fixed top-[max(4.75rem,calc(env(safe-area-inset-top)+4rem))] left-3 right-3 z-[60] flex flex-col items-end gap-2 sm:left-auto sm:right-4"
      >
        <AnimatePresence initial={false}>
          {toasts.map((item) => {
            const { borderClass, iconClass, Icon } = TOAST_META[item.variant];
            return (
              <motion.div
                key={item.id}
                layout
                role={item.variant === 'error' ? 'alert' : 'status'}
                aria-live={item.variant === 'error' ? 'assertive' : 'polite'}
                initial={{ opacity: 0, y: -12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.96 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className={`pointer-events-auto flex w-full items-start gap-2.5 rounded-xl border bg-white/95 px-3.5 py-3 text-sm text-zinc-900 shadow-lg shadow-zinc-950/10 backdrop-blur-md dark:bg-zinc-900/95 dark:text-zinc-100 dark:shadow-black/50 sm:w-auto sm:min-w-[280px] sm:max-w-sm ${borderClass}`}
              >
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} aria-hidden="true" />
                <p className="min-w-0 flex-1 break-words leading-snug">{item.message}</p>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  aria-label="Dismiss notification"
                  className="-mr-1.5 -my-1.5 flex h-8 w-8 min-h-[32px] min-w-[32px] shrink-0 items-center justify-center rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100 cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
