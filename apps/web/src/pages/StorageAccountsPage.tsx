import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  HardDrive,
  History,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  ShieldAlert,
  Unlink,
  Wifi,
  XCircle,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ConfirmModal } from '../components/Modal';
import {
  Alert,
  Badge,
  Button,
  CardGridSkeleton,
  DropdownMenu,
  EmptyState,
  PageHeader,
} from '../components/ui';
import type { BadgeTone, DropdownMenuItem } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

interface Account {
  id: string;
  provider: 'google_drive';
  displayName: string;
  accountEmail: string | null;
  isEnabled: boolean;
  priority: number;
  status: string;
  lastError: string | null;
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
  quotaAvailableBytes: number | null;
  quotaUpdatedAt: string | null;
  lastSyncedAt: string | null;
}

interface ConflictFile {
  id: string;
  name: string;
  sizeBytes: number;
  conflictDataJson?: {
    providerName?: string;
    providerSizeBytes?: number;
  } | null;
}

interface SyncJobRow {
  id: string;
  status: string;
  changesCount: number;
  errorsCount: number;
  startedAt: string;
  finishedAt: string | null;
}

function getAccountStatusTone(status: string): BadgeTone {
  if (status === 'connected') return 'success';
  if (status === 'disabled') return 'neutral';
  return 'warning';
}

export function StorageAccountsPage() {
  const { user, features, refreshUser } = useAuth();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [conflicts, setConflicts] = useState<ConflictFile[]>([]);
  const [jobsByAccount, setJobsByAccount] = useState<Record<string, SyncJobRow[]>>({});
  const [expandedJobsId, setExpandedJobsId] = useState<string | null>(null);
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<Account | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [requestEmail, setRequestEmail] = useState(user?.driveAccessEmail || user?.email || '');
  const [requestBusy, setRequestBusy] = useState(false);
  const [error, setError] = useState(searchParams.get('error') || '');

  const canConnectDrive = user?.role === 'admin' || user?.driveAccessStatus === 'approved';

  useEffect(() => {
    if (user && !requestEmail) {
      setRequestEmail(user.driveAccessEmail || user.email);
    }
  }, [user, requestEmail]);

  const load = useCallback(async (options?: { showSkeleton?: boolean }) => {
    if (options?.showSkeleton) setLoading(true);
    try {
      const [accs, confRes] = await Promise.all([
        apiRequest<Account[]>('/api/storage-accounts'),
        apiRequest<{ files: ConflictFile[] }>('/api/files?status=conflict'),
      ]);
      setAccounts(accs);
      setConflicts(confRes.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load storage accounts');
    } finally {
      if (options?.showSkeleton) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load({ showSkeleton: true });
  }, [load]);

  const toggleEnabled = async (acc: Account) => {
    setBusyId(acc.id);
    setError('');
    try {
      await apiRequest(`/api/storage-accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: !acc.isEnabled }),
      });
      await load();
      toast.success(`${acc.displayName} ${acc.isEnabled ? 'disabled' : 'enabled'}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update account status';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  const updatePriority = async (acc: Account, priority: number, inputEl: HTMLInputElement) => {
    setBusyId(acc.id);
    setError('');
    try {
      await apiRequest(`/api/storage-accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ priority }),
      });
      await load();
      toast.success(`Priority saved (${priority}) for ${acc.displayName}.`);
    } catch (err) {
      inputEl.value = String(acc.priority);
      const msg = err instanceof Error ? err.message : 'Failed to update priority';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  const testAccount = async (acc: Account) => {
    setBusyId(acc.id);
    setError('');
    try {
      await apiRequest(`/api/storage-accounts/${acc.id}/test`, { method: 'POST' });
      await load();
      toast.success(`Connection test passed for ${acc.displayName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection test failed';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  const syncDrive = async (acc: Account) => {
    setBusyId(acc.id);
    setError('');
    try {
      const job = await apiRequest<{ changesCount: number; errorsCount: number }>(
        `/api/storage-accounts/${acc.id}/sync`,
        { method: 'POST' },
      );
      await load();
      if (expandedJobsId === acc.id) {
        setHistoryLoadingId(acc.id);
        try {
          const jobs = await apiRequest<SyncJobRow[]>(`/api/storage-accounts/${acc.id}/sync-jobs`);
          setJobsByAccount((prev) => ({ ...prev, [acc.id]: jobs }));
        } catch (histErr) {
          toast.error(
            histErr instanceof Error ? histErr.message : 'Failed to refresh sync history',
          );
        } finally {
          setHistoryLoadingId((prev) => (prev === acc.id ? null : prev));
        }
      }
      const summary = `Sync complete for ${acc.displayName}: ${job.changesCount} change${job.changesCount === 1 ? '' : 's'}, ${job.errorsCount} error${job.errorsCount === 1 ? '' : 's'}.`;
      if (job.errorsCount > 0) {
        toast.info(summary);
      } else {
        toast.success(summary);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  const toggleSyncHistory = async (acc: Account) => {
    if (expandedJobsId === acc.id) {
      setExpandedJobsId((prev) => (prev === acc.id ? null : prev));
      return;
    }
    setExpandedJobsId(acc.id);
    setHistoryLoadingId(acc.id);
    try {
      const jobs = await apiRequest<SyncJobRow[]>(`/api/storage-accounts/${acc.id}/sync-jobs`);
      setJobsByAccount((prev) => ({ ...prev, [acc.id]: jobs }));
    } catch (err) {
      setExpandedJobsId((prev) => (prev === acc.id ? null : prev));
      const msg = err instanceof Error ? err.message : 'Failed to load sync history';
      setError(msg);
      toast.error(msg);
    } finally {
      setHistoryLoadingId((prev) => (prev === acc.id ? null : prev));
    }
  };

  const resolve = async (
    file: ConflictFile,
    resolution: 'keep_akaidrive' | 'keep_provider' | 'save_both',
  ) => {
    setResolvingId(file.id);
    setError('');
    try {
      await apiRequest(`/api/files/${file.id}/resolve-conflict`, {
        method: 'POST',
        body: JSON.stringify({ resolution }),
      });
      await load();
      toast.success(`Resolved conflict for "${file.name}".`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve conflict';
      setError(msg);
      toast.error(msg);
    } finally {
      setResolvingId(null);
    }
  };

  const requestDriveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestBusy(true);
    setError('');
    try {
      await apiRequest('/api/storage-accounts/request-access', {
        method: 'POST',
        body: JSON.stringify({ email: requestEmail.trim() || undefined }),
      });
      await refreshUser();
      toast.success(
        'Access request submitted. You can connect Google Drive once an administrator approves it.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to submit access request';
      setError(msg);
      toast.error(msg);
    } finally {
      setRequestBusy(false);
    }
  };

  const connectAction = !canConnectDrive ? (
    <Badge
      tone={
        user?.driveAccessStatus === 'pending'
          ? 'warning'
          : user?.driveAccessStatus === 'rejected'
            ? 'danger'
            : 'indigo'
      }
      className="px-3 py-1"
    >
      {user?.driveAccessStatus === 'pending' ? (
        <>
          <Clock className="w-3.5 h-3.5" aria-hidden="true" /> Approval Pending
        </>
      ) : user?.driveAccessStatus === 'rejected' ? (
        <>
          <XCircle className="w-3.5 h-3.5" aria-hidden="true" /> Request Declined
        </>
      ) : (
        <>
          <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" /> Approval Required
        </>
      )}
    </Badge>
  ) : features.googleOAuthEnabled ? (
    <a
      href="/api/auth/google/start?mode=connect_drive"
      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:from-indigo-500 hover:to-cyan-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#09090b] whitespace-nowrap"
    >
      <Plus className="w-4 h-4" aria-hidden="true" />
      Connect Google Drive
    </a>
  ) : (
    <Button
      variant="primary"
      onClick={() =>
        setError(
          'Google OAuth is not configured yet. Configure Client ID & Secret in Settings first.',
        )
      }
    >
      <Plus className="w-4 h-4" aria-hidden="true" />
      Connect Google Drive
    </Button>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Google Drives"
        description="Connect, prioritize, and synchronize your Google Drive storage accounts."
        actions={connectAction}
      />

      {!canConnectDrive && user && (
        <div className="surface-card rounded-2xl border-indigo-500/25 p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="font-bold text-base flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
              {user.driveAccessStatus === 'pending' ? (
                <Clock className="w-4 h-4 text-amber-500" aria-hidden="true" />
              ) : user.driveAccessStatus === 'rejected' ? (
                <XCircle className="w-4 h-4 text-rose-500" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-indigo-500" aria-hidden="true" />
              )}
              Google Drive Access Approval
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {user.driveAccessStatus === 'pending'
                ? 'Your Google email is awaiting administrator authorization to connect Google Drive.'
                : user.driveAccessStatus === 'rejected'
                  ? 'Your previous request was declined. Verify your Google account email and submit a new request.'
                  : 'Request administrator approval with the Google account email you plan to connect. Once your email is authorized and approved, you can link Google Drive accounts.'}
            </p>
          </div>

          {user.driveAccessStatus === 'pending' ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-amber-800 dark:text-amber-300">
                  Requested Google Email: {user.driveAccessEmail || user.email}
                </div>
                {user.driveAccessRequestedAt && (
                  <div className="text-zinc-500 dark:text-zinc-400">
                    Submitted {formatRelativeTime(user.driveAccessRequestedAt)}
                  </div>
                )}
              </div>
              <Button variant="secondary" size="sm" onClick={() => void refreshUser()}>
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Refresh Status
              </Button>
            </div>
          ) : (
            <form
              onSubmit={(e) => void requestDriveAccess(e)}
              className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5"
            >
              <div className="w-full sm:flex-1 sm:min-w-[220px]">
                <label
                  htmlFor="drive-access-email"
                  className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400"
                >
                  Google account email
                </label>
                <input
                  id="drive-access-email"
                  type="email"
                  required
                  value={requestEmail}
                  onChange={(e) => setRequestEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="input-field"
                />
              </div>
              <Button type="submit" variant="primary" loading={requestBusy}>
                {!requestBusy && <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
                {requestBusy
                  ? 'Sending...'
                  : user.driveAccessStatus === 'rejected'
                    ? 'Request Again'
                    : 'Request Admin Approval'}
              </Button>
            </form>
          )}
        </div>
      )}

      {error && (
        <Alert
          tone="error"
          onDismiss={() => setError('')}
          action={
            !features.googleOAuthEnabled ? (
              <Link to="/settings" className="text-xs font-semibold underline hover:opacity-80">
                Open Settings
              </Link>
            ) : undefined
          }
        >
          {error}
        </Alert>
      )}

      {conflicts.length > 0 && (
        <div className="surface-card rounded-2xl border-amber-500/40 p-4 space-y-3">
          <h2 className="font-bold text-sm text-amber-700 dark:text-amber-300">
            Sync Conflicts Detected (<span className="tabular-nums">{conflicts.length}</span>)
          </h2>
          {conflicts.map((conflict) => {
            const isResolving = resolvingId === conflict.id;
            return (
              <div
                key={conflict.id}
                className="surface-muted flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-xs text-zinc-700 dark:text-zinc-200"
              >
                <div className="min-w-0">
                  <span className="font-semibold">AkaiDrive:</span> {conflict.name} (
                  <span className="tabular-nums">{formatBytes(conflict.sizeBytes)}</span>)
                  {' · '}
                  <span className="font-semibold">Drive:</span>{' '}
                  {conflict.conflictDataJson?.providerName} (
                  <span className="tabular-nums">
                    {formatBytes(conflict.conflictDataJson?.providerSizeBytes)}
                  </span>
                  )
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isResolving}
                    onClick={() => void resolve(conflict, 'keep_akaidrive')}
                  >
                    Keep AkaiDrive
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isResolving}
                    onClick={() => void resolve(conflict, 'keep_provider')}
                  >
                    Keep Drive
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={isResolving}
                    onClick={() => void resolve(conflict, 'save_both')}
                  >
                    Save Both
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {loading ? (
        <CardGridSkeleton count={3} />
      ) : accounts.length === 0 ? (
        <EmptyState
          icon={HardDrive}
          title="No Google Drive accounts connected"
          description="Connect a Google Drive account to start storing, organizing, and synchronizing files across your drives."
          action={canConnectDrive ? connectAction : undefined}
        />
      ) : (
        <div className="space-y-4">
          {accounts.map((acc) => {
            const pct =
              acc.quotaTotalBytes && acc.quotaTotalBytes > 0 && acc.quotaUsedBytes !== null
                ? Math.min(100, Math.round((acc.quotaUsedBytes / acc.quotaTotalBytes) * 100))
                : 0;
            const isBusy = busyId === acc.id;
            const isHistoryExpanded = expandedJobsId === acc.id;
            const isHistoryLoading = historyLoadingId === acc.id;
            const priorityId = `priority-${acc.id}`;

            const menuItems: DropdownMenuItem[] = [
              {
                label: 'Test',
                icon: Wifi,
                disabled: isBusy,
                onSelect: () => void testAccount(acc),
              },
              {
                label: isHistoryExpanded ? 'Hide History' : 'History',
                icon: History,
                onSelect: () => void toggleSyncHistory(acc),
              },
              {
                label: acc.isEnabled ? 'Disable' : 'Enable',
                icon: Power,
                disabled: isBusy,
                onSelect: () => void toggleEnabled(acc),
              },
              {
                label: 'Disconnect',
                icon: Unlink,
                danger: true,
                separator: true,
                onSelect: () => setDisconnectTarget(acc),
              },
            ];

            return (
              <div
                key={acc.id}
                className="relative hover:z-10 focus-within:z-20 surface-card rounded-2xl p-4 sm:p-5 space-y-3 transition-colors hover:border-indigo-400/40 dark:hover:border-indigo-400/30"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-base text-zinc-900 dark:text-zinc-100 break-words">
                        {acc.displayName}
                      </span>
                      <Badge
                        tone={getAccountStatusTone(acc.status)}
                        dot
                        className="capitalize"
                      >
                        {acc.status.replace('_', ' ')}
                      </Badge>
                    </div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400 break-all sm:break-normal">
                      {acc.accountEmail} · Available:{' '}
                      <span className="tabular-nums">{formatBytes(acc.quotaAvailableBytes)}</span>
                      {acc.lastSyncedAt ? ` · Synced ${formatRelativeTime(acc.lastSyncedAt)}` : ''}
                    </div>
                    {acc.lastError && (
                      <div className="text-xs text-rose-600 dark:text-rose-400 break-words">
                        {acc.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor={priorityId}
                        className="text-zinc-500 dark:text-zinc-400 whitespace-nowrap"
                      >
                        Priority (lower = first)
                      </label>
                      <input
                        id={priorityId}
                        key={`${acc.id}-${acc.priority}`}
                        type="number"
                        defaultValue={acc.priority}
                        disabled={isBusy}
                        onBlur={(e) => {
                          const inputEl = e.currentTarget;
                          const val = Number.parseInt(inputEl.value, 10);
                          if (!Number.isFinite(val)) {
                            inputEl.value = String(acc.priority);
                            return;
                          }
                          if (val !== acc.priority) {
                            void updatePriority(acc, val, inputEl);
                          }
                        }}
                        className="input-field w-16 py-1.5 text-xs tabular-nums"
                      />
                    </div>

                    {acc.status === 'auth_expired' && canConnectDrive && (
                      <a
                        href="/api/auth/google/start?mode=connect_drive"
                        className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center justify-center rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60 whitespace-nowrap"
                      >
                        Reconnect
                      </a>
                    )}

                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void syncDrive(acc)}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      Sync Drive
                    </Button>

                    <DropdownMenu
                      align="right"
                      triggerLabel={`More actions for ${acc.displayName}`}
                      items={menuItems}
                    />
                  </div>
                </div>

                {acc.quotaTotalBytes !== null && (
                  <div className="space-y-1">
                    <div
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${acc.displayName} storage usage`}
                      className="h-1.5 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden"
                    >
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                      <span>{formatBytes(acc.quotaUsedBytes)} used</span>
                      <span>
                        {pct}% of {formatBytes(acc.quotaTotalBytes)}
                      </span>
                    </div>
                  </div>
                )}

                {isHistoryExpanded && (
                  <div className="border-t border-zinc-200/70 pt-3 text-xs space-y-1.5 dark:border-white/10">
                    <div className="font-semibold text-zinc-600 dark:text-zinc-300">
                      Recent Sync Jobs
                    </div>
                    {isHistoryLoading ? (
                      <div
                        role="status"
                        className="flex items-center gap-2 py-1 text-zinc-500 dark:text-zinc-400"
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        Loading sync history...
                      </div>
                    ) : (jobsByAccount[acc.id] || []).length === 0 ? (
                      <p className="text-zinc-500 dark:text-zinc-400">No sync runs recorded yet.</p>
                    ) : (
                      (jobsByAccount[acc.id] || []).map((job) => (
                        <div
                          key={job.id}
                          className="flex items-center justify-between gap-2 text-zinc-500 dark:text-zinc-400"
                        >
                          <span className="tabular-nums">
                            {formatRelativeTime(job.startedAt)} · {job.changesCount} change
                            {job.changesCount === 1 ? '' : 's'}, {job.errorsCount} error
                            {job.errorsCount === 1 ? '' : 's'}
                          </span>
                          <span className="capitalize font-medium">{job.status}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(disconnectTarget)}
        title="Disconnect Google Drive"
        message={
          disconnectTarget
            ? `Disconnect "${disconnectTarget.displayName}"? Underlying Google Drive files will NOT be deleted.`
            : 'Disconnect this Google Drive account? Underlying Google Drive files will NOT be deleted.'
        }
        confirmLabel="Disconnect"
        danger
        onClose={() => setDisconnectTarget(null)}
        onConfirm={async () => {
          if (!disconnectTarget) return;
          const target = disconnectTarget;
          try {
            await apiRequest(`/api/storage-accounts/${target.id}`, { method: 'DELETE' });
            await load();
            toast.success(`Disconnected "${target.displayName}".`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to disconnect account';
            toast.error(msg);
            throw err;
          }
        }}
      />
    </div>
  );
}
