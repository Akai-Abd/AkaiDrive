import React, { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/Modal';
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
  const [error, setError] = useState('');
  const [purgeTarget, setPurgeTarget] = useState<TrashedFile | null>(null);
  const [bulkDeleteIds, setBulkDeleteIds] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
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
    void load();
  }, [load]);

  const restore = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/files/${id}/restore`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed');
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
  const allSelected = allListedIds.length > 0 && allListedIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allListedIds));
    }
  };

  const runBulkPermanentDelete = async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 200) {
      await apiRequest('/api/files/bulk', {
        method: 'POST',
        body: JSON.stringify({
          action: 'permanent_delete',
          fileIds: ids.slice(i, i + 200),
        }),
      });
    }
    await load();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">Recycle Bin</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Deleted files remain recoverable until their configured retention period expires.
          </p>
        </div>

        {allListedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => setBulkDeleteIds(Array.from(selectedIds))}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold shadow-lg shadow-rose-500/25"
              >
                <Trash2 className="w-4 h-4" /> Delete Selected Forever ({selectedIds.size})
              </button>
            )}
            <button
              type="button"
              onClick={() => setBulkDeleteIds(allListedIds)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 text-sm font-semibold"
            >
              <Trash2 className="w-4 h-4" /> Empty Bin ({allListedIds.length})
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-40 rounded-2xl glass-panel animate-pulse" />
      ) : files.length === 0 && missingFiles.length === 0 ? (
        <div className="p-10 rounded-2xl glass-panel border-dashed text-center text-sm text-slate-500">
          Recycle bin is empty.
        </div>
      ) : (
        <div className="space-y-6">
          {files.length > 0 && (
            <div className="rounded-2xl glass-panel overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="p-3 w-8">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        aria-label="Select all trashed files"
                        className="accent-indigo-600"
                      />
                    </th>
                    <th className="p-3">File</th>
                    <th className="hidden md:table-cell p-3">Size</th>
                    <th className="hidden md:table-cell p-3">Drive Account</th>
                    <th className="hidden md:table-cell p-3">Deleted</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                  {files.map((f) => (
                    <tr key={f.id}>
                      <td className="p-3 align-top md:align-middle">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(f.id)}
                          onChange={() => toggleSelect(f.id)}
                          className="accent-indigo-600 mt-1 md:mt-0"
                        />
                      </td>
                      <td className="p-3 font-medium min-w-0">
                        <div className="break-words">{f.name}</div>
                        <div className="md:hidden text-xs text-slate-500 mt-0.5">
                          {formatBytes(f.sizeBytes)} · {f.storageAccountName} · {formatRelativeTime(f.deletedAt)}
                        </div>
                      </td>
                      <td className="hidden md:table-cell p-3 text-slate-500">{formatBytes(f.sizeBytes)}</td>
                      <td className="hidden md:table-cell p-3 text-slate-500 text-xs">{f.storageAccountName}</td>
                      <td className="hidden md:table-cell p-3 text-slate-500 text-xs">{formatRelativeTime(f.deletedAt)}</td>
                      <td className="p-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void restore(f.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs hover:bg-slate-500/10"
                          >
                            <RotateCcw className="w-3.5 h-3.5" /> Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => setPurgeTarget(f)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete Forever
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {missingFiles.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-bold text-amber-500">
                Marked Unavailable / Missing ({missingFiles.length})
              </h2>
              <div className="rounded-2xl glass-panel overflow-x-auto border border-amber-400/30">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="p-3 w-8"></th>
                      <th className="p-3">File</th>
                      <th className="hidden md:table-cell p-3">Size</th>
                      <th className="hidden md:table-cell p-3">Drive Account</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                    {missingFiles.map((f) => (
                      <tr key={f.id}>
                        <td className="p-3 align-top md:align-middle">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(f.id)}
                            onChange={() => toggleSelect(f.id)}
                            className="accent-indigo-600 mt-1 md:mt-0"
                          />
                        </td>
                        <td className="p-3 font-medium min-w-0">
                          <div className="break-words">{f.name}</div>
                          <div className="md:hidden text-xs text-slate-500 mt-0.5">
                            {formatBytes(f.sizeBytes)} · {f.storageAccountName}
                          </div>
                        </td>
                        <td className="hidden md:table-cell p-3 text-slate-500">{formatBytes(f.sizeBytes)}</td>
                        <td className="hidden md:table-cell p-3 text-slate-500 text-xs">{f.storageAccountName}</td>
                        <td className="p-3 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void restore(f.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg border border-indigo-400/50 text-indigo-500 text-xs hover:bg-indigo-500/10"
                            >
                              <RotateCcw className="w-3.5 h-3.5" /> Try Restore
                            </button>
                            <button
                              type="button"
                              onClick={() => setPurgeTarget(f)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
                            >
                              <Trash2 className="w-3.5 h-3.5" /> Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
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
          await apiRequest(`/api/files/${purgeTarget.id}/permanent`, { method: 'DELETE' });
          await load();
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
