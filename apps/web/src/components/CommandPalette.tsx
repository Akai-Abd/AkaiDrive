import React, { useEffect, useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  File as FileIcon,
  FolderOpen,
  HardDrive,
  Key,
  LayoutDashboard,
  Loader2,
  Search,
  Settings,
  Share2,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatBytes } from '../lib/format';
import { Modal } from './Modal';

interface SearchFileResult {
  id: string;
  name: string;
  sizeBytes: number;
  storageAccountName: string;
}

const QUICK_ROUTES = [
  { label: 'Dashboard', to: '/', icon: LayoutDashboard },
  { label: 'My Files', to: '/files', icon: FolderOpen },
  { label: 'Shared', to: '/shared', icon: Share2 },
  { label: 'Recycle Bin', to: '/recycle-bin', icon: Trash2 },
  { label: 'Google Drives', to: '/storage', icon: HardDrive },
  { label: 'Activity', to: '/activity', icon: Activity },
  { label: 'API Keys', to: '/api-keys', icon: Key },
  { label: 'Settings', to: '/settings', icon: Settings },
];

type CommandItem =
  | { kind: 'file'; file: SearchFileResult }
  | { kind: 'route'; route: (typeof QUICK_ROUTES)[number] };

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const listboxId = useId();
  const filesGroupLabelId = useId();
  const routesGroupLabelId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchFileResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmedQuery = query.trim();

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setSearching(false);
      setActiveIndex(0);
      return;
    }

    if (!trimmedQuery) {
      setResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setResults([]);
    setSearching(true);
    const timer = window.setTimeout(() => {
      void apiRequest<{ files: SearchFileResult[] }>(
        `/api/files?q=${encodeURIComponent(trimmedQuery)}&pageSize=8`,
      )
        .then((res) => {
          if (!cancelled) setResults(res.files);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedQuery, open]);

  const filteredRoutes = useMemo(
    () =>
      QUICK_ROUTES.filter((r) =>
        r.label.toLowerCase().includes(trimmedQuery.toLowerCase()),
      ),
    [trimmedQuery],
  );

  const items = useMemo<CommandItem[]>(
    () => [
      ...results.map((file): CommandItem => ({ kind: 'file', file })),
      ...filteredRoutes.map((route): CommandItem => ({ kind: 'route', route })),
    ],
    [results, filteredRoutes],
  );

  const clampedActiveIndex =
    items.length > 0 ? Math.min(Math.max(activeIndex, 0), items.length - 1) : -1;
  const activeOptionId =
    clampedActiveIndex >= 0 ? `${listboxId}-opt-${clampedActiveIndex}` : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeOptionId]);

  const selectItem = (item: CommandItem) => {
    if (item.kind === 'file') {
      navigate(`/files?q=${encodeURIComponent(item.file.name)}`);
    } else {
      navigate(item.route.to);
    }
    onClose();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (items.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      if (items.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && clampedActiveIndex >= 0) {
      e.preventDefault();
      selectItem(items[clampedActiveIndex]);
    }
  };

  const showEmptyState = !searching && items.length === 0;

  return (
    <Modal open={open} onClose={onClose} title="Quick Jump & Search" maxWidthClass="max-w-xl">
      <div className="space-y-4">
        <div className="relative">
          <Search
            className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            autoFocus
            role="combobox"
            aria-label="Search files or pages"
            aria-expanded={true}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Search files across all Google Drives or jump to a page..."
            className="input-field pl-10 pr-10 py-2.5"
          />
          {searching && (
            <>
              <Loader2
                className="w-4 h-4 text-indigo-500 animate-spin absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <span role="status" className="sr-only">
                Searching files...
              </span>
            </>
          )}
        </div>

        <div id={listboxId} role="listbox" aria-label="Search results" className="space-y-4">
          {results.length > 0 && (
            <div role="group" aria-labelledby={filesGroupLabelId} className="space-y-1">
              <div
                id={filesGroupLabelId}
                role="presentation"
                className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 px-2"
              >
                Matching Files
              </div>
              {results.map((f, idx) => {
                const isActive = idx === clampedActiveIndex;
                return (
                  <button
                    key={f.id}
                    id={`${listboxId}-opt-${idx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectItem({ kind: 'file', file: f })}
                    className={`w-full flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2 px-3 py-2.5 rounded-xl text-left text-sm transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-indigo-500/12 text-indigo-950 ring-1 ring-inset ring-indigo-500/30 dark:bg-indigo-500/20 dark:text-white'
                        : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
                      <FileIcon className="w-4 h-4 text-indigo-500 dark:text-indigo-400 shrink-0" aria-hidden="true" />
                      <span className="truncate font-medium">{f.name}</span>
                    </span>
                    <span className="text-xs text-zinc-500 dark:text-zinc-400 shrink-0 pl-6 sm:pl-0">
                      {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredRoutes.length > 0 && (
            <div role="group" aria-labelledby={routesGroupLabelId} className="space-y-1">
              <div
                id={routesGroupLabelId}
                role="presentation"
                className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 px-2"
              >
                Navigation
              </div>
              {filteredRoutes.map((r, routeIdx) => {
                const itemIdx = results.length + routeIdx;
                const isActive = itemIdx === clampedActiveIndex;
                const Icon = r.icon;
                return (
                  <button
                    key={r.to}
                    id={`${listboxId}-opt-${itemIdx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(itemIdx)}
                    onClick={() => selectItem({ kind: 'route', route: r })}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-sm transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-indigo-500/12 text-indigo-950 ring-1 ring-inset ring-indigo-500/30 dark:bg-indigo-500/20 dark:text-white'
                        : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5'
                    }`}
                  >
                    <Icon className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" aria-hidden="true" />
                    <span>{r.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {searching && items.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-zinc-500 dark:text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-500" aria-hidden="true" />
              <span>Searching files...</span>
            </div>
          )}

          {showEmptyState && (
            <div className="py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
              No matching files or pages
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
