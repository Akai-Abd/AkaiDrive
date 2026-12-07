import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, History, RefreshCw, ShieldAlert, Unlink, XCircle } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ConfirmModal } from '../components/Modal';
import { useAuth } from '../context/AuthContext';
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

export function StorageAccountsPage() {
  const { user, features, refreshUser } = useAuth();
  const [searchParams] = useSearchParams();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [conflicts, setConflicts] = useState<ConflictFile[]>([]);
  const [jobsByAccount, setJobsByAccount] = useState<Record<string, SyncJobRow[]>>({});
  const [expandedJobsId, setExpandedJobsId] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<Account | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [requestEmail, setRequestEmail] = useState(user?.driveAccessEmail || user?.email || '');
  const [requestBusy, setRequestBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(searchParams.get('error') || '');

  const canConnectDrive = user?.role === 'admin' || user?.driveAccessStatus === 'approved';

  useEffect(() => {
    if (user && !requestEmail) {
      setRequestEmail(user.driveAccessEmail || user.email);
    }
  }, [user, requestEmail]);

  const load = useCallback(async () => {
    try {
      const [accs, confRes] = await Promise.all([
        apiRequest<Account[]>('/api/storage-accounts'),
        apiRequest<{ files: ConflictFile[] }>('/api/files?status=conflict'),
      ]);
      setAccounts(accs);
      setConflicts(confRes.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load storage accounts');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleEnabled = async (acc: Account) => {
    await apiRequest(`/api/storage-accounts/${acc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isEnabled: !acc.isEnabled }),
    });
    await load();
  };

  const updatePriority = async (acc: Account, priority: number) => {
    await apiRequest(`/api/storage-accounts/${acc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ priority }),
    });
    await load();
  };

  const testAccount = async (id: string) => {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      await apiRequest(`/api/storage-accounts/${id}/test`, { method: 'POST' });
      setMessage('Connection test passed.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed');
    } finally {
      setBusyId(null);
    }
  };

  const syncDrive = async (id: string) => {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      const job = await apiRequest<{ changesCount: number; errorsCount: number }>(
        `/api/storage-accounts/${id}/sync`,
        { method: 'POST' },
      );
      setMessage(`Sync complete: ${job.changesCount} change(s), ${job.errorsCount} error(s).`);
      await load();
      if (expandedJobsId === id) {
        const jobs = await apiRequest<SyncJobRow[]>(`/api/storage-accounts/${id}/sync-jobs`);
        setJobsByAccount((prev) => ({ ...prev, [id]: jobs }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setBusyId(null);
    }
  };

  const toggleSyncHistory = async (id: string) => {
    if (expandedJobsId === id) {
      setExpandedJobsId(null);
      return;
    }
    const jobs = await apiRequest<SyncJobRow[]>(`/api/storage-accounts/${id}/sync-jobs`);
    setJobsByAccount((prev) => ({ ...prev, [id]: jobs }));
    setExpandedJobsId(id);
  };

  const resolve = async (
    fileId: string,
    resolution: 'keep_akaidrive' | 'keep_provider' | 'save_both',
  ) => {
    await apiRequest(`/api/files/${fileId}/resolve-conflict`, {
      method: 'POST',
      body: JSON.stringify({ resolution }),
    });
    await load();
  };

  const requestDriveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestBusy(true);
    setError('');
    setMessage('');
    try {
      await apiRequest('/api/storage-accounts/request-access', {
        method: 'POST',
        body: JSON.stringify({ email: requestEmail.trim() || undefined }),
      });
      await refreshUser();
      setMessage('Access request submitted. You can connect Google Drive once an administrator approves it.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit access request');
    } finally {
      setRequestBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">Google Drive Accounts</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Connect, prioritize, and synchronize your Google Drive storage accounts.
          </p>
        </div>
        {!canConnectDrive ? (
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold ${
              user?.driveAccessStatus === 'pending'
                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30'
                : user?.driveAccessStatus === 'rejected'
                  ? 'bg-rose-500/15 text-rose-500 border border-rose-500/30'
                  : 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/30'
            }`}
          >
            {user?.driveAccessStatus === 'pending' ? (
              <>
                <Clock className="w-3.5 h-3.5" /> Approval Pending
              </>
            ) : user?.driveAccessStatus === 'rejected' ? (
              <>
                <XCircle className="w-3.5 h-3.5" /> Request Declined
              </>
            ) : (
              <>
                <ShieldAlert className="w-3.5 h-3.5" /> Approval Required
              </>
            )}
          </span>
        ) : features.googleOAuthEnabled ? (
          <a
            href="/api/auth/google/start?mode=connect_drive"
            className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
          >
            + Connect Google Drive
          </a>
        ) : (
          <button
            type="button"
            onClick={() =>
              setError(
                'Google OAuth is not configured yet. Configure Client ID & Secret in Settings first.',
              )
            }
            className="px-4 py-2.5 rounded-xl bg-indigo-600/80 hover:bg-indigo-600 text-white text-sm font-semibold"
          >
            + Connect Google Drive
          </button>
        )}
      </div>

      {!canConnectDrive && user && (
        <div className="p-5 rounded-2xl glass-panel border border-indigo-500/25 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-bold text-base flex items-center gap-2">
                {user.driveAccessStatus === 'pending' ? (
                  <Clock className="w-4 h-4 text-amber-500" />
                ) : user.driveAccessStatus === 'rejected' ? (
                  <XCircle className="w-4 h-4 text-rose-500" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-indigo-500" />
                )}
                Google Drive Access Approval
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {user.driveAccessStatus === 'pending'
                  ? 'Your Google email is awaiting administrator authorization to connect Google Drive.'
                  : user.driveAccessStatus === 'rejected'
                    ? 'Your previous request was declined. Verify your Google account email and submit a new request.'
                    : 'Request administrator approval with the Google account email you plan to connect. Once your email is authorized and approved, you can link Google Drive accounts.'}
              </p>
            </div>
          </div>

          {user.driveAccessStatus === 'pending' ? (
            <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-amber-700 dark:text-amber-300">
                  Requested Google Email: {user.driveAccessEmail || user.email}
                </div>
                {user.driveAccessRequestedAt && (
                  <div className="text-slate-500">
                    Submitted {formatRelativeTime(user.driveAccessRequestedAt)}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void refreshUser()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-500/40 text-amber-700 dark:text-amber-300 font-semibold hover:bg-amber-500/10"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh Status
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void requestDriveAccess(e)} className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
              <input
                type="email"
                required
                value={requestEmail}
                onChange={(e) => setRequestEmail(e.target.value)}
                placeholder="Google account email (e.g. you@gmail.com)"
                className="w-full sm:flex-1 sm:min-w-[220px] px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
              />
              <button
                type="submit"
                disabled={requestBusy}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-50 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
              >
                <CheckCircle2 className="w-4 h-4" />
                {requestBusy
                  ? 'Sending...'
                  : user.driveAccessStatus === 'rejected'
                    ? 'Request Again'
                    : 'Request Admin Approval'}
              </button>
            </form>
          )}
        </div>
      )}

      {message && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-300 text-sm">
          {message}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          {!features.googleOAuthEnabled && (
            <Link to="/settings" className="underline font-semibold shrink-0">
              Open Settings
            </Link>
          )}
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="p-4 rounded-2xl glass-panel border border-amber-400/50 space-y-3">
          <h2 className="font-bold text-sm text-amber-600 dark:text-amber-300">
            Sync Conflicts Detected ({conflicts.length})
          </h2>
          {conflicts.map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white/60 dark:bg-slate-900/70 p-3 rounded-xl"
            >
              <div>
                <span className="font-semibold">AkaiDrive:</span> {c.name} ({formatBytes(c.sizeBytes)})
                {' · '}
                <span className="font-semibold">Drive:</span> {c.conflictDataJson?.providerName} (
                {formatBytes(c.conflictDataJson?.providerSizeBytes)})
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void resolve(c.id, 'keep_akaidrive')}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                >
                  Keep AkaiDrive
                </button>
                <button
                  type="button"
                  onClick={() => void resolve(c.id, 'keep_provider')}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700"
                >
                  Keep Drive
                </button>
                <button
                  type="button"
                  onClick={() => void resolve(c.id, 'save_both')}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold"
                >
                  Save Both
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-4">
        {accounts.length === 0 ? (
          <div className="p-10 rounded-2xl glass-panel border-dashed text-center text-sm text-slate-500">
            No Google Drive accounts connected yet.
          </div>
        ) : (
          accounts.map((acc) => {
            const pct =
              acc.quotaTotalBytes && acc.quotaTotalBytes > 0 && acc.quotaUsedBytes !== null
                ? Math.min(100, Math.round((acc.quotaUsedBytes / acc.quotaTotalBytes) * 100))
                : 0;
            return (
              <div
                key={acc.id}
                className="rounded-2xl glass-panel p-4 sm:p-5 space-y-3 hover:border-indigo-400/40 transition-colors"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-base break-words">{acc.displayName}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                          acc.status === 'connected'
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : acc.status === 'disabled'
                              ? 'bg-slate-500/15 text-slate-400'
                              : 'bg-amber-500/15 text-amber-500'
                        }`}
                      >
                        {acc.status.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 break-all sm:break-normal">
                      {acc.accountEmail} · Available: {formatBytes(acc.quotaAvailableBytes)}
                      {acc.lastSyncedAt ? ` · Synced ${formatRelativeTime(acc.lastSyncedAt)}` : ''}
                    </div>
                    {acc.lastError && <div className="text-xs text-rose-500 break-words">{acc.lastError}</div>}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex items-center gap-1 text-slate-500">
                      Priority:
                      <input
                        type="number"
                        defaultValue={acc.priority}
                        onBlur={(e) => {
                          const val = Number.parseInt(e.target.value, 10);
                          if (Number.isFinite(val) && val !== acc.priority) {
                            void updatePriority(acc, val);
                          }
                        }}
                        className="w-16 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => void toggleEnabled(acc)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      {acc.isEnabled ? 'Disable' : 'Enable'}
                    </button>

                    <button
                      type="button"
                      disabled={busyId === acc.id}
                      onClick={() => void testAccount(acc.id)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      Test
                    </button>

                    <button
                      type="button"
                      disabled={busyId === acc.id}
                      onClick={() => void syncDrive(acc.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busyId === acc.id ? 'animate-spin' : ''}`} />
                      Sync Drive
                    </button>

                    <button
                      type="button"
                      onClick={() => void toggleSyncHistory(acc.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <History className="w-3.5 h-3.5" /> History
                    </button>

                    {acc.status === 'auth_expired' && canConnectDrive && (
                      <a
                        href="/api/auth/google/start?mode=connect_drive"
                        className="px-2.5 py-1.5 rounded-lg bg-amber-600 text-white font-semibold"
                      >
                        Reconnect
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => setDisconnectTarget(acc)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-rose-500 border border-rose-500/30"
                    >
                      <Unlink className="w-3.5 h-3.5" /> Disconnect
                    </button>
                  </div>
                </div>

                {acc.quotaTotalBytes !== null && (
                  <div className="h-1.5 rounded-full bg-slate-200/70 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 rounded-full"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}

                {expandedJobsId === acc.id && (
                  <div className="pt-2 border-t border-zinc-200/60 dark:border-white/[0.07] text-xs space-y-1">
                    <div className="font-semibold text-zinc-500">Recent Sync Jobs</div>
                    {(jobsByAccount[acc.id] || []).length === 0 ? (
                      <p className="text-zinc-400">No sync runs recorded yet.</p>
                    ) : (
                      (jobsByAccount[acc.id] || []).map((j) => (
                        <div key={j.id} className="flex items-center justify-between text-zinc-500">
                          <span>
                            {formatRelativeTime(j.startedAt)} · {j.changesCount} change(s),{' '}
                            {j.errorsCount} error(s)
                          </span>
                          <span className="capitalize">{j.status}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <ConfirmModal
        open={Boolean(disconnectTarget)}
        title="Disconnect Google Drive"
        message={`Disconnect "${disconnectTarget?.displayName}"? Underlying Google Drive files will NOT be deleted.`}
        confirmLabel="Disconnect"
        danger
        onClose={() => setDisconnectTarget(null)}
        onConfirm={async () => {
          if (!disconnectTarget) return;
          await apiRequest(`/api/storage-accounts/${disconnectTarget.id}`, { method: 'DELETE' });
          await load();
        }}
      />
    </div>
  );
}
