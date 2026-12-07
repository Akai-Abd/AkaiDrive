import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, HardDrive, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

interface DashboardData {
  overview: {
    knownTotalBytes: number;
    knownUsedBytes: number;
    knownAvailableBytes: number;
    hasUnknownCapacityAccounts: boolean;
    connectedProvidersCount: number;
    totalProvidersCount: number;
    storedFilesCount: number;
    totalManagedBytes: number;
  };
  providers: Array<{
    id: string;
    provider: 'google_drive';
    displayName: string;
    accountEmail: string | null;
    status: string;
    isEnabled: boolean;
    isQuotaKnown: boolean;
    totalBytes: number | null;
    usedBytes: number;
    availableBytes: number | null;
    utilizationPct: number | null;
    quotaUpdatedAt: string | null;
    lastError: string | null;
  }>;
  recentFiles: Array<{
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    storageAccountName: string;
    createdAt: string;
  }>;
  recentActivities: Array<{
    id: string;
    action: string;
    status: string;
    createdAt: string;
  }>;
}

const RING_COLORS = ['#6366f1', '#06b6d4', '#10b981', '#8b5cf6', '#f59e0b'];

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewFile, setPreviewFile] = useState<DashboardData['recentFiles'][number] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { tasks, enqueueFiles } = useUploads();

  const isUploading = tasks.some(
    (t) => t.status === 'uploading' || t.status === 'preparing' || t.status === 'processing',
  );

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await apiRequest<DashboardData>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshQuota = async (id: string) => {
    setRefreshingId(id);
    try {
      await apiRequest(`/api/storage-accounts/${id}/refresh-quota`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh quota');
    } finally {
      setRefreshingId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-44 rounded-3xl glass-panel animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 rounded-2xl glass-panel animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-6 rounded-2xl glass-panel text-center space-y-3">
        <p className="text-sm text-rose-500">{error || 'Unable to load dashboard'}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const { overview } = data;
  const overallPct =
    overview.knownTotalBytes > 0
      ? Math.min(100, Math.round((overview.knownUsedBytes / overview.knownTotalBytes) * 1000) / 10)
      : 0;

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      {/* Bento Hero: Quick Dropzone + Live Capacity Summary */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files?.length) {
            enqueueFiles(e.dataTransfer.files, { onDone: () => void load() });
          }
        }}
        className={`relative rounded-3xl glass-panel p-5 sm:p-6 md:p-7 transition-all ${
          dragActive ? 'ring-2 ring-cyan-400 bg-indigo-500/5' : ''
        }`}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-7 space-y-4">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-xs font-semibold text-indigo-600 dark:text-indigo-300">
              <Sparkles className="w-3.5 h-3.5" />
              {isUploading ? 'Streaming Upload Active' : 'Intelligent Storage Mesh'}
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight">
                Unified Google Drive Workspace
              </h1>
              <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
                {overview.connectedProvidersCount} connected Drive account(s) · Drop files anywhere
                here or use Quick Upload to auto-route storage.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    enqueueFiles(e.target.files, { onDone: () => void load() });
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm shadow-indigo-500/25 transition-all"
              >
                <Upload className="w-4 h-4" />
                <span>Quick Upload</span>
              </button>
              <Link
                to="/files"
                className="text-center px-4 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.1] hover:bg-zinc-200/40 dark:hover:bg-white/[0.05] text-sm font-semibold transition-colors"
              >
                Open File Manager
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-2xl border border-zinc-200/70 dark:border-white/[0.08] bg-white/50 dark:bg-white/[0.03] p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Pool Capacity
                </div>
                <div className="text-lg font-bold tabular-nums mt-0.5">
                  {overview.knownTotalBytes > 0
                    ? `${formatBytes(overview.knownUsedBytes)} / ${formatBytes(overview.knownTotalBytes)}`
                    : 'Quota Pending'}
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 tabular-nums">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isUploading ? 'bg-cyan-400 animate-pulse' : 'bg-emerald-500'
                  }`}
                />
                {overallPct}% used
              </span>
            </div>

            <div className="h-2.5 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden flex gap-0.5">
              {overview.knownTotalBytes > 0 ? (
                data.providers.map((p, idx) => {
                  const pct = Math.max(0, (p.usedBytes / overview.knownTotalBytes) * 100);
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={p.id}
                      title={`${p.displayName}: ${formatBytes(p.usedBytes)}`}
                      className="h-full first:rounded-l-full last:rounded-r-full transition-all"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: RING_COLORS[idx % RING_COLORS.length],
                      }}
                    />
                  );
                })
              ) : (
                <div className="h-full w-0" />
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {data.providers.length === 0 ? (
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  Connect a Google Drive to start pooling space.
                </span>
              ) : (
                data.providers.slice(0, 4).map((p, idx) => (
                  <div
                    key={p.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100/80 dark:bg-white/[0.04] border border-zinc-200/70 dark:border-white/[0.06] text-[11px] max-w-full"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: RING_COLORS[idx % RING_COLORS.length] }}
                    />
                    <span className="font-medium truncate max-w-[110px]">{p.displayName}</span>
                    <span className="text-zinc-500 dark:text-zinc-400 tabular-nums shrink-0">
                      {p.utilizationPct !== null ? `${p.utilizationPct}%` : '—'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bento KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl glass-panel p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Known Capacity
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums mt-1.5 truncate">
            {overview.knownTotalBytes > 0 ? formatBytes(overview.knownTotalBytes) : 'Unknown'}
          </div>
          <div className="mt-3 h-1.5 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 rounded-full"
              style={{ width: `${overallPct}%` }}
            />
          </div>
        </div>

        <div className="rounded-2xl glass-panel p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Known Available
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums mt-1.5 text-emerald-600 dark:text-emerald-400 truncate">
            {formatBytes(overview.knownAvailableBytes)}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5 truncate tabular-nums">
            {formatBytes(overview.knownUsedBytes)} used ({overallPct}%)
          </div>
        </div>

        <div className="rounded-2xl glass-panel p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Managed Files
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums mt-1.5">
            {overview.storedFilesCount}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5 truncate tabular-nums">
            {formatBytes(overview.totalManagedBytes)} tracked
          </div>
        </div>

        <div className="rounded-2xl glass-panel p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Google Drives
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums mt-1.5">
            {overview.connectedProvidersCount} / {overview.totalProvidersCount}
          </div>
          <Link
            to="/storage"
            className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline mt-1.5 inline-block"
          >
            Manage accounts →
          </Link>
        </div>
      </div>

      {/* Storage Distribution Chart + Per-Account Quota Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 rounded-2xl glass-panel p-5 flex flex-col justify-between space-y-4">
          <div>
            <h2 className="text-base font-bold">Storage Utilization</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Combined usage across Google Drive accounts
            </p>
          </div>
          <div className="relative mx-auto w-40 h-40 flex items-center justify-center">
            <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90 drop-shadow-md">
              <circle
                cx="60"
                cy="60"
                r="48"
                fill="none"
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeWidth="12"
              />
              <circle
                cx="60"
                cy="60"
                r="48"
                fill="none"
                stroke="url(#akaiRingGrad)"
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={`${(overallPct / 100) * 301.6} 301.6`}
              />
              <defs>
                <linearGradient id="akaiRingGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="100%" stopColor="#06b6d4" />
                </linearGradient>
              </defs>
            </svg>
            <div className="absolute text-center">
              <div className="text-xl font-extrabold">{overallPct}%</div>
              <div className="text-[11px] text-slate-500">Used</div>
            </div>
          </div>
          <div className="space-y-1.5 text-xs">
            {data.providers.slice(0, 4).map((p, idx) => (
              <div key={p.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 truncate">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: RING_COLORS[idx % RING_COLORS.length] }}
                  />
                  <span className="truncate">{p.displayName}</span>
                </span>
                <span className="text-slate-500 shrink-0">{formatBytes(p.usedBytes)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-3">
          <h2 className="text-base font-bold">Connected Google Drive Accounts</h2>
          {data.providers.length === 0 ? (
            <div className="p-8 rounded-2xl glass-panel border-dashed text-center text-sm text-slate-500">
              No Google Drive accounts connected yet.{' '}
              <Link to="/storage" className="text-indigo-600 dark:text-cyan-400 font-semibold underline">
                Connect Google Drive
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.providers.map((p) => (
                <div
                  key={p.id}
                  className="rounded-2xl glass-panel p-4 space-y-3 hover:border-indigo-400/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-500 dark:text-cyan-400 shrink-0">
                        <HardDrive className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-sm truncate">{p.displayName}</div>
                        <div className="text-xs text-slate-500 truncate">
                          {p.accountEmail || 'Google Drive'}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                        p.status === 'connected'
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                          : p.status === 'disabled'
                            ? 'bg-slate-500/15 text-slate-500'
                            : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                      }`}
                    >
                      {p.status.replace('_', ' ')}
                    </span>
                  </div>

                  {p.isQuotaKnown && p.totalBytes ? (
                    <div>
                      <div className="flex justify-between text-xs text-slate-500 mb-1">
                        <span>
                          {formatBytes(p.usedBytes)} / {formatBytes(p.totalBytes)}
                        </span>
                        <span>{p.utilizationPct ?? 0}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200/70 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 rounded-full"
                          style={{ width: `${p.utilizationPct ?? 0}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      Quota unavailable ({formatBytes(p.usedBytes)} used in AkaiDrive)
                    </div>
                  )}

                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Updated {formatRelativeTime(p.quotaUpdatedAt)}</span>
                    <button
                      type="button"
                      onClick={() => void refreshQuota(p.id)}
                      disabled={refreshingId === p.id}
                      className="inline-flex items-center gap-1 text-indigo-600 dark:text-cyan-400 font-semibold hover:underline"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingId === p.id ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Files & Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-4 sm:p-5 rounded-2xl glass-panel min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold">Recent Files</h2>
            <Link to="/files" className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline">
              Open File Manager
            </Link>
          </div>
          {data.recentFiles.length === 0 ? (
            <p className="text-sm text-slate-500">No files uploaded yet.</p>
          ) : (
            <ul className="divide-y divide-slate-200/50 dark:divide-slate-800/70 text-sm">
              {data.recentFiles.map((f) => (
                <li key={f.id} className="py-2.5 flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => setPreviewFile(f)}
                    className="min-w-0 flex-1 text-left hover:text-indigo-500 transition-colors"
                  >
                    <div className="truncate font-medium">{f.name}</div>
                    <div className="sm:hidden text-xs text-slate-500 truncate mt-0.5">
                      {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                    </div>
                  </button>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="hidden sm:inline text-xs text-slate-500">
                      {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewFile(f)}
                      className="p-1.5 text-slate-400 hover:text-indigo-500"
                      title="View"
                      aria-label={`View ${f.name}`}
                    >
                      <Eye className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="p-4 sm:p-5 rounded-2xl glass-panel min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold">Recent Activity</h2>
            <Link to="/activity" className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline">
              View all
            </Link>
          </div>
          {data.recentActivities.length === 0 ? (
            <p className="text-sm text-slate-500">No activity recorded yet.</p>
          ) : (
            <ul className="divide-y divide-slate-200/50 dark:divide-slate-800/70 text-sm">
              {data.recentActivities.map((a) => (
                <li key={a.id} className="py-2.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-xs truncate">{a.action}</span>
                  <span className="text-xs text-slate-500 shrink-0">{formatRelativeTime(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <FilePreviewModal
        file={previewFile}
        contentUrl={previewFile ? `/api/files/${previewFile.id}/content` : ''}
        downloadUrl={previewFile ? `/api/files/${previewFile.id}/content?download=1` : undefined}
        onClose={() => setPreviewFile(null)}
      />
    </div>
  );
}
