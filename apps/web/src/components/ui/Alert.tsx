import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type AlertTone = 'error' | 'success' | 'warning' | 'info';

export interface AlertProps {
  tone: AlertTone;
  children: React.ReactNode;
  action?: React.ReactNode;
  onDismiss?: () => void;
}

const ALERT_STYLES: Record<AlertTone, { container: string; iconClass: string; Icon: LucideIcon }> = {
  error: {
    container: 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200',
    iconClass: 'text-rose-600 dark:text-rose-400',
    Icon: AlertCircle,
  },
  success: {
    container: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    Icon: CheckCircle2,
  },
  warning: {
    container: 'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200',
    iconClass: 'text-amber-600 dark:text-amber-400',
    Icon: AlertTriangle,
  },
  info: {
    container: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-900 dark:text-indigo-200',
    iconClass: 'text-indigo-600 dark:text-indigo-400',
    Icon: Info,
  },
};

export function Alert({ tone, children, action, onDismiss }: AlertProps) {
  const { container, iconClass, Icon } = ALERT_STYLES[tone];
  const role = tone === 'error' || tone === 'warning' ? 'alert' : 'status';

  return (
    <div
      role={role}
      className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-sm ${container}`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div>{children}</div>
        {action && <div className="mt-2">{action}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss alert"
          className="shrink-0 rounded-lg p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 cursor-pointer"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
