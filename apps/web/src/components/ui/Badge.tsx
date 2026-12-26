import React from 'react';

export type BadgeTone = 'neutral' | 'indigo' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    'border-zinc-200/80 bg-zinc-100 text-zinc-700 dark:border-white/10 dark:bg-zinc-800/80 dark:text-zinc-300',
  indigo:
    'border-indigo-200/80 bg-indigo-50 text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-300',
  success:
    'border-emerald-200/80 bg-emerald-50 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-500/15 dark:text-emerald-300',
  warning:
    'border-amber-200/80 bg-amber-50 text-amber-800 dark:border-amber-400/25 dark:bg-amber-500/15 dark:text-amber-300',
  danger:
    'border-rose-200/80 bg-rose-50 text-rose-700 dark:border-rose-400/25 dark:bg-rose-500/15 dark:text-rose-300',
};

const DOT_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-zinc-400 dark:bg-zinc-500',
  indigo: 'bg-indigo-500 dark:bg-indigo-400',
  success: 'bg-emerald-500 dark:bg-emerald-400',
  warning: 'bg-amber-500 dark:bg-amber-400',
  danger: 'bg-rose-500 dark:bg-rose-400',
};

export function Badge({ tone = 'neutral', dot = false, children, className = '' }: BadgeProps) {
  const classes = [
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
    TONE_CLASSES[tone],
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes}>
      {dot && (
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_CLASSES[tone]}`}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
