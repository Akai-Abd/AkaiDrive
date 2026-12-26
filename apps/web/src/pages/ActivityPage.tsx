import React, { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/Modal';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  PageHeader,
  TableSkeleton,
} from '../components/ui';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatActivityAction, formatActivitySummary } from '../lib/ui-helpers';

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
  const { toast } = useToast();
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<ActivityRow[]>(`/api/activities?${params.toString()}`);
      if (requestId !== requestIdRef.current) return;
      setRows(data);
      setExpandedId(null);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load activity');
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleExpand = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Activity"
        description="Audit trail of uploads, file changes, sharing, and Drive sync actions."
        actions={
          <>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter activity by status"
              className="input-field w-full sm:w-auto sm:min-w-[140px]"
            >
              <option value="">All statuses</option>
              <option value="success">Success</option>
              <option value="failure">Failure</option>
            </select>
            <Button
              variant="outline-danger"
              disabled={loading || rows.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              Clear History
            </Button>
          </>
        }
      />

      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      {loading ? (
        <TableSkeleton rows={6} cols={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Activity}
          title={statusFilter ? `No ${statusFilter} activity found` : 'No activity recorded yet'}
          description={
            statusFilter
              ? 'Try clearing the status filter to inspect all audit events.'
              : 'Uploads, file changes, sharing, and Drive sync actions will appear here.'
          }
          action={
            statusFilter ? (
              <Button variant="secondary" onClick={() => setStatusFilter('')}>
                Show All Statuses
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="surface-card overflow-x-auto rounded-2xl">
          <table className="w-full text-sm text-left">
            <thead className="table-head">
              <tr>
                <th className="hidden md:table-cell p-3.5">Time</th>
                <th className="p-3.5">Action</th>
                <th className="p-3.5">Status</th>
                <th className="hidden md:table-cell p-3.5">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
              {rows.map((row) => {
                const isExpanded = expandedId === row.id;
                const detailsId = `activity-details-${row.id}`;
                const actionLabel = formatActivityAction(row.action);
                const summary = formatActivitySummary(row.action, row.metadata);
                const formattedTime = new Date(row.createdAt).toLocaleString();

                return (
                  <Fragment key={row.id}>
                    <tr
                      onClick={() => toggleExpand(row.id)}
                      className="cursor-pointer transition-colors hover:bg-zinc-50 dark:hover:bg-white/[0.03]"
                    >
                      <td className="hidden md:table-cell p-3.5 text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap tabular-nums">
                        {formattedTime}
                      </td>
                      <td className="p-3.5 min-w-0">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-controls={isExpanded ? detailsId : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(row.id);
                          }}
                          className="flex w-full items-start gap-2 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60"
                        >
                          {isExpanded ? (
                            <ChevronDown
                              className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400"
                              aria-hidden="true"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-zinc-900 dark:text-zinc-100">
                              {actionLabel}
                            </span>
                            <span className="md:hidden mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400 break-words">
                              {summary}
                            </span>
                            <span className="md:hidden mt-0.5 block text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                              {formattedTime}
                            </span>
                          </span>
                        </button>
                      </td>
                      <td className="p-3.5 align-top md:align-middle">
                        <Badge
                          tone={row.status === 'success' ? 'success' : 'danger'}
                          dot
                          className="capitalize"
                        >
                          {row.status}
                        </Badge>
                      </td>
                      <td className="hidden md:table-cell p-3.5 text-xs text-zinc-500 dark:text-zinc-400 truncate max-w-md">
                        {summary}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr id={detailsId} className="bg-zinc-50/80 dark:bg-zinc-900/50">
                        <td colSpan={4} className="max-w-0 p-3.5 sm:px-5 sm:py-4 space-y-2.5">
                          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                            <span>
                              <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                                Event:
                              </span>{' '}
                              <code className="font-mono">{row.action}</code>
                            </span>
                            <span>
                              <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                                Resource:
                              </span>{' '}
                              {row.resourceType}
                              {row.resourceId ? (
                                <>
                                  {' '}
                                  (<code className="font-mono">{row.resourceId}</code>)
                                </>
                              ) : null}
                            </span>
                            {row.ip && (
                              <span>
                                <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                                  IP:
                                </span>{' '}
                                <code className="font-mono">{row.ip}</code>
                              </span>
                            )}
                          </div>
                          <pre className="w-0 min-w-full overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
                            {JSON.stringify(row.metadata ?? {}, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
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
          try {
            await apiRequest('/api/activities', { method: 'DELETE' });
            setRows([]);
            setExpandedId(null);
            toast.success('Activity log cleared.');
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to clear activity log';
            toast.error(msg);
            throw err;
          }
        }}
      />
    </div>
  );
}
