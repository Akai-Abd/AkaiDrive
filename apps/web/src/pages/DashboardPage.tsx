import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Eye, FileText, HardDrive, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { Alert, Badge, Button, EmptyState, SkeletonBlock } from '../components/ui';
import type { BadgeTone } from '../components/ui';
import { useToast } from '../context/ToastContext';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import { formatActivityAction } from '../lib/ui-helpers';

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

const POOL_COLORS = ['#6366f1', '#06b6d4', '#10b981', '#8b5cf6', '#f59e0b'];

function getProviderStatusTone(status: string): BadgeTone {
  if (status === 'connected') return 'success';
  if (status === 'disabled' || status === 'disconnected') return 'neutral';
  if (status === 'error') return 'danger';
  return 'warning';
}

function getActivityStatusBadge(status: string): { tone: BadgeTone; label: string } {
  if (status === 'success') return { tone: 'success', label: 'Success' };
  if (status === 'failure') return { tone: 'danger', label: 'Failure' };
  return { tone: 'neutral', label: status };
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewFile, setPreviewFile] = useState<DashboardData['recentFiles'][number] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const navigate = useNavigate();
  const { toast } = useToast();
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

  const refreshQuota = async (drive: DashboardData['providers'][number]) => {
    setRefreshingId(drive.id);
    try {
      await apiRequest(`/api/storage-accounts/${drive.id}/refresh-quota`, { method: 'POST' });
      await load();
      toast.success(`Refreshed quota for ${drive.displayName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to refresh quota');
    } finally {
      setRefreshingId(null);
    }
  };

  if (loading) {
    return (
      <div role="status" aria-label="Loading dashboard" className="space-y-6">
        <span className="sr-only">Loading dashboard...</span>
        <div className="rounded-3xl glass-panel p-6 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-7 space-y-4">
            <SkeletonBlock className="h-6 w-44 rounded-full" />
            <SkeletonBlock className="h-8 w-3/4" />
            <SkeletonBlock className="h-4 w-2/3" />
            <div className="flex gap-2.5 pt-1">
              <SkeletonBlock className="h-10 w-36 rounded-xl" />
              <SkeletonBlock className="h-10 w-40 rounded-xl" />
            </div>
          </div>
          <div className="lg:col-span-5 surface-muted rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <SkeletonBlock className="h-6 w-36" />
              <SkeletonBlock className="h-6 w-20 rounded-full" />
            </div>
            <SkeletonBlock className="h-2.5 w-full rounded-full" />
            <div className="flex gap-2">
              <SkeletonBlock className="h-6 w-24 rounded-lg" />
              <SkeletonBlock className="h-6 w-24 rounded-lg" />
            </div>
          </div>
        </div>
        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="surface-card rounded-2xl p-4 sm:p-5 space-y-3">
              <SkeletonBlock className="h-3 w-24" />
              <SkeletonBlock className="h-7 w-28" />
              <SkeletonBlock className="h-3 w-32" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="surface-card rounded-2xl p-4 space-y-3">
              <SkeletonBlock className="h-10 w-full" />
              <SkeletonBlock className="h-2 w-full rounded-full" />
              <SkeletonBlock className="h-4 w-1/2" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="surface-card rounded-2xl p-6 space-y-4 max-w-lg mx-auto mt-6">
        <Alert tone="error">{error || 'Unable to load dashboard'}</Alert>
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const { overview } = data;
  const overallPct =
    overview.knownTotalBytes > 0
      ? Math.min(100, Math.round((overview.knownUsedBytes / overview.knownTotalBytes) * 1000) / 10)
      : 0;
  const visibleLegendProviders = data.providers.slice(0, 4);
  const extraLegendCount = Math.max(0, data.providers.length - visibleLegendProviders.length);

  return (
    <div className="space-y-6">
      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      {/* Bento Hero: Quick Dropzone + Unified Pool Capacity */}
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragCounterRef.current += 1;
          setDragActive(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          dragCounterRef.current -= 1;
          if (dragCounterRef.current <= 0) {
            dragCounterRef.current = 0;
            setDragActive(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragCounterRef.current = 0;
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
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              {isUploading ? 'Streaming Upload Active' : 'Intelligent Storage Mesh'}
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
                Unified Google Drive Workspace
              </h1>
              <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
                {overview.connectedProvidersCount} connected Drive account
                {overview.connectedProvidersCount === 1 ? '' : 's'} · Drop files anywhere here or
                use Quick Upload to auto-route storage.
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
              <Button variant="primary" onClick={() => fileInputRef.current?.click()}>
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>Quick Upload</span>
              </Button>
              <Link
                to="/files"
                className="inline-flex items-center justify-center min-h-[40px] px-4 rounded-xl border border-zinc-200 bg-white/90 text-zinc-800 shadow-sm hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/80 dark:text-zinc-100 dark:hover:bg-zinc-800 text-sm font-semibold transition-colors"
              >
                Open File Manager
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-2xl surface-muted p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Pool Capacity
                </div>
                <div className="text-lg font-bold tabular-nums text-zinc-900 dark:text-zinc-50 mt-0.5">
                  {overview.knownTotalBytes > 0
                    ? `${formatBytes(overview.knownUsedBytes)} / ${formatBytes(overview.knownTotalBytes)}`
                    : 'Quota Pending'}
                </div>
              </div>
              <Badge tone={isUploading ? 'indigo' : 'success'} dot className="tabular-nums">
                {overallPct}% used
              </Badge>
            </div>

            <div
              className="h-2.5 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden flex gap-0.5"
              role="img"
              aria-label={`Pool capacity ${overallPct}% used`}
            >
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
                        backgroundColor: POOL_COLORS[idx % POOL_COLORS.length],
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
                <>
                  {visibleLegendProviders.map((p, idx) => (
                    <div
                      key={p.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/70 dark:bg-white/[0.04] border border-zinc-200/70 dark:border-white/[0.06] text-[11px] max-w-full"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: POOL_COLORS[idx % POOL_COLORS.length] }}
                        aria-hidden="true"
                      />
                      <span className="font-medium text-zinc-800 dark:text-zinc-200 truncate max-w-[110px]">
                        {p.displayName}
                      </span>
                      <span className="text-zinc-500 dark:text-zinc-400 tabular-nums shrink-0">
                        {p.utilizationPct !== null ? `${p.utilizationPct}%` : '—'}
                      </span>
                    </div>
                  ))}
                  {extraLegendCount > 0 && (
                    <span className="inline-flex items-center px-2 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      +{extraLegendCount} more
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl surface-card p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Known Capacity
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-50 mt-1.5 truncate">
            {overview.knownTotalBytes > 0 ? formatBytes(overview.knownTotalBytes) : 'Unknown'}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5 truncate">
            {overview.hasUnknownCapacityAccounts
              ? 'Partial quota reported'
              : 'Pooled quota total'}
          </div>
        </div>

        <div className="rounded-2xl surface-card p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Available Space
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums mt-1.5 text-emerald-600 dark:text-emerald-400 truncate">
            {formatBytes(overview.knownAvailableBytes)}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5 truncate">
            {overview.hasUnknownCapacityAccounts
              ? 'Across known quotas'
              : 'Ready for new uploads'}
          </div>
        </div>

        <div className="rounded-2xl surface-card p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Managed Files
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-50 mt-1.5">
            {overview.storedFilesCount.toLocaleString()}
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5 truncate tabular-nums">
            {formatBytes(overview.totalManagedBytes)} tracked
          </div>
        </div>

        <div className="rounded-2xl surface-card p-4 sm:p-5 min-w-0 hover:border-indigo-400/40 transition-colors">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            Google Drives
          </div>
          <div className="text-lg sm:text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-50 mt-1.5">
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

      {/* Connected Google Drives */}
      <section className="space-y-3" aria-labelledby="connected-drives-heading">
        <div className="flex items-center justify-between gap-2">
          <h2 id="connected-drives-heading" className="text-base font-bold text-zinc-900 dark:text-zinc-50">
            Connected Google Drives
          </h2>
          {data.providers.length > 0 && (
            <Link
              to="/storage"
              className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline"
            >
              Manage drives
            </Link>
          )}
        </div>

        {data.providers.length === 0 ? (
          <EmptyState
            icon={HardDrive}
            title="No Google Drives connected"
            description="Connect a Google Drive account to pool storage capacity and start uploading files."
            action={
              <Button variant="primary" size="sm" onClick={() => navigate('/storage')}>
                Connect Google Drive
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.providers.map((p) => (
              <div
                key={p.id}
                className="rounded-2xl surface-card p-4 space-y-3 hover:border-indigo-400/40 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-cyan-400 shrink-0">
                      <HardDrive className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate">
                        {p.displayName}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                        {p.accountEmail || 'Google Drive'}
                      </div>
                    </div>
                  </div>
                  <Badge
                    tone={getProviderStatusTone(p.status)}
                    dot={p.status === 'connected'}
                    className="capitalize shrink-0"
                  >
                    {p.status.replace(/_/g, ' ')}
                  </Badge>
                </div>

                {p.isQuotaKnown && p.totalBytes ? (
                  <div>
                    <div className="flex justify-between text-xs text-zinc-500 dark:text-zinc-400 mb-1 tabular-nums">
                      <span>
                        {formatBytes(p.usedBytes)} / {formatBytes(p.totalBytes)}
                      </span>
                      <span>{p.utilizationPct ?? 0}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 rounded-full"
                        style={{ width: `${p.utilizationPct ?? 0}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    Quota unavailable ({formatBytes(p.usedBytes)} used in AkaiDrive)
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400 pt-0.5">
                  <span className="truncate">Updated {formatRelativeTime(p.quotaUpdatedAt)}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={refreshingId === p.id}
                    onClick={() => void refreshQuota(p)}
                    className="text-indigo-600 dark:text-cyan-400 px-2"
                  >
                    {refreshingId !== p.id && (
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Refresh</span>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Recent Files & Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-4 sm:p-5 rounded-2xl surface-card min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-50">Recent Files</h2>
            <Link
              to="/files"
              className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline"
            >
              Open File Manager
            </Link>
          </div>
          {data.recentFiles.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No files uploaded yet"
              description="Upload your first file to see recent uploads here."
              action={
                <Button variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Quick Upload</span>
                </Button>
              }
              className="border-0 bg-transparent dark:bg-transparent shadow-none py-8"
            />
          ) : (
            <ul className="divide-y divide-zinc-200/70 dark:divide-white/[0.06] text-sm">
              {data.recentFiles.map((f) => (
                <li key={f.id} className="py-2 flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => setPreviewFile(f)}
                    className="min-w-0 flex-1 text-left text-zinc-900 dark:text-zinc-100 hover:text-indigo-600 dark:hover:text-cyan-400 transition-colors cursor-pointer py-1"
                  >
                    <div className="truncate font-medium">{f.name}</div>
                    <div className="sm:hidden text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                      {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                    </div>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="hidden sm:inline text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                      {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setPreviewFile(f)}
                      title="Preview file"
                      aria-label={`View ${f.name}`}
                    >
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="p-4 sm:p-5 rounded-2xl surface-card min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-50">Recent Activity</h2>
            <Link
              to="/activity"
              className="text-xs font-semibold text-indigo-600 dark:text-cyan-400 hover:underline"
            >
              View all
            </Link>
          </div>
          {data.recentActivities.length === 0 ? (
            <EmptyState
              icon={Activity}
              title="No activity recorded yet"
              description="Uploads, shares, and Drive sync events will appear here."
              className="border-0 bg-transparent dark:bg-transparent shadow-none py-8"
            />
          ) : (
            <ul className="divide-y divide-zinc-200/70 dark:divide-white/[0.06] text-sm">
              {data.recentActivities.map((a) => {
                const statusBadge = getActivityStatusBadge(a.status);
                return (
                  <li key={a.id} className="py-2.5 flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {formatActivityAction(a.action)}
                      </span>
                      <Badge tone={statusBadge.tone}>{statusBadge.label}</Badge>
                    </div>
                    <span className="text-xs text-zinc-500 dark:text-zinc-400 shrink-0 tabular-nums">
                      {formatRelativeTime(a.createdAt)}
                    </span>
                  </li>
                );
              })}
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
