import React from 'react';

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={['animate-pulse rounded-lg bg-zinc-200/80 dark:bg-zinc-800/80', className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

export function TableSkeleton({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  const rowCount = Math.max(1, rows);
  const colCount = Math.max(1, cols);

  return (
    <div
      role="status"
      aria-label="Loading table data"
      className="surface-card overflow-hidden rounded-2xl"
    >
      <span className="sr-only">Loading...</span>
      <div className="table-head flex items-center gap-4 px-4 py-3">
        {Array.from({ length: colCount }).map((_, colIdx) => (
          <SkeletonBlock
            key={colIdx}
            className={`h-3 ${colIdx === 0 ? 'w-32 flex-1 max-w-[200px]' : 'w-20'}`}
          />
        ))}
      </div>
      <div className="divide-y divide-zinc-200/70 dark:divide-white/5">
        {Array.from({ length: rowCount }).map((_, rowIdx) => (
          <div key={rowIdx} className="flex items-center gap-4 px-4 py-3.5">
            {Array.from({ length: colCount }).map((_, colIdx) => (
              <SkeletonBlock
                key={colIdx}
                className={`h-4 ${colIdx === 0 ? 'flex-1 max-w-[240px]' : 'w-20 shrink-0'}`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardGridSkeleton({ count = 6 }: { count?: number }) {
  const itemCount = Math.max(1, count);

  return (
    <div
      role="status"
      aria-label="Loading items"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    >
      <span className="sr-only">Loading...</span>
      {Array.from({ length: itemCount }).map((_, idx) => (
        <div key={idx} className="surface-card space-y-3 rounded-2xl p-4">
          <div className="flex items-center justify-between gap-3">
            <SkeletonBlock className="h-10 w-10 rounded-xl" />
            <SkeletonBlock className="h-6 w-6 rounded-lg" />
          </div>
          <SkeletonBlock className="h-4 w-3/4" />
          <div className="flex items-center justify-between gap-2 pt-1">
            <SkeletonBlock className="h-3 w-16" />
            <SkeletonBlock className="h-3 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}
