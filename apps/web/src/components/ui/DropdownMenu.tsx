import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface DropdownMenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
}

export interface DropdownMenuProps {
  triggerLabel: string;
  trigger?: React.ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
}

export function DropdownMenu({
  triggerLabel,
  trigger,
  items,
  align = 'right',
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const pendingFocusRef = useRef<'first' | 'last'>('first');
  const closeTimerRef = useRef<number | null>(null);

  const getEnabledIndices = useCallback(
    () =>
      items.reduce<number[]>((acc, item, index) => {
        if (!item.disabled) acc.push(index);
        return acc;
      }, []),
    [items],
  );

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const frame = window.requestAnimationFrame(() => {
      const enabled = getEnabledIndices();
      if (enabled.length === 0) return;
      const targetIndex =
        pendingFocusRef.current === 'last' ? enabled[enabled.length - 1] : enabled[0];
      itemRefs.current[targetIndex]?.focus();
    });

    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        closeMenu(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open, closeMenu, getEnabledIndices]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      pendingFocusRef.current = 'first';
      setOpen(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      pendingFocusRef.current = 'last';
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }

    if (event.key === 'Tab') {
      closeMenu(false);
      return;
    }

    const enabled = getEnabledIndices();
    if (enabled.length === 0) return;

    const currentItemIndex = itemRefs.current.findIndex(
      (el) => el === document.activeElement,
    );
    const currentPos = enabled.indexOf(currentItemIndex);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      const nextPos = currentPos === -1 ? 0 : (currentPos + 1) % enabled.length;
      itemRefs.current[enabled[nextPos]]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const prevPos =
        currentPos === -1 ? enabled.length - 1 : (currentPos - 1 + enabled.length) % enabled.length;
      itemRefs.current[enabled[prevPos]]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      itemRefs.current[enabled[0]]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      itemRefs.current[enabled[enabled.length - 1]]?.focus();
    }
  };

  const triggerClasses = trigger
    ? 'inline-flex items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 cursor-pointer'
    : 'inline-flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 cursor-pointer';

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          pendingFocusRef.current = 'first';
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
        className={triggerClasses}
      >
        {trigger ?? <MoreHorizontal className="w-4 h-4" aria-hidden="true" />}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={triggerLabel}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={handleMenuKeyDown}
          className={[
            'absolute top-full z-30 mt-1.5 min-w-[180px] max-w-[calc(100vw-2rem)] rounded-xl border border-zinc-200/90 bg-white/95 p-1 shadow-xl shadow-zinc-950/10 backdrop-blur-md dark:border-white/10 dark:bg-zinc-900/95 dark:shadow-black/50',
            align === 'left' ? 'left-0' : 'right-0',
          ].join(' ')}
        >
          {items.map((item, index) => {
            const Icon = item.icon;
            const itemClasses = [
              'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors focus:outline-none',
              item.danger
                ? 'text-rose-600 hover:bg-rose-50 focus:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15 dark:focus:bg-rose-500/15'
                : 'text-zinc-700 hover:bg-zinc-100 focus:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/10 dark:focus:bg-white/10',
              item.disabled ? 'opacity-45 cursor-not-allowed pointer-events-none' : 'cursor-pointer',
            ].join(' ');

            return (
              <React.Fragment key={`${item.label}-${index}`}>
                {item.separator && (
                  <div
                    role="separator"
                    className="my-1 h-px bg-zinc-200/80 dark:bg-white/10"
                  />
                )}
                {item.href && !item.disabled ? (
                  <a
                    ref={(el) => {
                      itemRefs.current[index] = el;
                    }}
                    role="menuitem"
                    href={item.href}
                    tabIndex={-1}
                    onClick={() => {
                      item.onSelect();
                      if (closeTimerRef.current !== null) {
                        window.clearTimeout(closeTimerRef.current);
                      }
                      // Defer unmount so the browser completes native link navigation.
                      closeTimerRef.current = window.setTimeout(() => {
                        closeTimerRef.current = null;
                        closeMenu(true);
                      }, 0);
                    }}
                    className={itemClasses}
                  >
                    {Icon && <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />}
                    <span className="truncate">{item.label}</span>
                  </a>
                ) : (
                  <button
                    ref={(el) => {
                      itemRefs.current[index] = el;
                    }}
                    role="menuitem"
                    type="button"
                    tabIndex={-1}
                    disabled={item.disabled}
                    aria-disabled={item.disabled || undefined}
                    onClick={() => {
                      if (item.disabled) return;
                      item.onSelect();
                      closeMenu(true);
                    }}
                    className={itemClasses}
                  >
                    {Icon && <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />}
                    <span className="truncate">{item.label}</span>
                  </button>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
