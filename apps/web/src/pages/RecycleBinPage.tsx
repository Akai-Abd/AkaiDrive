import React, { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/Modal';
import { Alert, Badge, Button, EmptyState, PageHeader, TableSkeleton } from '../components/ui';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

interface TrashedFile {
  id: string;
  name: string;
  sizeBytes: number;
  storageAccountName: string;
  deletedAt: string | null;
  purgeAfterAt: string | null;
}

export function RecycleBinPage() {
  const [files, setFiles] = useState<TrashedFile[]>([]);
  const [missingFiles, setMissingFiles] = useState<TrashedFile[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [purgeTarget, setPurgeTarget] = useState<TrashedFile | null>(null);
  const [bulkDeleteIds, setBulkDeleteIds] = useState<string[] | null>(null);

  const { toast } = useToast();

  const load = useCallback(async (options?: { showSkeleton?: boolean }) => {
    const showSkeleton = options?.showSkeleton ?? true;
    if (showSkeleton) setLoading(true);
    setError('');
    try {
      const [trashedRes, missingRes] = await Promise.all([
        apiRequest<{ files: TrashedFile[] }>('/api/files?status=trashed&pageSize=100'),
        apiRequest<{ files: TrashedFile[] }>('/api/files?status=missing&pageSize=100'),
      ]);
      setFiles(trashedRes.files);
      setMissingFiles(missingRes.files);
      setSelectedIds(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load recycle bin');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load({ showSkeleton: true });
  }, [load]);

  const setFileBusy = (id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const restore = async (file: TrashedFile) => {
    setFileBusy(file.id, true);
    setError('');
    try {
      await apiRequest(`/api/files/${file.id}/restore`, { method: 'POST' });
      toast.success(`Restored "${file.name}".`);
      await load({ showSkeleton: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Restore failed';
      setError(message);
      toast.error(message);
    } finally {
      setFileBusy(file.id, false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allListedIds = [...files, ...missingFiles].map((f) => f.id);
  const allTrashedSelected = files.length > 0 && files.every((f) => selectedIds.has(f.id));
  const allMissingSelected =
    missingFiles.length > 0 && missingFiles.every((f) => selectedIds.has(f.id));

  const toggleSelectGroup = (group: TrashedFile[]) => {
    const groupSelected = group.length > 0 && group.every((f) => selectedIds.has(f.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of group) {
        if (groupSelected) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const runBulkPermanentDelete = async (ids: string[]) => {
    setError('');
    let affectedCount = 0;
    let failedCount = 0;
    try {
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const res = await apiRequest<{ affected: number; failed: number }>('/api/files/bulk', {
          method: 'POST',
          body: JSON.stringify({
            action: 'permanent_delete',
            fileIds: chunk,
          }),
        });
        affectedCount += res.affected;
        failedCount += res.failed;
      }
      await load({ showSkeleton: false });
      if (failedCount > 0) {
        const message =
          affectedCount > 0
            ? `Permanently deleted ${affectedCount} file${affectedCount === 1 ? '' : 's'}, but ${failedCount} failed and remain in the recycle bin.`
            : `Failed to permanently delete ${failedCount} file${failedCount === 1 ? '' : 's'}.`;
        setError(message);
        toast.error(message);
        return;
      }
      toast.success(
        `Permanently deleted ${affectedCount} file${affectedCount === 1 ? '' : 's'}.`,
      );
    } catch (err) {
      const baseMessage = err instanceof Error ? err.message : 'Permanent delete failed';
      const summaryParts: string[] = [];
      if (affectedCount > 0) summaryParts.push(`${affectedCount} deleted`);
      if (failedCount > 0) summaryParts.push(`${failedCount} failed`);
      const message =
        summaryParts.length > 0
          ? `${baseMessage} (${summaryParts.join(', ')} before failure)`
          : baseMessage;
      if (affectedCount > 0) {
        await load({ showSkeleton: false });
      }
      setError(message);
      toast.error(message);
      throw new Error(message);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Recycle Bin"
        description="Deleted files remain recoverable until their configured retention period expires."
        actions={
          allListedIds.length > 0 ? (
            <>
              {selectedIds.size > 0 && (
                <Button
                  variant="danger"
                  onClick={() => setBulkDeleteIds(Array.from(selectedIds))}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Delete Selected Forever (<span className="tabular-nums">{selectedIds.size}</span>)
                </Button>
              )}
              <Button
                variant="outline-danger"
                onClick={() => setBulkDeleteIds(allListedIds)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Empty Bin (<span className="tabular-nums">{allListedIds.length}</span>)
              </Button>
            </>
          ) : undefined
        }
      />

      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : files.length === 0 && missingFiles.length === 0 ? (
        <EmptyState
          icon={Trash2}
          title="Recycle bin is empty"
          description="Files you delete remain here until their retention period expires or you remove them forever."
        />
      ) : (
        <div className="space-y-6">
          {files.length > 0 && (
            <div className="space-y-2.5">
              {missingFiles.length > 0 && (
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Trashed Files
                  </h2>
                  <Badge tone="neutral">
                    <span className="tabular-nums">{files.length}</span>
                  </Badge>
                </div>
              )}
              <div className="surface-card overflow-x-auto rounded-2xl">
                <table className="w-full text-left text-sm">
                  <thead className="table-head">
                    <tr>
                      <th className="w-10 p-3">
                        <input
                          type="checkbox"
                          checked={allTrashedSelected}
                          onChange={() => toggleSelectGroup(files)}
                          aria-label="Select all trashed files"
                          className="accent-indigo-600 cursor-pointer"
                        />
                      </th>
                      <th className="p-3">File</th>
                      <th className="hidden p-3 md:table-cell">Size</th>
                      <th className="hidden p-3 md:table-cell">Drive Account</th>
                      <th className="hidden p-3 md:table-cell">Deleted</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
                    {files.map((f) => {
                      const isBusy = busyIds.has(f.id);
                      return (
                        <tr
                          key={f.id}
                          className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]"
                        >
                          <td className="p-3 align-top md:align-middle">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(f.id)}
                              onChange={() => toggleSelect(f.id)}
                              aria-label={`Select ${f.name}`}
                              className="mt-1 accent-indigo-600 cursor-pointer md:mt-0"
                            />
                          </td>
                          <td className="min-w-0 p-3 font-medium text-zinc-900 dark:text-zinc-100">
                            <div className="break-words">{f.name}</div>
                            <div className="mt-0.5 text-xs font-normal text-zinc-500 dark:text-zinc-400 md:hidden">
                              <span className="tabular-nums">{formatBytes(f.sizeBytes)}</span> ·{' '}
                              {f.storageAccountName} · {formatRelativeTime(f.deletedAt)}
                            </div>
                          </td>
                          <td className="hidden p-3 tabular-nums text-zinc-500 dark:text-zinc-400 md:table-cell">
                            {formatBytes(f.sizeBytes)}
                          </td>
                          <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                            {f.storageAccountName}
                          </td>
                          <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                            {formatRelativeTime(f.deletedAt)}
                          </td>
                          <td className="p-3 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={isBusy}
                                onClick={() => void restore(f)}
                              >
                                {!isBusy && <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                                Restore
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => setPurgeTarget(f)}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete Forever
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {missingFiles.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Marked Unavailable / Missing
                </h2>
                <Badge tone="warning" dot>
                  <span className="tabular-nums">{missingFiles.length}</span> missing
                </Badge>
              </div>
              <Alert tone="warning">
                These files could not be located in Google Drive during sync. Try restoring if the
                file is back, or remove the stale record.
              </Alert>
              <div className="surface-card overflow-x-auto rounded-2xl border-amber-500/30">
                <table className="w-full text-left text-sm">
                  <thead className="table-head">
                    <tr>
                      <th className="w-10 p-3">
                        <input
                          type="checkbox"
                          checked={allMissingSelected}
                          onChange={() => toggleSelectGroup(missingFiles)}
                          aria-label="Select all missing files"
                          className="accent-indigo-600 cursor-pointer"
                        />
                      </th>
                      <th className="p-3">File</th>
                      <th className="hidden p-3 md:table-cell">Size</th>
                      <th className="hidden p-3 md:table-cell">Drive Account</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
                    {missingFiles.map((f) => {
                      const isBusy = busyIds.has(f.id);
                      return (
                        <tr
                          key={f.id}
                          className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]"
                        >
                          <td className="p-3 align-top md:align-middle">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(f.id)}
                              onChange={() => toggleSelect(f.id)}
                              aria-label={`Select ${f.name}`}
                              className="mt-1 accent-indigo-600 cursor-pointer md:mt-0"
                            />
                          </td>
                          <td className="min-w-0 p-3 font-medium text-zinc-900 dark:text-zinc-100">
                            <div className="break-words">{f.name}</div>
                            <div className="mt-0.5 text-xs font-normal text-zinc-500 dark:text-zinc-400 md:hidden">
                              <span className="tabular-nums">{formatBytes(f.sizeBytes)}</span> ·{' '}
                              {f.storageAccountName}
                            </div>
                          </td>
                          <td className="hidden p-3 tabular-nums text-zinc-500 dark:text-zinc-400 md:table-cell">
                            {formatBytes(f.sizeBytes)}
                          </td>
                          <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                            {f.storageAccountName}
                          </td>
                          <td className="p-3 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={isBusy}
                                onClick={() => void restore(f)}
                              >
                                {!isBusy && <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                                Try Restore
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => setPurgeTarget(f)}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Remove
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        open={Boolean(purgeTarget)}
        title="Delete Forever"
        message={`Permanently delete "${purgeTarget?.name}" from Google Drive? This cannot be undone.`}
        confirmLabel="Delete Forever"
        danger
        onClose={() => setPurgeTarget(null)}
        onConfirm={async () => {
          if (!purgeTarget) return;
          setError('');
          try {
            await apiRequest(`/api/files/${purgeTarget.id}/permanent`, { method: 'DELETE' });
            toast.success(`Permanently deleted "${purgeTarget.name}".`);
            await load({ showSkeleton: false });
          } catch (err) {
            const message = err instanceof Error ? err.message : 'Permanent delete failed';
            setError(message);
            toast.error(message);
            throw err;
          }
        }}
      />

      <ConfirmModal
        open={Boolean(bulkDeleteIds)}
        title="Bulk Delete Forever"
        message={`Permanently delete ${bulkDeleteIds?.length ?? 0} file(s) from Google Drive? This cannot be undone.`}
        confirmLabel="Delete Forever"
        danger
        onClose={() => setBulkDeleteIds(null)}
        onConfirm={async () => {
          if (!bulkDeleteIds?.length) return;
          await runBulkPermanentDelete(bulkDeleteIds);
        }}
      />
    </div>
  );
}
