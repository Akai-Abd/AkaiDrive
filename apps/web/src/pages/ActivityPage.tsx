import React, { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/Modal';
import { apiRequest } from '../lib/api';

interface ActivityRow {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  status: 'success' | 'failure';
  ip: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export function ActivityPage() {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    setError('');
    void apiRequest<ActivityRow[]>(`/api/activities?${params.toString()}`)
      .then(setRows)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load activity'));
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">Activity Log</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Audit trail of uploads, file changes, sharing, and Drive sync actions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter activity by status"
            className="flex-1 sm:flex-initial px-3 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          >
            <option value="">All statuses</option>
            <option value="success">Success</option>
            <option value="failure">Failure</option>
          </select>
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => setConfirmClear(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 disabled:opacity-40 text-sm font-semibold"
          >
            <Trash2 className="w-4 h-4" /> Clear Log History
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="p-10 rounded-2xl glass-panel border-dashed text-center text-sm text-slate-500">
          No activity records found.
        </div>
      ) : (
        <div className="rounded-2xl glass-panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
              <tr>
                <th className="hidden md:table-cell p-3">Time</th>
                <th className="p-3">Action</th>
                <th className="p-3">Status</th>
                <th className="hidden md:table-cell p-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="hidden md:table-cell p-3 text-xs text-slate-500 whitespace-nowrap">
                    {new Date(r.createdAt).toLocaleString()}
                  </td>
                  <td className="p-3 min-w-0">
                    <div className="font-mono text-xs break-all">{r.action}</div>
                    <div className="md:hidden text-[11px] text-slate-500 mt-0.5">
                      {new Date(r.createdAt).toLocaleString()}
                    </div>
                  </td>
                  <td className="p-3 align-top md:align-middle">
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                        r.status === 'success'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : 'bg-rose-500/15 text-rose-500'
                      }`}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td className="hidden md:table-cell p-3 text-xs text-slate-500 font-mono truncate max-w-md">
                    {JSON.stringify(r.metadata)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmModal
        open={confirmClear}
        title="Clear Activity Log"
        message="Permanently clear your entire activity log history? This cannot be undone."
        confirmLabel="Clear History"
        danger
        onClose={() => setConfirmClear(false)}
        onConfirm={async () => {
          await apiRequest('/api/activities', { method: 'DELETE' });
          setRows([]);
        }}
      />
    </div>
  );
}
