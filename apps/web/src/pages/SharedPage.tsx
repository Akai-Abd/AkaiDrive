import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  Folder,
  FolderOpen,
  Link2,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { ConfirmModal, PromptModal } from '../components/Modal';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

interface ShareRow {
  id: string;
  targetType: 'file' | 'folder';
  targetName: string;
  tokenPrefix: string;
  hasPassword: boolean;
  allowDownload: boolean;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string;
}

interface SharedByMeRow {
  id: string;
  targetType: 'file' | 'folder';
  targetName: string;
  granteeName: string;
  granteeEmail: string;
  role: 'viewer' | 'editor';
  allowDownload: boolean;
  allowDelete: boolean;
}

interface SharedWithMeRow {
  id: string;
  targetType: 'file' | 'folder';
  fileId: string | null;
  folderId: string | null;
  targetName: string;
  fileMimeType: string | null;
  fileSizeBytes: number | null;
  ownerName: string;
  ownerEmail: string;
  role: 'viewer' | 'editor';
  allowDownload: boolean;
  allowDelete: boolean;
}

interface SharedBrowseData {
  folder: { id: string; name: string; parentId: string | null };
  access: { role: 'owner' | 'editor' | 'viewer'; allowDownload: boolean; allowDelete: boolean };
  folders: Array<{ id: string; name: string; parentId: string | null }>;
  files: Array<{ id: string; name: string; mimeType: string; sizeBytes: number }>;
}

export function SharedPage() {
  const [tab, setTab] = useState<'with_me' | 'links' | 'invited'>('with_me');
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [sharedByMe, setSharedByMe] = useState<SharedByMeRow[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedWithMeRow[]>([]);
  const [browsingFolderId, setBrowsingFolderId] = useState<string | null>(null);
  const [browseData, setBrowseData] = useState<SharedBrowseData | null>(null);
  const [newToken, setNewToken] = useState<{ id: string; token: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string; mimeType: string; allowDownload: boolean } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const { enqueueFiles } = useUploads();

  const load = useCallback(async () => {
    setError('');
    try {
      const [sh, perms] = await Promise.all([
        apiRequest<ShareRow[]>('/api/shares'),
        apiRequest<{ sharedByMe: SharedByMeRow[]; sharedWithMe: SharedWithMeRow[] }>('/api/permissions'),
      ]);
      setShares(sh);
      setSharedByMe(perms.sharedByMe);
      setSharedWithMe(perms.sharedWithMe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sharing data');
    }
  }, []);

  const loadFolder = useCallback(async (folderId: string) => {
    try {
      const res = await apiRequest<SharedBrowseData>(
        `/api/shared/browse?folderId=${encodeURIComponent(folderId)}`,
      );
      setBrowseData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot browse shared folder');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (browsingFolderId) void loadFolder(browsingFolderId);
    else setBrowseData(null);
  }, [browsingFolderId, loadFolder]);

  const regenerateShare = async (id: string) => {
    const res = await apiRequest<{ token: string }>(`/api/shares/${id}/regenerate`, { method: 'POST' });
    setNewToken({ id, token: res.token });
    await load();
  };

  const toggleShareActive = async (s: ShareRow) => {
    await apiRequest(`/api/shares/${s.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !s.isActive }),
    });
    await load();
  };

  const revokeShare = async (id: string) => {
    await apiRequest(`/api/shares/${id}`, { method: 'DELETE' });
    await load();
  };

  const revokePermission = async (id: string) => {
    await apiRequest(`/api/permissions/${id}`, { method: 'DELETE' });
    await load();
  };

  const toggleRole = async (row: SharedByMeRow) => {
    const nextRole = row.role === 'viewer' ? 'editor' : 'viewer';
    await apiRequest(`/api/permissions/${row.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ role: nextRole }),
    });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">Sharing & Collaboration</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Manage public links, embeds, and files shared with teammates.
          </p>
        </div>

        <div className="w-full sm:w-auto grid grid-cols-3 sm:flex gap-1 p-1 rounded-xl glass-panel text-[11px] sm:text-xs font-semibold">
          <button
            type="button"
            onClick={() => setTab('with_me')}
            className={`justify-center text-center leading-tight px-1.5 sm:px-3 py-2 rounded-lg flex items-center gap-1 sm:gap-1.5 ${
              tab === 'with_me' ? 'bg-indigo-600 text-white' : 'text-slate-500'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0 hidden sm:inline" /> Shared with Me ({sharedWithMe.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('links')}
            className={`justify-center text-center leading-tight px-1.5 sm:px-3 py-2 rounded-lg flex items-center gap-1 sm:gap-1.5 ${
              tab === 'links' ? 'bg-indigo-600 text-white' : 'text-slate-500'
            }`}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0 hidden sm:inline" /> Public Links ({shares.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('invited')}
            className={`justify-center text-center leading-tight px-1.5 sm:px-3 py-2 rounded-lg flex items-center gap-1 sm:gap-1.5 ${
              tab === 'invited' ? 'bg-indigo-600 text-white' : 'text-slate-500'
            }`}
          >
            <Users className="w-3.5 h-3.5 shrink-0 hidden sm:inline" /> Invited ({sharedByMe.length})
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      {newToken && (
        <div className="p-4 rounded-2xl glass-panel border border-emerald-500/40 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <div className="font-bold text-emerald-500">New link generated — copy it now:</div>
            <code className="font-mono break-all">{`${window.location.origin}/s/${newToken.token}`}</code>
          </div>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(`${window.location.origin}/s/${newToken.token}`);
              setCopiedId(newToken.id);
              setTimeout(() => setCopiedId(null), 1500);
            }}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1"
          >
            {copiedId === newToken.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            Copy Link
          </button>
        </div>
      )}

      {tab === 'with_me' && (
        <div className="space-y-4">
          {browseData ? (
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => setBrowsingFolderId(null)}
                    className="font-bold text-indigo-500 hover:underline"
                  >
                    Shared with Me
                  </button>
                  <span>/</span>
                  <span className="font-semibold">{browseData.folder.name}</span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] bg-indigo-500/15 text-indigo-500 capitalize">
                    {browseData.access.role}
                  </span>
                </div>

                {browseData.access.role === 'editor' && (
                  <div>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          enqueueFiles(e.target.files, {
                            folderId: browseData.folder.id,
                            onDone: () => void loadFolder(browseData.folder.id),
                          });
                          e.target.value = '';
                        }
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => uploadInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold"
                    >
                      <Upload className="w-3.5 h-3.5" /> Upload to Shared Folder
                    </button>
                  </div>
                )}
              </div>

              <div className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                {browseData.folders.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setBrowsingFolderId(sub.id)}
                    className="w-full py-2.5 flex items-center gap-2.5 text-sm font-medium hover:text-indigo-500 text-left"
                  >
                    <Folder className="w-4 h-4 text-indigo-500" />
                    <span>{sub.name}</span>
                  </button>
                ))}
                {browseData.files.map((f) => (
                  <div key={f.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate font-medium">{f.name}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs pl-6 sm:pl-0">
                      <span className="text-slate-500">{formatBytes(f.sizeBytes)}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setPreview({
                            id: f.id,
                            name: f.name,
                            mimeType: f.mimeType,
                            allowDownload: browseData.access.allowDownload,
                          })
                        }
                        className="text-indigo-500 hover:underline inline-flex items-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" /> View
                      </button>
                      {browseData.access.allowDownload && (
                        <a
                          href={`/api/files/${f.id}/content?download=1`}
                          className="text-cyan-500 hover:underline inline-flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" /> Download
                        </a>
                      )}
                      {browseData.access.role === 'editor' && (
                        <button
                          type="button"
                          onClick={() => setRenameTarget({ id: f.id, name: f.name })}
                          className="text-slate-500 hover:text-indigo-500"
                          title="Rename"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {browseData.access.allowDelete && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ id: f.id, name: f.name })}
                          className="text-slate-500 hover:text-rose-500"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {!browseData.folders.length && !browseData.files.length && (
                  <p className="py-6 text-center text-sm text-slate-500">Empty shared folder.</p>
                )}
              </div>
            </div>
          ) : sharedWithMe.length === 0 ? (
            <div className="p-10 rounded-2xl glass-panel border-dashed text-center text-sm text-slate-500">
              Nobody has shared files or folders with you yet.
            </div>
          ) : (
            <div className="rounded-2xl glass-panel overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="p-3">Item</th>
                    <th className="hidden md:table-cell p-3">Owner</th>
                    <th className="hidden md:table-cell p-3">Role</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                  {sharedWithMe.map((item) => (
                    <tr key={item.id}>
                      <td className="p-3 font-medium min-w-0">
                        {item.targetType === 'folder' && item.folderId ? (
                          <button
                            type="button"
                            onClick={() => setBrowsingFolderId(item.folderId)}
                            className="inline-flex items-center gap-2 text-indigo-500 hover:underline text-left max-w-full"
                          >
                            <Folder className="w-4 h-4 shrink-0" />{' '}
                            <span className="truncate max-w-[160px] sm:max-w-xs">{item.targetName}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-2 max-w-full">
                            <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />{' '}
                            <span className="truncate max-w-[160px] sm:max-w-xs">{item.targetName}</span>
                          </span>
                        )}
                        <div className="md:hidden text-xs text-slate-500 mt-0.5 truncate max-w-[200px]">
                          {item.ownerEmail} · <span className="capitalize">{item.role}</span>
                        </div>
                      </td>
                      <td className="hidden md:table-cell p-3 text-xs text-slate-500">{item.ownerEmail}</td>
                      <td className="hidden md:table-cell p-3 text-xs capitalize">{item.role}</td>
                      <td className="p-3 text-right text-xs">
                        <div className="inline-flex flex-wrap justify-end gap-2.5">
                          {item.fileId && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreview({
                                  id: item.fileId!,
                                  name: item.targetName,
                                  mimeType: item.fileMimeType || 'application/octet-stream',
                                  allowDownload: item.allowDownload,
                                })
                              }
                              className="text-indigo-500 hover:underline"
                            >
                              View
                            </button>
                          )}
                          {item.fileId && item.allowDownload && (
                            <a
                              href={`/api/files/${item.fileId}/content?download=1`}
                              className="text-cyan-500 hover:underline"
                            >
                              Download
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => void revokePermission(item.id)}
                            className="text-rose-500 hover:underline"
                          >
                            Leave
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'links' && (
        <div className="rounded-2xl glass-panel overflow-x-auto">
          {shares.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No public share links yet. Share any file or folder from My Files.
            </div>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
                <tr>
                  <th className="p-3">Target</th>
                  <th className="hidden md:table-cell p-3">Token Prefix</th>
                  <th className="hidden md:table-cell p-3">Security</th>
                  <th className="hidden sm:table-cell p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                {shares.map((s) => (
                  <tr key={s.id}>
                    <td className="p-3 font-medium min-w-0">
                      <div className="break-words">
                        {s.targetName}{' '}
                        <span className="text-xs text-slate-400">({s.targetType})</span>
                      </div>
                      <div className="md:hidden text-xs text-slate-500 mt-0.5">
                        <span className="font-mono">{s.tokenPrefix}...</span> ·{' '}
                        {s.hasPassword ? 'Password' : 'Open'} ·{' '}
                        {s.allowDownload ? 'Downloadable' : 'View only'}
                        <span className="sm:hidden"> · {s.isActive ? 'Active' : 'Paused'}</span>
                      </div>
                    </td>
                    <td className="hidden md:table-cell p-3 font-mono text-xs">{s.tokenPrefix}...</td>
                    <td className="hidden md:table-cell p-3 text-xs text-slate-500">
                      {s.hasPassword ? 'Password' : 'Open'} ·{' '}
                      {s.allowDownload ? 'Downloadable' : 'View only'}
                      {s.expiresAt ? ` · Expires ${formatRelativeTime(s.expiresAt)}` : ''}
                    </td>
                    <td className="hidden sm:table-cell p-3 text-xs">
                      <span
                        className={`px-2 py-0.5 rounded-full ${
                          s.isActive
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-slate-500/15 text-slate-400'
                        }`}
                      >
                        {s.isActive ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="p-3 text-right text-xs">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void toggleShareActive(s)}
                          className="text-slate-500 hover:underline"
                        >
                          {s.isActive ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void regenerateShare(s.id)}
                          className="text-indigo-500 hover:underline inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" /> Regenerate
                        </button>
                        <button
                          type="button"
                          onClick={() => void revokeShare(s.id)}
                          className="text-rose-500 hover:underline"
                        >
                          Revoke
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'invited' && (
        <div className="rounded-2xl glass-panel overflow-x-auto">
          {sharedByMe.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No private user invitations sent yet.
            </div>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
                <tr>
                  <th className="p-3">Item</th>
                  <th className="hidden md:table-cell p-3">User</th>
                  <th className="hidden md:table-cell p-3">Role</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
                {sharedByMe.map((row) => (
                  <tr key={row.id}>
                    <td className="p-3 font-medium min-w-0">
                      <div className="break-words">
                        {row.targetName}{' '}
                        <span className="text-xs text-slate-400">({row.targetType})</span>
                      </div>
                      <div className="md:hidden text-xs text-slate-500 mt-0.5 truncate max-w-[200px]">
                        {row.granteeEmail} · <span className="capitalize">{row.role}</span>
                      </div>
                    </td>
                    <td className="hidden md:table-cell p-3 text-xs text-slate-500">{row.granteeEmail}</td>
                    <td className="hidden md:table-cell p-3 text-xs capitalize">{row.role}</td>
                    <td className="p-3 text-right text-xs">
                      <div className="inline-flex flex-wrap justify-end gap-2.5">
                        <button
                          type="button"
                          onClick={() => void toggleRole(row)}
                          className="text-indigo-500 hover:underline"
                        >
                          Switch to {row.role === 'viewer' ? 'Editor' : 'Viewer'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void revokePermission(row.id)}
                          className="text-rose-500 hover:underline"
                        >
                          Revoke
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <FilePreviewModal
        file={preview}
        contentUrl={preview ? `/api/files/${preview.id}/content` : ''}
        downloadUrl={preview ? `/api/files/${preview.id}/content?download=1` : undefined}
        allowDownload={preview?.allowDownload ?? false}
        onClose={() => setPreview(null)}
      />

      <PromptModal
        open={Boolean(renameTarget)}
        title="Rename Shared File"
        label="New file name"
        initialValue={renameTarget?.name ?? ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={async (name) => {
          if (!renameTarget) return;
          await apiRequest(`/api/files/${renameTarget.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ name }),
          });
          if (browsingFolderId) await loadFolder(browsingFolderId);
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Move File to Recycle Bin"
        message={`Move "${deleteTarget?.name}" to the owner's recycle bin?`}
        confirmLabel="Move to Bin"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await apiRequest(`/api/files/${deleteTarget.id}`, { method: 'DELETE' });
          if (browsingFolderId) await loadFolder(browsingFolderId);
        }}
      />
    </div>
  );
}
