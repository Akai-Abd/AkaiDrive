import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { File as FileIcon, FolderOpen, HardDrive, Key, LayoutDashboard, Search, Settings, Share2, Trash2 } from 'lucide-react';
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
  { label: 'Shared & Links', to: '/shared', icon: Share2 },
  { label: 'Storage Accounts', to: '/storage', icon: HardDrive },
  { label: 'Recycle Bin', to: '/recycle-bin', icon: Trash2 },
  { label: 'API Keys', to: '/api-keys', icon: Key },
  { label: 'Settings', to: '/settings', icon: Settings },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchFileResult[]>([]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      return;
    }
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      void apiRequest<{ files: SearchFileResult[] }>(
        `/api/files?q=${encodeURIComponent(q)}&pageSize=8`,
      )
        .then((res) => setResults(res.files))
        .catch(() => setResults([]));
    }, 220);
    return () => clearTimeout(timer);
  }, [query, open]);

  const filteredRoutes = QUICK_ROUTES.filter((r) =>
    r.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <Modal open={open} onClose={onClose} title="Quick Jump & Search" maxWidthClass="max-w-xl">
      <div className="space-y-4">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files across all Google Drives or jump to a page..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        {results.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-2">
              Matching Files
            </div>
            {results.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  navigate(`/files?q=${encodeURIComponent(f.name)}`);
                  onClose();
                }}
                className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2 px-3 py-2.5 rounded-xl hover:bg-indigo-500/10 text-left text-sm"
              >
                <span className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
                  <FileIcon className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span className="truncate font-medium">{f.name}</span>
                </span>
                <span className="text-xs text-slate-400 shrink-0 pl-6 sm:pl-0">
                  {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-2">
            Navigation
          </div>
          {filteredRoutes.map((r) => {
            const Icon = r.icon;
            return (
              <button
                key={r.to}
                type="button"
                onClick={() => {
                  navigate(r.to);
                  onClose();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-indigo-500/10 text-left text-sm"
              >
                <Icon className="w-4 h-4 text-cyan-500" />
                <span>{r.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
