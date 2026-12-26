import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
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
import type { LucideIcon } from 'lucide-react';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { ConfirmModal, PromptModal } from '../components/Modal';
import { Alert, Badge, Button, EmptyState, PageHeader, TableSkeleton } from '../components/ui';
import { useToast } from '../context/ToastContext';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import { copyToClipboard } from '../lib/ui-helpers';

type SharedTab = 'with_me' | 'links' | 'invited';
type RowBusyAction = 'toggle' | 'regenerate' | 'revoke' | 'role' | 'leave';

interface FolderCrumb {
  id: string;
  name: string;
}

interface ShareRow {
  id: string;
  targetType: 'file' | 'folder';
  targetName: string;
  tokenPrefix: string;
  hasPassword: boolean;
  allowDownload: boolean;
  mode: 'view' | 'upload';
  maxFileSizeBytes: number | null;
  maxTotalBytes: number | null;
  uploadedTotalBytes: number;
  maxDownloads: number | null;
  accessCount: number;
  lastAccessedAt: string | null;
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
  const [tab, setTab] = useState<SharedTab>('with_me');
  const [loading, setLoading] = useState(true);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [sharedByMe, setSharedByMe] = useState<SharedByMeRow[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedWithMeRow[]>([]);
  const [browsingFolderId, setBrowsingFolderId] = useState<string | null>(null);
  const [folderTrail, setFolderTrail] = useState<FolderCrumb[]>([]);
  const [browsingLoading, setBrowsingLoading] = useState(false);
  const [browseData, setBrowseData] = useState<SharedBrowseData | null>(null);
  const [newToken, setNewToken] = useState<{ id: string; token: string; mode: 'view' | 'upload' } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyActions, setBusyActions] = useState<Record<string, RowBusyAction>>({});
  const [preview, setPreview] = useState<{
    id: string;
    name: string;
    mimeType: string;
    allowDownload: boolean;
  } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [revokeShareTarget, setRevokeShareTarget] = useState<ShareRow | null>(null);
  const [revokeInviteTarget, setRevokeInviteTarget] = useState<SharedByMeRow | null>(null);
  const [leaveTarget, setLeaveTarget] = useState<SharedWithMeRow | null>(null);
  const [error, setError] = useState('');

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<SharedTab, HTMLButtonElement | null>>({
    with_me: null,
    links: null,
    invited: null,
  });
  const browsingFolderIdRef = useRef<string | null>(null);
  const folderReqIdRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const { enqueueFiles } = useUploads();
  const { toast } = useToast();

  const setRowBusy = useCallback((id: string, action: RowBusyAction | null) => {
    setBusyActions((prev) => {
      if (action === null) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      return { ...prev, [id]: action };
    });
  }, []);

  const load = useCallback(async (options?: { showSkeleton?: boolean }) => {
    const showSkeleton = options?.showSkeleton ?? false;
    if (showSkeleton) setLoading(true);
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
    } finally {
      setLoading(false);
    }
  }, []);

  const loadFolder = useCallback(
    async (folderId: string, options?: { showSkeleton?: boolean }) => {
      const showSkeleton = options?.showSkeleton ?? true;
      const reqId = ++folderReqIdRef.current;
      if (showSkeleton) {
        setBrowsingLoading(true);
        setBrowseData(null);
      }
      setError('');
      try {
        const res = await apiRequest<SharedBrowseData>(
          `/api/shared/browse?folderId=${encodeURIComponent(folderId)}`,
        );
        if (folderReqIdRef.current !== reqId) return;
        setBrowseData(res);
      } catch (err) {
        if (folderReqIdRef.current !== reqId) return;
        const message = err instanceof Error ? err.message : 'Cannot browse shared folder';
        setError(message);
        toast.error(message);
      } finally {
        if (folderReqIdRef.current === reqId) {
          setBrowsingLoading(false);
        }
      }
    },
    [toast],
  );

  useEffect(() => {
    void load({ showSkeleton: true });
  }, [load]);

  useEffect(() => {
    browsingFolderIdRef.current = browsingFolderId;
    if (browsingFolderId) {
      void loadFolder(browsingFolderId, { showSkeleton: true });
    } else {
      folderReqIdRef.current += 1;
      setBrowsingLoading(false);
      setBrowseData(null);
    }
  }, [browsingFolderId, loadFolder]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const openRootSharedFolder = (item: SharedWithMeRow) => {
    if (!item.folderId) return;
    setFolderTrail([{ id: item.folderId, name: item.targetName }]);
    setBrowsingFolderId(item.folderId);
  };

  const openSubfolder = (sub: { id: string; name: string }) => {
    setFolderTrail((prev) => {
      const existingIdx = prev.findIndex((crumb) => crumb.id === sub.id);
      if (existingIdx !== -1) {
        return prev.slice(0, existingIdx + 1);
      }
      return [...prev, { id: sub.id, name: sub.name }];
    });
    setBrowsingFolderId(sub.id);
  };

  const resetFolderBrowse = () => {
    setFolderTrail([]);
    setBrowsingFolderId(null);
  };

  const jumpToCrumb = (index: number) => {
    const target = folderTrail[index];
    if (!target || target.id === browsingFolderId) return;
    setFolderTrail((prev) => prev.slice(0, index + 1));
    setBrowsingFolderId(target.id);
  };

  const handleCopyNewToken = async () => {
    if (!newToken) return;
    const url = `${window.location.origin}/${newToken.mode === 'upload' ? 'r' : 's'}/${newToken.token}`;
    const copied = await copyToClipboard(url);
    if (copied) {
      setCopiedId(newToken.id);
      toast.success('Share link copied to clipboard.');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500);
    } else {
      toast.error('Could not copy link. Please copy it manually.');
    }
  };

  const regenerateShare = async (share: ShareRow) => {
    setRowBusy(share.id, 'regenerate');
    setError('');
    try {
      const res = await apiRequest<{ token: string }>(`/api/shares/${share.id}/regenerate`, {
        method: 'POST',
      });
      setCopiedId((prev) => (prev === share.id ? null : prev));
      setNewToken({ id: share.id, token: res.token, mode: share.mode });
      toast.success(`New link generated for "${share.targetName}".`);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to regenerate share link';
      setError(message);
      toast.error(message);
    } finally {
      setRowBusy(share.id, null);
    }
  };

  const toggleShareActive = async (share: ShareRow) => {
    setRowBusy(share.id, 'toggle');
    setError('');
    const nextActive = !share.isActive;
    try {
      await apiRequest(`/api/shares/${share.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      toast.success(
        nextActive
          ? `Resumed link for "${share.targetName}".`
          : `Paused link for "${share.targetName}".`,
      );
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update share link';
      setError(message);
      toast.error(message);
    } finally {
      setRowBusy(share.id, null);
    }
  };

  const revokeShare = async (share: ShareRow) => {
    setRowBusy(share.id, 'revoke');
    setError('');
    try {
      await apiRequest(`/api/shares/${share.id}`, { method: 'DELETE' });
      setNewToken((prev) => (prev?.id === share.id ? null : prev));
      toast.success(`Revoked public link for "${share.targetName}".`);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to revoke share link';
      setError(message);
      toast.error(message);
      throw err;
    } finally {
      setRowBusy(share.id, null);
    }
  };

  const revokePermission = async (
    id: string,
    targetName: string,
    kind: 'invite' | 'leave',
  ) => {
    setRowBusy(id, kind === 'leave' ? 'leave' : 'revoke');
    setError('');
    try {
      await apiRequest(`/api/permissions/${id}`, { method: 'DELETE' });
      toast.success(
        kind === 'leave'
          ? `Left "${targetName}".`
          : `Revoked invitation for "${targetName}".`,
      );
      await load();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : kind === 'leave'
            ? 'Failed to leave shared item'
            : 'Failed to revoke invitation';
      setError(message);
      toast.error(message);
      throw err;
    } finally {
      setRowBusy(id, null);
    }
  };

  const toggleRole = async (row: SharedByMeRow) => {
    const nextRole = row.role === 'viewer' ? 'editor' : 'viewer';
    setRowBusy(row.id, 'role');
    setError('');
    try {
      await apiRequest(`/api/permissions/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      toast.success(
        `Changed ${row.granteeEmail} to ${nextRole === 'editor' ? 'Editor' : 'Viewer'}.`,
      );
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update role';
      setError(message);
      toast.error(message);
    } finally {
      setRowBusy(row.id, null);
    }
  };

  const tabs: Array<{ key: SharedTab; label: string; count: number; Icon: LucideIcon }> = [
    { key: 'with_me', label: 'Shared with Me', count: sharedWithMe.length, Icon: FolderOpen },
    { key: 'links', label: 'Public Links', count: shares.length, Icon: Link2 },
    { key: 'invited', label: 'Invited', count: sharedByMe.length, Icon: Users },
  ];

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextTab = tabs[nextIndex].key;
    setTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const visibleTrail: FolderCrumb[] =
    folderTrail.length > 0
      ? folderTrail
      : browseData
        ? [{ id: browseData.folder.id, name: browseData.folder.name }]
        : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Shared"
        description="Manage public links, embeds, and files shared with teammates."
      />

      <div
        role="tablist"
        aria-label="Sharing views"
        className="surface-muted grid w-full grid-cols-3 gap-1 rounded-xl p-1 sm:inline-flex sm:w-auto"
      >
        {tabs.map(({ key, label, count, Icon }, idx) => {
          const isSelected = tab === key;
          return (
            <button
              key={key}
              ref={(el) => {
                tabRefs.current[key] = el;
              }}
              id={`shared-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`shared-panel-${key}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setTab(key)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`inline-flex min-h-[40px] sm:min-h-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-center text-[11px] font-semibold leading-tight transition-colors cursor-pointer sm:px-3.5 sm:text-xs ${
                isSelected
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100'
              }`}
            >
              <Icon className="hidden h-3.5 w-3.5 shrink-0 sm:inline" aria-hidden="true" />
              <span>
                {label} <span className="tabular-nums">({count})</span>
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      {newToken && (
        <Alert
          tone="success"
          onDismiss={() => setNewToken(null)}
          action={
            <Button variant="secondary" size="sm" onClick={() => void handleCopyNewToken()}>
              {copiedId === newToken.id ? (
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedId === newToken.id ? 'Copied' : 'Copy Link'}
            </Button>
          }
        >
          <div className="space-y-1 text-xs">
            <div className="font-semibold">New link generated — copy it now:</div>
            <code className="block break-all font-mono">
              {`${window.location.origin}/${newToken.mode === 'upload' ? 'r' : 's'}/${newToken.token}`}
            </code>
          </div>
        </Alert>
      )}

      {tab === 'with_me' && (
        <div
          role="tabpanel"
          id="shared-panel-with_me"
          aria-labelledby="shared-tab-with_me"
          className="space-y-4"
        >
          {browsingFolderId ? (
            <div className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <nav aria-label="Shared folder path" className="min-w-0">
                    <ol className="flex flex-wrap items-center gap-1 text-sm">
                      <li>
                        <button
                          type="button"
                          onClick={resetFolderBrowse}
                          className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
                        >
                          Shared with Me
                        </button>
                      </li>
                      {visibleTrail.map((crumb, idx) => {
                        const isLast = idx === visibleTrail.length - 1;
                        return (
                          <li key={crumb.id} className="inline-flex min-w-0 items-center gap-1">
                            <ChevronRight
                              className="h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500"
                              aria-hidden="true"
                            />
                            {isLast ? (
                              <span
                                aria-current="page"
                                className="max-w-[200px] truncate font-semibold text-zinc-900 dark:text-zinc-100 sm:max-w-xs"
                              >
                                {crumb.name}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => jumpToCrumb(idx)}
                                className="max-w-[160px] truncate font-medium text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
                              >
                                {crumb.name}
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </nav>
                  {browseData && (
                    <Badge tone="indigo" className="capitalize">
                      {browseData.access.role}
                    </Badge>
                  )}
                </div>

                {browseData?.access.role === 'editor' && (
                  <div>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          const targetFolderId = browseData.folder.id;
                          enqueueFiles(e.target.files, {
                            folderId: targetFolderId,
                            onDone: () => {
                              if (browsingFolderIdRef.current === targetFolderId) {
                                void loadFolder(targetFolderId, { showSkeleton: false });
                              }
                            },
                          });
                          e.target.value = '';
                        }
                      }}
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      Upload to Shared Folder
                    </Button>
                  </div>
                )}
              </div>

              {browsingLoading ? (
                <TableSkeleton rows={4} cols={3} />
              ) : !browseData ? (
                <EmptyState
                  icon={FolderOpen}
                  title="Unable to load folder"
                  description="Return to Shared with Me or try loading this folder again."
                  action={
                    <>
                      <Button variant="secondary" size="sm" onClick={resetFolderBrowse}>
                        Back to Shared with Me
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() =>
                          void loadFolder(browsingFolderId, { showSkeleton: true })
                        }
                      >
                        Retry
                      </Button>
                    </>
                  }
                />
              ) : !browseData.folders.length && !browseData.files.length ? (
                <EmptyState
                  icon={FolderOpen}
                  title="Empty shared folder"
                  description={
                    browseData.access.role === 'editor'
                      ? 'Upload files to start collaborating in this folder.'
                      : 'No files or subfolders have been added yet.'
                  }
                />
              ) : (
                <div className="divide-y divide-zinc-200/70 dark:divide-white/5">
                  {browseData.folders.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => openSubfolder(sub)}
                      className="flex w-full items-center gap-2.5 py-2.5 text-left text-sm font-medium text-zinc-900 transition-colors hover:text-indigo-600 dark:text-zinc-100 dark:hover:text-indigo-400 cursor-pointer"
                    >
                      <Folder
                        className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
                        aria-hidden="true"
                      />
                      <span className="truncate">{sub.name}</span>
                    </button>
                  ))}
                  {browseData.files.map((f) => (
                    <div
                      key={f.id}
                      className="flex flex-col justify-between gap-2 py-2.5 text-sm sm:flex-row sm:items-center"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FileIcon
                          className="h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500"
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                          {f.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6 text-xs sm:pl-0">
                        <span className="tabular-nums text-zinc-500 dark:text-zinc-400">
                          {formatBytes(f.sizeBytes)}
                        </span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            setPreview({
                              id: f.id,
                              name: f.name,
                              mimeType: f.mimeType,
                              allowDownload: browseData.access.allowDownload,
                            })
                          }
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          View
                        </Button>
                        {browseData.access.allowDownload && (
                          <a
                            href={`/api/files/${f.id}/content?download=1`}
                            className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-cyan-700 transition-colors hover:bg-zinc-100 hover:text-cyan-800 dark:text-cyan-400 dark:hover:bg-white/10 dark:hover:text-cyan-300"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Download
                          </a>
                        )}
                        {browseData.access.role === 'editor' && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Rename ${f.name}`}
                            title={`Rename ${f.name}`}
                            onClick={() => setRenameTarget({ id: f.id, name: f.name })}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        {browseData.access.allowDelete && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete ${f.name}`}
                            title={`Delete ${f.name}`}
                            onClick={() => setDeleteTarget({ id: f.id, name: f.name })}
                            className="hover:bg-rose-500/10 hover:text-rose-600! dark:hover:text-rose-400!"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : loading ? (
            <TableSkeleton rows={5} cols={4} />
          ) : sharedWithMe.length === 0 ? (
            <EmptyState
              icon={FolderOpen}
              title="Nothing shared with you yet"
              description="Files and folders teammates share with your account will appear here."
            />
          ) : (
            <div className="surface-card overflow-x-auto rounded-2xl">
              <table className="w-full text-left text-sm">
                <thead className="table-head">
                  <tr>
                    <th className="p-3">Item</th>
                    <th className="hidden p-3 md:table-cell">Owner</th>
                    <th className="hidden p-3 md:table-cell">Role</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
                  {sharedWithMe.map((item) => {
                    const rowBusy = busyActions[item.id];
                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]"
                      >
                        <td className="min-w-0 p-3 font-medium">
                          {item.targetType === 'folder' && item.folderId ? (
                            <button
                              type="button"
                              onClick={() => openRootSharedFolder(item)}
                              className="inline-flex max-w-full items-center gap-2 text-left text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
                            >
                              <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span className="max-w-[160px] truncate sm:max-w-xs">
                                {item.targetName}
                              </span>
                            </button>
                          ) : (
                            <span className="inline-flex max-w-full items-center gap-2 text-zinc-900 dark:text-zinc-100">
                              <FileIcon
                                className="h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500"
                                aria-hidden="true"
                              />
                              <span className="max-w-[160px] truncate sm:max-w-xs">
                                {item.targetName}
                              </span>
                            </span>
                          )}
                          <div className="mt-0.5 max-w-[220px] truncate text-xs font-normal text-zinc-500 dark:text-zinc-400 md:hidden">
                            {item.ownerEmail} · <span className="capitalize">{item.role}</span>
                          </div>
                        </td>
                        <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                          {item.ownerEmail}
                        </td>
                        <td className="hidden p-3 md:table-cell">
                          <Badge tone={item.role === 'editor' ? 'indigo' : 'neutral'} className="capitalize">
                            {item.role}
                          </Badge>
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {item.fileId && (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={Boolean(rowBusy)}
                                onClick={() =>
                                  setPreview({
                                    id: item.fileId!,
                                    name: item.targetName,
                                    mimeType: item.fileMimeType || 'application/octet-stream',
                                    allowDownload: item.allowDownload,
                                  })
                                }
                              >
                                View
                              </Button>
                            )}
                            {item.fileId && item.allowDownload && (
                              <a
                                href={`/api/files/${item.fileId}/content?download=1`}
                                className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center rounded-lg px-2.5 text-xs font-semibold text-cyan-700 transition-colors hover:bg-zinc-100 hover:text-cyan-800 dark:text-cyan-400 dark:hover:bg-white/10 dark:hover:text-cyan-300"
                              >
                                Download
                              </a>
                            )}
                            <Button
                              variant="outline-danger"
                              size="sm"
                              loading={rowBusy === 'leave'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => setLeaveTarget(item)}
                            >
                              Leave
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'links' && (
        <div
          role="tabpanel"
          id="shared-panel-links"
          aria-labelledby="shared-tab-links"
        >
          {loading ? (
            <TableSkeleton rows={5} cols={6} />
          ) : shares.length === 0 ? (
            <EmptyState
              icon={Link2}
              title="No public share links yet"
              description="Share any file or folder from My Files to generate a public link or embed."
            />
          ) : (
            <div className="surface-card overflow-x-auto rounded-2xl">
              <table className="w-full text-left text-sm">
                <thead className="table-head">
                  <tr>
                    <th className="p-3">Target</th>
                    <th className="hidden p-3 md:table-cell">Token Prefix</th>
                    <th className="hidden p-3 md:table-cell">Security</th>
                    <th className="hidden p-3 lg:table-cell">Usage</th>
                    <th className="hidden p-3 sm:table-cell">Status</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
                  {shares.map((s) => {
                    const rowBusy = busyActions[s.id];
                    const isUpload = s.mode === 'upload';
                    const usageSummary = isUpload
                      ? `${formatBytes(s.uploadedTotalBytes)}${s.maxTotalBytes !== null ? ` / ${formatBytes(s.maxTotalBytes)}` : ''}`
                      : `${s.accessCount}${s.maxDownloads !== null ? ` / ${s.maxDownloads}` : ''} downloads`;
                    return (
                      <tr
                        key={s.id}
                        className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]"
                      >
                        <td className="min-w-0 p-3 font-medium">
                          <div className="flex flex-wrap items-center gap-1.5 break-words text-zinc-900 dark:text-zinc-100">
                            <span>{s.targetName}</span>
                            <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                              ({s.targetType})
                            </span>
                            <Badge tone={isUpload ? 'indigo' : 'neutral'}>
                              {isUpload ? 'Drop-Zone' : 'View'}
                            </Badge>
                          </div>
                          <div className="mt-0.5 text-xs font-normal text-zinc-500 dark:text-zinc-400 lg:hidden">
                            <span className="md:hidden">
                              <span className="font-mono">{s.tokenPrefix}...</span> ·{' '}
                              {s.hasPassword ? 'Password' : 'Open'} ·{' '}
                              {isUpload ? 'Upload only' : s.allowDownload ? 'Downloadable' : 'View only'} ·{' '}
                            </span>
                            <span>{usageSummary}</span>
                            {s.lastAccessedAt ? ` · Last used ${formatRelativeTime(s.lastAccessedAt)}` : ''}
                            <span className="sm:hidden"> · {s.isActive ? 'Active' : 'Paused'}</span>
                          </div>
                        </td>
                        <td className="hidden p-3 font-mono text-xs text-zinc-600 dark:text-zinc-300 md:table-cell">
                          {s.tokenPrefix}...
                        </td>
                        <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                          {s.hasPassword ? 'Password' : 'Open'} ·{' '}
                          {isUpload
                            ? `Upload only${s.maxFileSizeBytes !== null ? ` (max ${formatBytes(s.maxFileSizeBytes)})` : ''}`
                            : s.allowDownload
                              ? 'Downloadable'
                              : 'View only'}
                          {s.expiresAt ? ` · Expires ${formatRelativeTime(s.expiresAt)}` : ''}
                        </td>
                        <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 lg:table-cell">
                          <div className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                            {usageSummary}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            {s.lastAccessedAt
                              ? `Last used ${formatRelativeTime(s.lastAccessedAt)}`
                              : 'Never accessed'}
                          </div>
                        </td>
                        <td className="hidden p-3 sm:table-cell">
                          <Badge tone={s.isActive ? 'success' : 'neutral'} dot>
                            {s.isActive ? 'Active' : 'Paused'}
                          </Badge>
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={rowBusy === 'toggle'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => void toggleShareActive(s)}
                            >
                              {s.isActive ? 'Pause' : 'Resume'}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={rowBusy === 'regenerate'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => void regenerateShare(s)}
                            >
                              {rowBusy !== 'regenerate' && (
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              Regenerate
                            </Button>
                            <Button
                              variant="outline-danger"
                              size="sm"
                              loading={rowBusy === 'revoke'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => setRevokeShareTarget(s)}
                            >
                              Revoke
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'invited' && (
        <div
          role="tabpanel"
          id="shared-panel-invited"
          aria-labelledby="shared-tab-invited"
        >
          {loading ? (
            <TableSkeleton rows={5} cols={4} />
          ) : sharedByMe.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No invitations sent yet"
              description="Invite teammates from a file or folder's Share dialog to collaborate directly."
            />
          ) : (
            <div className="surface-card overflow-x-auto rounded-2xl">
              <table className="w-full text-left text-sm">
                <thead className="table-head">
                  <tr>
                    <th className="p-3">Item</th>
                    <th className="hidden p-3 md:table-cell">User</th>
                    <th className="hidden p-3 md:table-cell">Role</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
                  {sharedByMe.map((row) => {
                    const rowBusy = busyActions[row.id];
                    return (
                      <tr
                        key={row.id}
                        className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]"
                      >
                        <td className="min-w-0 p-3 font-medium">
                          <div className="break-words text-zinc-900 dark:text-zinc-100">
                            {row.targetName}{' '}
                            <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                              ({row.targetType})
                            </span>
                          </div>
                          <div className="mt-0.5 max-w-[220px] truncate text-xs font-normal text-zinc-500 dark:text-zinc-400 md:hidden">
                            {row.granteeEmail} · <span className="capitalize">{row.role}</span>
                          </div>
                        </td>
                        <td className="hidden p-3 text-xs text-zinc-500 dark:text-zinc-400 md:table-cell">
                          {row.granteeEmail}
                        </td>
                        <td className="hidden p-3 md:table-cell">
                          <Badge tone={row.role === 'editor' ? 'indigo' : 'neutral'} className="capitalize">
                            {row.role}
                          </Badge>
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={rowBusy === 'role'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => void toggleRole(row)}
                            >
                              Switch to {row.role === 'viewer' ? 'Editor' : 'Viewer'}
                            </Button>
                            <Button
                              variant="outline-danger"
                              size="sm"
                              loading={rowBusy === 'revoke'}
                              disabled={Boolean(rowBusy)}
                              onClick={() => setRevokeInviteTarget(row)}
                            >
                              Revoke
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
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
          try {
            await apiRequest(`/api/files/${renameTarget.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ name }),
            });
            toast.success(`Renamed to "${name}".`);
            if (browsingFolderId) {
              await loadFolder(browsingFolderId, { showSkeleton: false });
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to rename file';
            toast.error(message);
            throw err;
          }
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
          try {
            await apiRequest(`/api/files/${deleteTarget.id}`, { method: 'DELETE' });
            toast.success(`Moved "${deleteTarget.name}" to recycle bin.`);
            if (browsingFolderId) {
              await loadFolder(browsingFolderId, { showSkeleton: false });
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to move file to bin';
            toast.error(message);
            throw err;
          }
        }}
      />

      <ConfirmModal
        open={Boolean(revokeShareTarget)}
        title="Revoke Public Link"
        message={`Revoke the public link for "${revokeShareTarget?.targetName}"? Anyone using this link will immediately lose access.`}
        confirmLabel="Revoke Link"
        danger
        onClose={() => setRevokeShareTarget(null)}
        onConfirm={async () => {
          if (!revokeShareTarget) return;
          await revokeShare(revokeShareTarget);
        }}
      />

      <ConfirmModal
        open={Boolean(revokeInviteTarget)}
        title="Revoke Invitation"
        message={`Revoke ${revokeInviteTarget?.granteeEmail}'s access to "${revokeInviteTarget?.targetName}"?`}
        confirmLabel="Revoke Invite"
        danger
        onClose={() => setRevokeInviteTarget(null)}
        onConfirm={async () => {
          if (!revokeInviteTarget) return;
          await revokePermission(
            revokeInviteTarget.id,
            revokeInviteTarget.targetName,
            'invite',
          );
        }}
      />

      <ConfirmModal
        open={Boolean(leaveTarget)}
        title="Leave Shared Item"
        message={`Remove "${leaveTarget?.targetName}" from your shared items? You will lose access until invited again.`}
        confirmLabel="Leave"
        danger
        onClose={() => setLeaveTarget(null)}
        onConfirm={async () => {
          if (!leaveTarget) return;
          await revokePermission(leaveTarget.id, leaveTarget.targetName, 'leave');
        }}
      />
    </div>
  );
}
