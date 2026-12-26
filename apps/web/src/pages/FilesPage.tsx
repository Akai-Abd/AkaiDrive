import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  Grid,
  List,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { ConfirmModal, Modal, PromptModal } from '../components/Modal';
import { ShareModal } from '../components/ShareModal';
import {
  Alert,
  Badge,
  Button,
  CardGridSkeleton,
  DropdownMenu,
  EmptyState,
  SkeletonBlock,
  TableSkeleton,
} from '../components/ui';
import type { DropdownMenuItem } from '../components/ui';
import { useToast } from '../context/ToastContext';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import { buildFolderPathOptions } from '../lib/ui-helpers';

interface FolderItem {
  id: string;
  parentId: string | null;
  name: string;
  color: string | null;
}

interface FileItem {
  id: string;
  folderId: string | null;
  storageAccountId: string;
  storageAccountName: string;
  provider: string;
  name: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  status: 'active' | 'trashed' | 'missing' | 'conflict';
  createdAt: string;
  updatedAt: string;
}

interface StorageOption {
  id: string;
  displayName: string;
  status: string;
  isEnabled: boolean;
}

interface MigrationJobProgress {
  id: string;
  fileId: string;
  fileName?: string;
  sourceAccountId: string;
  destinationAccountId: string;
  status: 'queued' | 'copying' | 'verifying' | 'completed' | 'failed' | 'cancelled';
  bytesCopied: number;
  totalBytes: number;
  errorMessage?: string | null;
}

interface DuplicateFileEntry {
  id: string;
  name: string;
  folderId: string | null;
  storageAccountId: string;
  storageAccountName: string;
  createdAt: string;
}

interface DuplicateGroupItem {
  checksum: string;
  sizeBytes: number;
  reclaimableBytes: number;
  files: DuplicateFileEntry[];
}

interface DuplicateScanResponse {
  groups: DuplicateGroupItem[];
  totalReclaimableBytes: number;
  duplicateFilesCount: number;
}

function getFileVisual(mimeType: string, extension: string) {
  const mime = mimeType.toLowerCase();
  const ext = extension.toLowerCase();
  if (mime.startsWith('image/')) {
    return { Icon: FileImage, iconClass: 'text-emerald-500', boxClass: 'bg-emerald-500/10 border-emerald-500/20' };
  }
  if (mime.startsWith('video/')) {
    return { Icon: FileVideo, iconClass: 'text-violet-500', boxClass: 'bg-violet-500/10 border-violet-500/20' };
  }
  if (mime.startsWith('audio/')) {
    return { Icon: FileAudio, iconClass: 'text-amber-500', boxClass: 'bg-amber-500/10 border-amber-500/20' };
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return { Icon: FileText, iconClass: 'text-rose-500', boxClass: 'bg-rose-500/10 border-rose-500/20' };
  }
  if (mime.includes('spreadsheet') || mime.includes('csv') || ['csv', 'xlsx', 'xls'].includes(ext)) {
    return { Icon: FileSpreadsheet, iconClass: 'text-teal-500', boxClass: 'bg-teal-500/10 border-teal-500/20' };
  }
  if (mime.includes('zip') || mime.includes('archive') || mime.includes('compressed') || ['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return { Icon: FileArchive, iconClass: 'text-orange-500', boxClass: 'bg-orange-500/10 border-orange-500/20' };
  }
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('javascript') || ['ts', 'tsx', 'js', 'jsx', 'py', 'md', 'json', 'yml', 'yaml'].includes(ext)) {
    return { Icon: FileCode2, iconClass: 'text-cyan-500', boxClass: 'bg-cyan-500/10 border-cyan-500/20' };
  }
  return { Icon: FileIcon, iconClass: 'text-indigo-500', boxClass: 'bg-indigo-500/10 border-indigo-500/20' };
}

function hasDraggedFiles(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}

interface DroppedEntryFile {
  file: File;
  dirPath: string;
}

function readAllDirectoryEntries(entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = entry.createReader();
  return new Promise((resolve, reject) => {
    const collected: FileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(collected);
            return;
          }
          collected.push(...batch);
          readBatch();
        },
        (err) => reject(err),
      );
    };
    readBatch();
  });
}

async function readEntryFiles(
  entry: FileSystemEntry,
  parentPath = '',
): Promise<DroppedEntryFile[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    return [{ file, dirPath: parentPath }];
  }
  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const nextPath = parentPath ? `${parentPath}/${dirEntry.name}` : dirEntry.name;
    const children = await readAllDirectoryEntries(dirEntry);
    const out: DroppedEntryFile[] = [];
    for (const child of children) {
      const nested = await readEntryFiles(child, nextPath);
      out.push(...nested);
    }
    return out;
  }
  return [];
}

export function FilesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = (searchParams.get('q') ?? '').trim();
  const prevUrlQueryRef = useRef(urlQuery);

  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [allFolders, setAllFolders] = useState<FolderItem[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [accounts, setAccounts] = useState<StorageOption[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('grid');
  const [searchInput, setSearchInput] = useState(urlQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(urlQuery);
  const [typeFilter, setTypeFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [totalFiles, setTotalFiles] = useState(0);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const pageSize = 50;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [manualAccountId, setManualAccountId] = useState<string>('');
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);

  // Duplicates advisor
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [duplicateData, setDuplicateData] = useState<DuplicateScanResponse | null>(null);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [duplicatesError, setDuplicatesError] = useState('');
  const [keepCopyByGroup, setKeepCopyByGroup] = useState<Record<string, string>>({});

  // Modals
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    type: 'file' | 'folder' | 'bulk' | 'duplicates';
    id?: string;
    name: string;
    fileIds?: string[];
  } | null>(null);
  const [moveTargetIds, setMoveTargetIds] = useState<string[] | null>(null);
  const [moveDestFolderId, setMoveDestFolderId] = useState<string>('');
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState('');
  const [migrateTargets, setMigrateTargets] = useState<Array<{
    id: string;
    name: string;
    storageAccountId: string;
  }> | null>(null);
  const [migrateDestAccountId, setMigrateDestAccountId] = useState('');
  const [migrateDeleteSource, setMigrateDeleteSource] = useState(true);
  const [migrateBusy, setMigrateBusy] = useState(false);
  const [migrateError, setMigrateError] = useState('');
  const [migrateJobs, setMigrateJobs] = useState<MigrationJobProgress[]>([]);
  const [shareTarget, setShareTarget] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [folderUploadBusy, setFolderUploadBusy] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const migrateAbortRef = useRef(false);
  const loadFilesSeqRef = useRef(0);

  const filterPanelId = useId();
  const typeFilterId = useId();
  const accountFilterId = useId();
  const sortSelectId = useId();
  const uploadDestId = useId();
  const moveSelectId = useId();
  const migrateDestSelectId = useId();

  const { enqueueFiles } = useUploads();
  const { toast } = useToast();

  // Sync URL ?q= changes (e.g. from CommandPalette) while already on /files
  useEffect(() => {
    if (urlQuery !== prevUrlQueryRef.current) {
      prevUrlQueryRef.current = urlQuery;
      setSearchInput(urlQuery);
      setDebouncedQuery(urlQuery);
      setPage(1);
    }
  }, [urlQuery]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedQuery]);

  const loadMeta = useCallback(async () => {
    try {
      const [tree, accs] = await Promise.all([
        apiRequest<FolderItem[]>('/api/folders/tree'),
        apiRequest<StorageOption[]>('/api/storage-accounts'),
      ]);
      setAllFolders(tree);
      setAccounts(accs);
    } catch (err) {
      setError((prev) => prev || (err instanceof Error ? err.message : 'Failed to load folders or Drives'));
    }
  }, []);

  const loadFiles = useCallback(async () => {
    const seq = ++loadFilesSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (currentFolderId) params.set('folderId', currentFolderId);
      if (debouncedQuery) params.set('q', debouncedQuery);
      if (typeFilter) params.set('type', typeFilter);
      if (accountFilter) params.set('storageAccountId', accountFilter);
      params.set('sort', sortBy);
      params.set('order', sortOrder);
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));

      const res = await apiRequest<{
        folders: FolderItem[];
        files: FileItem[];
        pagination: { page: number; pageSize: number; total: number };
      }>(`/api/files?${params.toString()}`);

      if (seq !== loadFilesSeqRef.current) return;
      setFolders(res.folders);
      setFiles(res.files);
      setTotalFiles(res.pagination.total);
      setSelectedIds(new Set());
    } catch (err) {
      if (seq !== loadFilesSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load files');
    } finally {
      if (seq === loadFilesSeqRef.current) {
        setLoading(false);
      }
    }
  }, [currentFolderId, debouncedQuery, typeFilter, accountFilter, sortBy, sortOrder, page]);

  const loadDuplicates = useCallback(async (surfaceError = false) => {
    setDuplicatesLoading(true);
    if (surfaceError) setDuplicatesError('');
    try {
      const res = await apiRequest<DuplicateScanResponse>('/api/files/duplicates');
      setDuplicateData(res);
      setDuplicatesError('');
    } catch (err) {
      if (surfaceError) {
        setDuplicatesError(err instanceof Error ? err.message : 'Failed to load duplicate files');
      }
    } finally {
      setDuplicatesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    void loadDuplicates(false);
  }, [loadDuplicates]);

  useEffect(() => {
    return () => {
      migrateAbortRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!migrateBusy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [migrateBusy]);

  // Clipboard paste-to-upload support
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('[role="dialog"]')))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) {
        return;
      }
      const pasted = e.clipboardData?.files;
      if (pasted && pasted.length > 0) {
        enqueueFiles(pasted, {
          folderId: currentFolderId,
          storageAccountId: manualAccountId || null,
          onDone: () => {
            void loadFiles();
            void loadDuplicates(showDuplicates);
          },
        });
        toast.success(
          `Queued ${pasted.length} pasted file${pasted.length === 1 ? '' : 's'} for upload`,
        );
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enqueueFiles, currentFolderId, manualAccountId, loadFiles, loadDuplicates, showDuplicates, toast]);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadMeta(), loadFiles(), loadDuplicates(showDuplicates)]);
  }, [loadMeta, loadFiles, loadDuplicates, showDuplicates]);

  const toggleDuplicatesView = () => {
    setShowDuplicates((prev) => {
      const next = !prev;
      if (next) void loadDuplicates(true);
      return next;
    });
  };

  const folderPathOptions = useMemo(() => buildFolderPathOptions(allFolders), [allFolders]);

  const breadcrumbs: FolderItem[] = [];
  let cursor = currentFolderId;
  while (cursor) {
    const found = allFolders.find((f) => f.id === cursor);
    if (!found) break;
    breadcrumbs.unshift(found);
    cursor = found.parentId;
  }

  const allPageSelected = files.length > 0 && files.every((file) => selectedIds.has(file.id));
  const somePageSelected = !allPageSelected && files.some((file) => selectedIds.has(file.id));

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = somePageSelected;
    }
  }, [somePageSelected, viewMode, loading, files.length]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    setSelectedIds((prev) => {
      const isAllSelected = files.length > 0 && files.every((file) => prev.has(file.id));
      const next = new Set(prev);
      if (isAllSelected) {
        for (const file of files) next.delete(file.id);
      } else {
        for (const file of files) next.add(file.id);
      }
      return next;
    });
  };

  const openMoveModal = (ids: string[], initialFolderId: string) => {
    setMoveError('');
    setMoveDestFolderId(initialFolderId);
    setMoveTargetIds(ids);
  };

  const closeMoveModal = () => {
    if (moveBusy) return;
    setMoveTargetIds(null);
    setMoveError('');
  };

  const handleMoveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!moveTargetIds?.length) return;
    setMoveBusy(true);
    setMoveError('');
    try {
      const count = moveTargetIds.length;
      await apiRequest('/api/files/bulk', {
        method: 'POST',
        body: JSON.stringify({
          action: 'move',
          fileIds: moveTargetIds,
          folderId: moveDestFolderId || null,
        }),
      });
      setMoveTargetIds(null);
      toast.success(`Moved ${count} file${count === 1 ? '' : 's'}`);
      await loadFiles();
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'Failed to move files');
    } finally {
      setMoveBusy(false);
    }
  };

  const openMigrateModal = (targets: Array<{ id: string; name: string; storageAccountId: string }>) => {
    migrateAbortRef.current = false;
    setMigrateError('');
    setMigrateJobs([]);
    setMigrateDeleteSource(true);
    setMigrateDestAccountId('');
    setMigrateTargets(targets);
  };

  const closeMigrateModal = () => {
    if (migrateBusy) return;
    setMigrateTargets(null);
    setMigrateJobs([]);
    setMigrateError('');
  };

  const handleCancelMigration = async () => {
    migrateAbortRef.current = true;
    const pending = migrateJobs.filter((j) => j.status === 'queued' || j.status === 'copying');
    for (const job of pending) {
      try {
        await apiRequest(`/api/migrations/${job.id}/cancel`, { method: 'POST' });
      } catch {
        // Best-effort cancellation
      }
    }
  };

  const handleMigrateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!migrateTargets?.length || migrateBusy) return;
    migrateAbortRef.current = false;
    setMigrateBusy(true);
    setMigrateError('');
    setMigrateJobs([]);

    try {
      const nameById = new Map(migrateTargets.map((f) => [f.id, f.name]));
      const created = await apiRequest<MigrationJobProgress[]>('/api/migrations', {
        method: 'POST',
        body: JSON.stringify({
          fileIds: migrateTargets.map((f) => f.id),
          destinationAccountId: migrateDestAccountId || null,
          deleteSourceAfterVerify: migrateDeleteSource,
        }),
      });

      if (created.length === 0) {
        toast.info('Selected files already have active migration jobs.');
        setMigrateTargets(null);
        return;
      }

      const working = created.map((j) => ({ ...j, fileName: nameById.get(j.fileId) ?? 'File' }));
      setMigrateJobs(working);

      let completedCount = 0;
      let failedCount = 0;

      for (let i = 0; i < working.length; i++) {
        if (migrateAbortRef.current) break;
        let current = working[i];
        while (current.status === 'queued' || current.status === 'copying') {
          if (migrateAbortRef.current) break;
          const updated = await apiRequest<MigrationJobProgress>(`/api/migrations/${current.id}/step`, {
            method: 'POST',
          });
          current = { ...updated, fileName: current.fileName };
          working[i] = current;
          setMigrateJobs([...working]);
          if (migrateAbortRef.current && (current.status === 'queued' || current.status === 'copying')) {
            try {
              await apiRequest(`/api/migrations/${current.id}/cancel`, { method: 'POST' });
              current = { ...current, status: 'cancelled' };
              working[i] = current;
              setMigrateJobs([...working]);
            } catch {
              // Best-effort cancellation after active step settled
            }
            break;
          }
        }
        if (current.status === 'completed') completedCount += 1;
        else if (current.status === 'failed') failedCount += 1;
      }

      if (migrateAbortRef.current) {
        for (let i = 0; i < working.length; i++) {
          if (working[i].status === 'queued' || working[i].status === 'copying') {
            try {
              await apiRequest(`/api/migrations/${working[i].id}/cancel`, { method: 'POST' });
              working[i] = { ...working[i], status: 'cancelled' };
            } catch {
              // Best-effort cancellation
            }
          }
        }
        setMigrateJobs([...working]);
      }

      await reloadAll();

      if (failedCount > 0) {
        setMigrateError(
          `Migrated ${completedCount} of ${working.length} file(s); ${failedCount} failed (source files kept untouched).`,
        );
        toast.error(`${failedCount} migration(s) failed. Source files were kept untouched.`);
      } else if (migrateAbortRef.current) {
        toast.info(`Migration cancelled (${completedCount} completed).`);
      } else {
        toast.success(`Migrated ${completedCount} file${completedCount === 1 ? '' : 's'} successfully.`);
        setMigrateTargets(null);
        setMigrateJobs([]);
      }
    } catch (err) {
      setMigrateError(err instanceof Error ? err.message : 'Failed to start file migration');
    } finally {
      setMigrateBusy(false);
    }
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setTypeFilter('');
    setAccountFilter('');
    setPage(1);
    if (searchParams.has('q')) {
      const next = new URLSearchParams(searchParams);
      next.delete('q');
      prevUrlQueryRef.current = '';
      setSearchParams(next, { replace: true });
    }
  };

  const uploadEntriesWithFolders = useCallback(
    async (items: DroppedEntryFile[]) => {
      if (items.length === 0) return;
      setFolderUploadBusy(true);
      try {
        const normalizeDirPath = (raw: string) =>
          raw
            .replace(/\\/g, '/')
            .split('/')
            .map((seg) => seg.trim())
            .filter(Boolean)
            .join('/');

        const uniqueDirs = Array.from(
          new Set(
            items
              .map((item) => normalizeDirPath(item.dirPath))
              .filter(Boolean),
          ),
        );

        const pathToFolderId: Record<string, string> = {};
        for (let i = 0; i < uniqueDirs.length; i += 200) {
          const chunk = uniqueDirs.slice(i, i + 200);
          const res = await apiRequest<{ pathToFolderId: Record<string, string> }>(
            '/api/folders/ensure-path',
            {
              method: 'POST',
              body: JSON.stringify({
                baseFolderId: currentFolderId,
                paths: chunk,
              }),
            },
          );
          Object.assign(pathToFolderId, res.pathToFolderId);
        }

        const grouped = new Map<string | null, File[]>();
        for (const item of items) {
          const normalizedDir = normalizeDirPath(item.dirPath);
          const targetFolderId = normalizedDir
            ? (pathToFolderId[normalizedDir] ?? currentFolderId)
            : currentFolderId;
          const bucket = grouped.get(targetFolderId) ?? [];
          bucket.push(item.file);
          grouped.set(targetFolderId, bucket);
        }

        for (const [folderId, groupFiles] of grouped.entries()) {
          enqueueFiles(groupFiles, {
            folderId,
            storageAccountId: manualAccountId || null,
            onDone: () => {
              void loadFiles();
              void loadDuplicates(showDuplicates);
            },
          });
        }

        if (uniqueDirs.length > 0) {
          await loadMeta();
          await loadFiles();
        }
        toast.success(
          `Queued ${items.length} file${items.length === 1 ? '' : 's'} across ${Math.max(1, uniqueDirs.length)} folder${uniqueDirs.length === 1 ? '' : 's'}`,
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to prepare folder upload');
      } finally {
        setFolderUploadBusy(false);
      }
    },
    [currentFolderId, enqueueFiles, manualAccountId, loadFiles, loadDuplicates, loadMeta, showDuplicates, toast],
  );

  const handleBulkDownloadZip = useCallback(async () => {
    const fileIds = Array.from(selectedIds);
    if (fileIds.length === 0 || zipBusy) return;
    setZipBusy(true);
    try {
      const response = await fetch('/api/files/download-zip', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds }),
      });
      if (!response.ok) {
        let message = `Failed to download ZIP (${response.status})`;
        try {
          const errJson = (await response.json()) as { error?: { message?: string } };
          if (errJson?.error?.message) message = errJson.error.message;
        } catch {
          // Keep status message
        }
        toast.error(message);
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'akaidrive-files.zip';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to download ZIP');
    } finally {
      setZipBusy(false);
    }
  }, [selectedIds, zipBusy, toast]);

  const buildFolderMenuItems = (folder: FolderItem): DropdownMenuItem[] => [
    {
      label: 'Download as ZIP',
      icon: Download,
      href: `/api/folders/${folder.id}/download`,
      onSelect: () => {},
    },
    {
      label: 'Share',
      icon: Share2,
      onSelect: () => setShareTarget({ type: 'folder', id: folder.id, name: folder.name }),
    },
    {
      label: 'Rename',
      icon: Pencil,
      onSelect: () => setRenameTarget({ type: 'folder', id: folder.id, name: folder.name }),
    },
    {
      label: 'Delete folder',
      icon: Trash2,
      danger: true,
      separator: true,
      onSelect: () => setDeleteTarget({ type: 'folder', id: folder.id, name: folder.name }),
    },
  ];

  const buildFileMenuItems = (file: FileItem, includePreview: boolean): DropdownMenuItem[] => {
    const items: DropdownMenuItem[] = [];
    if (includePreview) {
      items.push({
        label: 'Preview',
        icon: Eye,
        onSelect: () => setPreviewFile(file),
      });
    }
    items.push(
      {
        label: 'Download',
        icon: Download,
        href: `/api/files/${file.id}/content?download=1`,
        onSelect: () => {},
      },
      {
        label: 'Share',
        icon: Share2,
        onSelect: () => setShareTarget({ type: 'file', id: file.id, name: file.name }),
      },
      {
        label: 'Move',
        icon: FolderInput,
        onSelect: () => openMoveModal([file.id], file.folderId || ''),
      },
      {
        label: 'Move to Drive',
        icon: ArrowLeftRight,
        onSelect: () =>
          openMigrateModal([{ id: file.id, name: file.name, storageAccountId: file.storageAccountId }]),
      },
      {
        label: 'Rename',
        icon: Pencil,
        onSelect: () => setRenameTarget({ type: 'file', id: file.id, name: file.name }),
      },
      {
        label: 'Move to Recycle Bin',
        icon: Trash2,
        danger: true,
        separator: true,
        onSelect: () => setDeleteTarget({ type: 'file', id: file.id, name: file.name }),
      },
    );
    return items;
  };

  const hasActiveFilters = Boolean(debouncedQuery || typeFilter || accountFilter);
  const activeOptionCount = [typeFilter, accountFilter, manualAccountId].filter(Boolean).length;
  const connectedAccounts = useMemo(
    () => accounts.filter((a) => a.isEnabled && a.status === 'connected'),
    [accounts],
  );
  const totalPages = Math.max(1, Math.ceil(totalFiles / pageSize));

  return (
    <div
      className="relative space-y-4 sm:space-y-5"
      onDragEnter={(e) => {
        e.preventDefault();
        if (!hasDraggedFiles(e)) return;
        dragCounterRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (hasDraggedFiles(e)) {
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        if (!hasDraggedFiles(e)) return;
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) {
          setDragActive(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragCounterRef.current = 0;
        setDragActive(false);

        const dataItems = e.dataTransfer.items ? Array.from(e.dataTransfer.items) : [];
        const entries = dataItems
          .map((item) => item.webkitGetAsEntry?.() ?? null)
          .filter((entry): entry is FileSystemEntry => entry !== null);
        const hasDirectory = entries.some((entry) => entry.isDirectory);

        if (hasDirectory) {
          void Promise.all(entries.map((entry) => readEntryFiles(entry)))
            .then((nested) => uploadEntriesWithFolders(nested.flat()))
            .catch((err) => {
              toast.error(err instanceof Error ? err.message : 'Failed to read dropped folder');
            });
          return;
        }

        if (e.dataTransfer.files?.length) {
          enqueueFiles(e.dataTransfer.files, {
            folderId: currentFolderId,
            storageAccountId: manualAccountId || null,
            onDone: () => {
              void loadFiles();
              void loadDuplicates(showDuplicates);
            },
          });
        }
      }}
    >
      {dragActive && (
        <div className="pointer-events-none fixed inset-4 z-40 rounded-3xl border-2 border-dashed border-cyan-400 bg-indigo-950/40 backdrop-blur-xs flex items-center justify-center">
          <div className="glass-panel px-8 py-6 rounded-2xl text-center space-y-2">
            <Upload className="w-8 h-8 text-cyan-500 dark:text-cyan-400 mx-auto animate-bounce" aria-hidden="true" />
            <div className="font-bold text-base text-zinc-900 dark:text-zinc-100">
              Drop files to stream to Google Drive
            </div>
            <div className="text-xs text-zinc-600 dark:text-zinc-400">
              Destination: {manualAccountId ? 'Selected account' : 'Automatic routing policy'}
            </div>
          </div>
        </div>
      )}

      {/* Header & Primary Actions */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm flex-wrap min-w-0">
          <button
            type="button"
            onClick={() => {
              setShowDuplicates(false);
              setCurrentFolderId(null);
              setPage(1);
            }}
            aria-current={!showDuplicates && currentFolderId === null ? 'page' : undefined}
            className="text-lg sm:text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors cursor-pointer"
          >
            My Files
          </button>
          {breadcrumbs.map((b, index) => {
            const isCurrent = index === breadcrumbs.length - 1;
            return (
              <React.Fragment key={b.id}>
                <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    setShowDuplicates(false);
                    setCurrentFolderId(b.id);
                    setPage(1);
                  }}
                  aria-current={!showDuplicates && isCurrent ? 'page' : undefined}
                  className="font-semibold text-zinc-700 dark:text-zinc-200 hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors truncate max-w-[180px] sm:max-w-none cursor-pointer"
                >
                  {b.name}
                </button>
              </React.Fragment>
            );
          })}
        </nav>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
          <Button variant="secondary" onClick={() => setCreateFolderOpen(true)}>
            <FolderPlus className="w-4 h-4 text-indigo-500 shrink-0" aria-hidden="true" />
            <span>New Folder</span>
          </Button>

          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hidden"
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(e) => {
              const selected = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = '';
              if (selected.length === 0) return;
              const items: DroppedEntryFile[] = selected.map((file) => {
                const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
                const parts = rel.split('/');
                const dirPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
                return { file, dirPath };
              });
              void uploadEntriesWithFolders(items);
            }}
          />
          <Button
            variant="secondary"
            loading={folderUploadBusy}
            onClick={() => folderInputRef.current?.click()}
          >
            <FolderUp className="w-4 h-4 text-cyan-500 shrink-0" aria-hidden="true" />
            <span>Upload Folder</span>
          </Button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                enqueueFiles(e.target.files, {
                  folderId: currentFolderId,
                  storageAccountId: manualAccountId || null,
                  onDone: () => {
                    void loadFiles();
                    void loadDuplicates(showDuplicates);
                  },
                });
                e.target.value = '';
              }
            }}
          />
          <Button
            variant="primary"
            className="col-span-2 sm:col-span-1"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Upload</span>
          </Button>
        </div>
      </div>

      {/* Search, Filters, Sort, Upload Destination & View Toggle */}
      <div className="surface-card p-2.5 sm:p-2 rounded-2xl flex flex-col gap-2">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search files across all Google Drives..."
              aria-label="Search files"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="input-field pl-9 min-h-[40px] sm:min-h-0 sm:py-1.5"
            />
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:shrink-0">
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((prev) => !prev)}
              aria-expanded={mobileFiltersOpen}
              aria-controls={filterPanelId}
              className="sm:hidden inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white/90 px-2.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/80 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Filters</span>
              {activeOptionCount > 0 && (
                <Badge tone="indigo" className="px-1.5 py-0 text-[10px]">
                  {activeOptionCount}
                </Badge>
              )}
            </button>

            <button
              type="button"
              onClick={toggleDuplicatesView}
              aria-pressed={showDuplicates}
              className={`inline-flex min-h-[40px] sm:min-h-0 sm:py-1.5 items-center justify-center gap-1.5 rounded-xl border px-2.5 sm:px-3 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                showDuplicates
                  ? 'border-indigo-500/60 bg-indigo-600 text-white shadow-xs'
                  : 'border-zinc-200 bg-white/90 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/80 dark:text-zinc-200 dark:hover:bg-zinc-800'
              }`}
            >
              <Copy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Duplicates</span>
              {duplicateData && duplicateData.totalReclaimableBytes > 0 && (
                <Badge
                  tone={showDuplicates ? 'neutral' : 'warning'}
                  className={
                    showDuplicates
                      ? 'px-1.5 py-0 text-[10px] tabular-nums border-white/30 bg-white/20 text-white dark:border-white/25 dark:bg-white/15 dark:text-white'
                      : 'px-1.5 py-0 text-[10px] tabular-nums'
                  }
                >
                  {formatBytes(duplicateData.totalReclaimableBytes)}
                </Badge>
              )}
            </button>

            <div className="flex shrink-0 rounded-xl border border-zinc-200/90 dark:border-white/10 bg-zinc-100/70 dark:bg-white/[0.04] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="List view"
                aria-pressed={viewMode === 'list'}
                className={`inline-flex h-[36px] w-[36px] sm:h-7 sm:w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                <List className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                aria-pressed={viewMode === 'grid'}
                className={`inline-flex h-[36px] w-[36px] sm:h-7 sm:w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                <Grid className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {!showDuplicates && (
        <div
          id={filterPanelId}
          className={`${
            mobileFiltersOpen ? 'grid' : 'hidden'
          } sm:flex grid-cols-2 sm:flex-wrap items-center gap-2 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] sm:pt-0 sm:border-t-0`}
        >
          <div className="space-y-1 sm:space-y-0">
            <label
              htmlFor={typeFilterId}
              className="block sm:sr-only text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
            >
              Type
            </label>
            <select
              id={typeFilterId}
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="input-field py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 sm:w-auto text-xs font-medium"
            >
              <option value="">All types</option>
              <option value="image">Images</option>
              <option value="video">Videos</option>
              <option value="pdf">PDF</option>
              <option value="text">Text / CSV</option>
            </select>
          </div>

          <div className="space-y-1 sm:space-y-0">
            <label
              htmlFor={accountFilterId}
              className="block sm:sr-only text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
            >
              Account
            </label>
            <select
              id={accountFilterId}
              value={accountFilter}
              onChange={(e) => {
                setAccountFilter(e.target.value);
                setPage(1);
              }}
              className="input-field py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 sm:w-auto sm:max-w-[220px] text-xs font-medium"
            >
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 sm:space-y-0 col-span-2 sm:col-span-1">
            <label
              htmlFor={sortSelectId}
              className="block sm:sr-only text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
            >
              Sort
            </label>
            <select
              id={sortSelectId}
              value={`${sortBy}:${sortOrder}`}
              onChange={(e) => {
                const [s, o] = e.target.value.split(':');
                setSortBy(s);
                setSortOrder(o as 'asc' | 'desc');
                setPage(1);
              }}
              className="input-field py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 sm:w-auto text-xs font-medium"
            >
              <option value="createdAt:desc">Newest first</option>
              <option value="name:asc">Name (A–Z)</option>
              <option value="size:desc">Largest first</option>
              <option value="updatedAt:desc">Recently modified</option>
            </select>
          </div>

          <div className="space-y-1 sm:space-y-0 col-span-2 sm:col-span-1 sm:ml-auto">
            <label
              htmlFor={uploadDestId}
              className="block sm:sr-only text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
            >
              Upload destination
            </label>
            <select
              id={uploadDestId}
              value={manualAccountId}
              onChange={(e) => setManualAccountId(e.target.value)}
              className="input-field py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 sm:w-auto sm:max-w-[220px] text-xs font-medium"
            >
              <option value="">Upload: Auto-route (policy)</option>
              {connectedAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  Upload: {a.displayName}
                </option>
              ))}
            </select>
          </div>
        </div>
        )}
      </div>

      {showDuplicates ? (
        <section aria-label="Duplicate files advisor" className="space-y-4">
          <div
            aria-live="polite"
            className="surface-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Duplicate Advisor
                </h2>
                {duplicateData && (
                  <Badge
                    tone={duplicateData.totalReclaimableBytes > 0 ? 'warning' : 'success'}
                    className="tabular-nums"
                  >
                    {duplicateData.totalReclaimableBytes > 0
                      ? `${formatBytes(duplicateData.totalReclaimableBytes)} reclaimable`
                      : '0 B reclaimable'}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 tabular-nums">
                {duplicateData
                  ? `${duplicateData.groups.length} group${duplicateData.groups.length === 1 ? '' : 's'} · ${duplicateData.duplicateFilesCount} redundant cop${duplicateData.duplicateFilesCount === 1 ? 'y' : 'ies'} matched by Drive checksum and size`
                  : 'Scanning active files across all connected Google Drive accounts.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadDuplicates(true)}
                disabled={duplicatesLoading}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${duplicatesLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setShowDuplicates(false)}>
                Back to files
              </Button>
            </div>
          </div>

          {duplicatesError && (
            <Alert
              tone="error"
              action={
                <Button variant="secondary" size="sm" onClick={() => void loadDuplicates(true)}>
                  Retry
                </Button>
              }
            >
              {duplicatesError}
            </Alert>
          )}

          {duplicatesLoading && !duplicateData ? (
            <div className="space-y-3">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="surface-card rounded-2xl p-4 space-y-3">
                  <SkeletonBlock className="h-5 w-48" />
                  <SkeletonBlock className="h-10 w-full" />
                  <SkeletonBlock className="h-10 w-full" />
                </div>
              ))}
            </div>
          ) : duplicateData && duplicateData.groups.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="No duplicate files found"
              description="Active files are grouped when they share the same Google Drive checksum and size."
              action={
                <Button variant="secondary" onClick={() => setShowDuplicates(false)}>
                  Back to files
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {(duplicateData?.groups ?? []).map((group) => {
                const groupKey = `${group.checksum}:${group.sizeBytes}`;
                const selectedKeepId = group.files.some((f) => f.id === keepCopyByGroup[groupKey])
                  ? keepCopyByGroup[groupKey]
                  : group.files[0]?.id;
                const keptFile = group.files.find((f) => f.id === selectedKeepId) ?? group.files[0];
                const redundantIds = keptFile
                  ? group.files.filter((f) => f.id !== keptFile.id).map((f) => f.id)
                  : [];
                const canDeleteRedundant =
                  Boolean(keptFile) && redundantIds.length > 0 && redundantIds.length < group.files.length;

                return (
                  <div key={groupKey} className="surface-card rounded-2xl p-4 space-y-3 min-w-0">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0 space-y-1">
                        <div className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate">
                          {keptFile?.name ?? 'Duplicate group'}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span title={group.checksum}>
                            <Badge tone="neutral" className="font-mono text-[11px]">
                              {group.checksum.slice(0, 8)}
                            </Badge>
                          </span>
                          <Badge tone="neutral" className="tabular-nums text-[11px]">
                            {formatBytes(group.sizeBytes)} each
                          </Badge>
                          <Badge
                            tone={group.reclaimableBytes > 0 ? 'warning' : 'neutral'}
                            className="tabular-nums text-[11px]"
                          >
                            Reclaim {formatBytes(group.reclaimableBytes)}
                          </Badge>
                        </div>
                      </div>

                      <Button
                        variant="outline-danger"
                        size="sm"
                        disabled={!canDeleteRedundant}
                        onClick={() => {
                          if (!canDeleteRedundant || !keptFile) return;
                          setDeleteTarget({
                            type: 'duplicates',
                            fileIds: redundantIds,
                            name: `${redundantIds.length} redundant cop${redundantIds.length === 1 ? 'y' : 'ies'} (keeping "${keptFile.name}" on ${keptFile.storageAccountName})`,
                          });
                        }}
                        className="w-full sm:w-auto shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Delete redundant copies ({redundantIds.length})</span>
                      </Button>
                    </div>

                    <fieldset className="divide-y divide-zinc-200/70 dark:divide-white/[0.06] border-t border-zinc-200/70 dark:border-white/[0.06]">
                      <legend className="sr-only">
                        Select one copy to keep for checksum {group.checksum.slice(0, 8)}
                      </legend>
                      {group.files.map((file, index) => {
                        const isKept = keptFile?.id === file.id;
                        const createdDate = new Date(file.createdAt);
                        return (
                          <label
                            key={file.id}
                            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-2.5 px-2 -mx-2 rounded-lg transition-colors cursor-pointer ${
                              isKept
                                ? 'bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08]'
                                : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.03]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="radio"
                                name={`keep-group-${groupKey}`}
                                checked={isKept}
                                onChange={() =>
                                  setKeepCopyByGroup((prev) => ({
                                    ...prev,
                                    [groupKey]: file.id,
                                  }))
                                }
                                aria-label={`Keep ${file.name} on ${file.storageAccountName}`}
                                className="w-4 h-4 accent-indigo-600 shrink-0 cursor-pointer"
                              />
                              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                {file.name}
                              </span>
                              {index === 0 && (
                                <Badge tone="indigo" className="px-1.5 py-0 text-[10px] shrink-0">
                                  Oldest
                                </Badge>
                              )}
                              {isKept && (
                                <Badge tone="success" className="px-1.5 py-0 text-[10px] shrink-0">
                                  Keep
                                </Badge>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pl-6 sm:pl-0 shrink-0">
                              <Badge tone="neutral" className="text-[11px] max-w-[180px] truncate">
                                {file.storageAccountName}
                              </Badge>
                              <span
                                className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums whitespace-nowrap"
                                title={createdDate.toLocaleString()}
                              >
                                {createdDate.toLocaleDateString()}
                              </span>
                            </div>
                          </label>
                        );
                      })}
                    </fieldset>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
      <>

      {error && (
        <Alert
          tone="error"
          action={
            <Button variant="secondary" size="sm" onClick={() => void loadFiles()}>
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {/* Bulk Toolbar */}
      {selectedIds.size > 0 && (
        <div className="surface-card rounded-xl border border-indigo-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
            {selectedIds.size} selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={zipBusy}
              onClick={() => void handleBulkDownloadZip()}
            >
              <Download className="w-4 h-4 text-indigo-500 shrink-0" aria-hidden="true" />
              <span>Download as ZIP</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => openMoveModal(Array.from(selectedIds), currentFolderId || '')}
            >
              <FolderInput className="w-4 h-4 text-indigo-500 shrink-0" aria-hidden="true" />
              <span>Move</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                openMigrateModal(
                  files
                    .filter((f) => selectedIds.has(f.id))
                    .map((f) => ({ id: f.id, name: f.name, storageAccountId: f.storageAccountId })),
                )
              }
            >
              <ArrowLeftRight className="w-4 h-4 text-cyan-500 shrink-0" aria-hidden="true" />
              <span>Move to Drive</span>
            </Button>
            <Button
              variant="outline-danger"
              size="sm"
              onClick={() =>
                setDeleteTarget({
                  type: 'bulk',
                  name: `${selectedIds.size} selected file(s)`,
                })
              }
            >
              <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Move to Recycle Bin</span>
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        viewMode === 'list' ? (
          <TableSkeleton rows={6} cols={5} />
        ) : (
          <CardGridSkeleton count={8} />
        )
      ) : folders.length === 0 && files.length === 0 ? (
        hasActiveFilters ? (
          <EmptyState
            icon={Search}
            title="No matching files"
            description="No files or folders match your current search or filter settings."
            action={
              <Button variant="secondary" onClick={handleClearFilters}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Upload}
            title="This folder is empty"
            description="Drag & drop files anywhere, paste an image (Ctrl+V), or click Upload."
            action={
              <Button variant="primary" onClick={() => fileInputRef.current?.click()}>
                <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Upload</span>
              </Button>
            }
          />
        )
      ) : viewMode === 'list' ? (
        <div className="rounded-2xl surface-card overflow-visible">
          <table className="w-full table-fixed text-sm text-left">
            <thead>
              <tr className="table-head">
                <th className="p-2.5 sm:p-3 w-11 first:rounded-tl-2xl">
                  <label className="inline-flex min-h-[36px] min-w-[32px] sm:min-h-0 sm:min-w-0 items-center justify-center cursor-pointer">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allPageSelected}
                      disabled={files.length === 0}
                      onChange={toggleSelectAllOnPage}
                      aria-label="Select all files on this page"
                      className="w-4 h-4 accent-indigo-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  </label>
                </th>
                <th className="p-2.5 sm:p-3">Name</th>
                <th className="hidden md:table-cell p-3 md:w-[96px]">Size</th>
                <th className="hidden md:table-cell p-3 md:w-[160px]">Drive Account</th>
                <th className="hidden md:table-cell p-3 md:w-[108px]">Modified</th>
                <th className="p-2.5 sm:p-3 text-right w-[104px] last:rounded-tr-2xl">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/[0.06]">
              {folders.map((folder) => (
                <tr key={folder.id} className="group hover:bg-indigo-500/[0.04] transition-colors">
                  <td className="p-2.5 sm:p-3 group-last:first:rounded-bl-2xl" />
                  <td className="p-2.5 sm:p-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentFolderId(folder.id);
                        setPage(1);
                      }}
                      className="inline-flex w-full min-w-0 items-center gap-2 font-semibold text-indigo-600 dark:text-cyan-400 hover:underline text-left cursor-pointer"
                    >
                      <Folder className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="md:hidden text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">
                      Virtual folder
                    </div>
                  </td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400">—</td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400 text-xs max-w-[160px] truncate">
                    Virtual folder
                  </td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400 text-xs">—</td>
                  <td className="p-2.5 sm:p-3 text-right whitespace-nowrap group-last:last:rounded-br-2xl">
                    <DropdownMenu
                      triggerLabel={`Actions for folder ${folder.name}`}
                      items={buildFolderMenuItems(folder)}
                    />
                  </td>
                </tr>
              ))}
              {files.map((file) => {
                const { Icon: TypeIcon, iconClass } = getFileVisual(file.mimeType, file.extension);
                const isSelected = selectedIds.has(file.id);
                return (
                  <tr
                    key={file.id}
                    className={`group transition-colors ${
                      isSelected ? 'bg-indigo-500/[0.06]' : 'hover:bg-indigo-500/[0.04]'
                    }`}
                  >
                    <td className="p-2.5 sm:p-3 align-middle group-last:first:rounded-bl-2xl">
                      <label className="inline-flex min-h-[36px] min-w-[32px] sm:min-h-0 sm:min-w-0 items-center justify-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(file.id)}
                          aria-label={`Select ${file.name}`}
                          className="w-4 h-4 accent-indigo-600 cursor-pointer"
                        />
                      </label>
                    </td>
                    <td className="p-2.5 sm:p-3 font-medium min-w-0">
                      <button
                        type="button"
                        onClick={() => setPreviewFile(file)}
                        className="flex w-full min-w-0 items-center gap-2 text-left text-zinc-900 dark:text-zinc-100 hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                      >
                        <TypeIcon className={`w-4 h-4 ${iconClass} shrink-0`} aria-hidden="true" />
                        <span className="truncate">{file.name}</span>
                      </button>
                      <div className="md:hidden text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 truncate tabular-nums">
                        {formatBytes(file.sizeBytes)} · {file.storageAccountName}
                      </div>
                    </td>
                    <td className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                      {formatBytes(file.sizeBytes)}
                    </td>
                    <td
                      className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400 text-xs max-w-[160px] truncate"
                      title={file.storageAccountName}
                    >
                      {file.storageAccountName}
                    </td>
                    <td className="hidden md:table-cell p-3 text-zinc-500 dark:text-zinc-400 text-xs whitespace-nowrap">
                      {formatRelativeTime(file.updatedAt)}
                    </td>
                    <td className="p-2.5 sm:p-3 text-right whitespace-nowrap group-last:last:rounded-br-2xl">
                      <div className="inline-flex items-center justify-end gap-0.5 sm:gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setPreviewFile(file)}
                          aria-label={`Preview ${file.name}`}
                          title="Preview"
                        >
                          <Eye className="w-4 h-4" aria-hidden="true" />
                        </Button>
                        <DropdownMenu
                          triggerLabel={`Actions for ${file.name}`}
                          items={buildFileMenuItems(file, false)}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
          {folders.map((folder, index) => (
            <div
              key={folder.id}
              className="group relative hover:z-10 focus-within:z-20 min-w-0 p-3.5 sm:p-4 rounded-2xl surface-card hover:border-indigo-400/50 transition-colors flex flex-col justify-between gap-2.5"
            >
              <div className="flex items-start justify-between gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentFolderId(folder.id);
                    setPage(1);
                  }}
                  aria-label={`Open folder ${folder.name}`}
                  className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/15 to-cyan-500/15 border border-indigo-400/25 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Folder className="w-5 h-5 text-indigo-500 dark:text-cyan-400" aria-hidden="true" />
                </button>
                <div className="shrink-0 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity">
                  <DropdownMenu
                    triggerLabel={`Actions for folder ${folder.name}`}
                    align={index % 2 === 0 ? 'left' : 'right'}
                    items={buildFolderMenuItems(folder)}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCurrentFolderId(folder.id);
                  setPage(1);
                }}
                className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate text-left w-full hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                title={folder.name}
              >
                {folder.name}
              </button>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Virtual folder
              </div>
            </div>
          ))}

          {files.map((file, fileIndex) => {
            const { Icon: TypeIcon, iconClass, boxClass } = getFileVisual(file.mimeType, file.extension);
            const isSelected = selectedIds.has(file.id);
            const gridIndex = folders.length + fileIndex;
            const controlVisibilityClass = isSelected
              ? 'opacity-100'
              : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100';

            return (
              <div
                key={file.id}
                className={`group relative hover:z-10 focus-within:z-20 min-w-0 p-3.5 sm:p-4 rounded-2xl surface-card transition-colors flex flex-col justify-between gap-2.5 ${
                  isSelected
                    ? 'border-indigo-500/60 ring-1 ring-indigo-500/40'
                    : 'hover:border-indigo-400/50'
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => setPreviewFile(file)}
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${boxClass}`}
                    aria-label={`Preview ${file.name}`}
                  >
                    <TypeIcon className={`w-5 h-5 ${iconClass}`} aria-hidden="true" />
                  </button>
                  <div className={`flex items-center shrink-0 transition-opacity ${controlVisibilityClass}`}>
                    <label className="inline-flex h-10 w-8 sm:h-8 sm:w-8 items-center justify-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(file.id)}
                        aria-label={`Select ${file.name}`}
                        className="w-4 h-4 accent-indigo-600 cursor-pointer"
                      />
                    </label>
                    <DropdownMenu
                      triggerLabel={`Actions for ${file.name}`}
                      align={gridIndex % 2 === 0 ? 'left' : 'right'}
                      items={buildFileMenuItems(file, true)}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewFile(file)}
                  className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate text-left w-full hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                  title={file.name}
                >
                  {file.name}
                </button>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate tabular-nums">
                  {formatBytes(file.sizeBytes)} · {file.storageAccountName}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Server-side Pagination */}
      {totalPages > 1 && (
        <div className="surface-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
          <span className="tabular-nums">
            Showing page {page} of {totalPages} ({totalFiles} files)
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Prev</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
      </>
      )}

      {/* Modals */}
      <FilePreviewModal
        file={previewFile}
        contentUrl={previewFile ? `/api/files/${previewFile.id}/content` : ''}
        downloadUrl={previewFile ? `/api/files/${previewFile.id}/content?download=1` : undefined}
        onClose={() => setPreviewFile(null)}
      />

      <ShareModal
        open={Boolean(shareTarget)}
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />

      <PromptModal
        open={createFolderOpen}
        title="Create Virtual Folder"
        label="Folder name"
        placeholder="e.g., Project Assets"
        submitLabel="Create Folder"
        onClose={() => setCreateFolderOpen(false)}
        onSubmit={async (name) => {
          await apiRequest('/api/folders', {
            method: 'POST',
            body: JSON.stringify({ name, parentId: currentFolderId }),
          });
          toast.success(`Folder "${name}" created`);
          await reloadAll();
        }}
      />

      <PromptModal
        open={Boolean(renameTarget)}
        title={`Rename ${renameTarget?.type === 'folder' ? 'Folder' : 'File'}`}
        label="New name"
        initialValue={renameTarget?.name ?? ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={async (name) => {
          if (!renameTarget || name === renameTarget.name) return;
          const endpoint =
            renameTarget.type === 'folder'
              ? `/api/folders/${renameTarget.id}`
              : `/api/files/${renameTarget.id}`;
          await apiRequest(endpoint, {
            method: 'PATCH',
            body: JSON.stringify({ name }),
          });
          toast.success(`Renamed to "${name}"`);
          await reloadAll();
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Move to Recycle Bin"
        message={
          deleteTarget?.type === 'duplicates'
            ? `Move ${deleteTarget.name} to the Recycle Bin?`
            : `Move "${deleteTarget?.name}" to the Recycle Bin?`
        }
        confirmLabel="Move to Bin"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          if (deleteTarget.type === 'duplicates') {
            const ids = deleteTarget.fileIds ?? [];
            if (ids.length === 0) {
              throw new Error('No redundant copies selected to delete');
            }
            for (let i = 0; i < ids.length; i += 200) {
              await apiRequest('/api/files/bulk', {
                method: 'POST',
                body: JSON.stringify({ action: 'delete', fileIds: ids.slice(i, i + 200) }),
              });
            }
            toast.success(
              `Moved ${ids.length} redundant cop${ids.length === 1 ? 'y' : 'ies'} to Recycle Bin`,
            );
          } else if (deleteTarget.type === 'bulk') {
            await apiRequest('/api/files/bulk', {
              method: 'POST',
              body: JSON.stringify({ action: 'delete', fileIds: Array.from(selectedIds) }),
            });
            toast.success(`Moved ${deleteTarget.name} to Recycle Bin`);
          } else if (deleteTarget.type === 'folder' && deleteTarget.id) {
            await apiRequest(`/api/folders/${deleteTarget.id}`, { method: 'DELETE' });
            toast.success(`Moved folder "${deleteTarget.name}" to Recycle Bin`);
          } else if (deleteTarget.id) {
            await apiRequest(`/api/files/${deleteTarget.id}`, { method: 'DELETE' });
            toast.success(`Moved "${deleteTarget.name}" to Recycle Bin`);
          }
          await reloadAll();
        }}
      />

      <Modal
        open={Boolean(moveTargetIds)}
        onClose={closeMoveModal}
        title={`Move ${moveTargetIds?.length ?? 0} File(s)`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleMoveSubmit(e)} className="space-y-4">
          {moveError && <Alert tone="error">{moveError}</Alert>}
          <div>
            <label
              htmlFor={moveSelectId}
              className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
            >
              Destination Folder
            </label>
            <select
              id={moveSelectId}
              value={moveDestFolderId}
              onChange={(e) => setMoveDestFolderId(e.target.value)}
              disabled={moveBusy}
              className="input-field py-2.5 min-h-[40px]"
            >
              <option value="">My Files (Root)</option>
              {folderPathOptions.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closeMoveModal} disabled={moveBusy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={moveBusy}>
              {moveBusy ? 'Moving...' : 'Move Here'}
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={Boolean(migrateTargets)}
        onClose={closeMigrateModal}
        title={
          migrateTargets?.length === 1
            ? `Move "${migrateTargets[0].name}" to Drive`
            : `Move ${migrateTargets?.length ?? 0} File(s) to Drive`
        }
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleMigrateSubmit(e)} className="space-y-4">
          {migrateError && <Alert tone="error">{migrateError}</Alert>}
          {migrateJobs.length === 0 ? (
            <>
              <div>
                <label
                  htmlFor={migrateDestSelectId}
                  className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
                >
                  Destination Google Drive
                </label>
                <select
                  id={migrateDestSelectId}
                  value={migrateDestAccountId}
                  onChange={(e) => setMigrateDestAccountId(e.target.value)}
                  disabled={migrateBusy}
                  className="input-field py-2.5 min-h-[40px]"
                >
                  <option value="">Auto-route (best available)</option>
                  {connectedAccounts
                    .filter((acc) =>
                      migrateTargets?.length === 1
                        ? acc.id !== migrateTargets[0].storageAccountId
                        : true,
                    )
                    .map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.displayName}
                      </option>
                    ))}
                </select>
                {connectedAccounts.length < 2 && (
                  <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400">
                    Connect at least two enabled Google Drives to migrate files between accounts.
                  </p>
                )}
              </div>

              <label className="flex items-start gap-2.5 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={migrateDeleteSource}
                  onChange={(e) => setMigrateDeleteSource(e.target.checked)}
                  disabled={migrateBusy}
                  className="mt-0.5 w-4 h-4 accent-indigo-600"
                />
                <span>
                  Delete source copy after size/checksum verification and atomic database swap.
                </span>
              </label>

              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={closeMigrateModal} disabled={migrateBusy}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={migrateBusy}
                  disabled={connectedAccounts.length < 2}
                >
                  {migrateBusy ? 'Starting...' : 'Start Migration'}
                </Button>
              </div>
            </>
          ) : (
            <div className="space-y-3" aria-live="polite">
              {(() => {
                const totalBytes = migrateJobs.reduce((sum, j) => sum + j.totalBytes, 0);
                const copiedBytes = migrateJobs.reduce(
                  (sum, j) => sum + (j.status === 'completed' ? j.totalBytes : j.bytesCopied),
                  0,
                );
                const doneCount = migrateJobs.filter((j) =>
                  ['completed', 'failed', 'cancelled'].includes(j.status),
                ).length;
                const pct =
                  totalBytes > 0
                    ? Math.min(100, Math.round((copiedBytes / totalBytes) * 100))
                    : migrateJobs.length > 0
                      ? Math.round((doneCount / migrateJobs.length) * 100)
                      : 0;
                return (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400 tabular-nums">
                      <span>
                        {doneCount} / {migrateJobs.length} files
                      </span>
                      <span>
                        {formatBytes(copiedBytes)} / {formatBytes(totalBytes)} ({pct}%)
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Migration progress"
                      className="h-2 rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden"
                    >
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })()}

              <div className="max-h-48 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-white/[0.06] text-xs">
                {migrateJobs.map((job) => (
                  <div key={job.id} className="py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                        {job.fileName ?? 'File'}
                      </span>
                      <Badge
                        tone={
                          job.status === 'completed'
                            ? 'success'
                            : job.status === 'failed'
                              ? 'danger'
                              : job.status === 'cancelled'
                                ? 'neutral'
                                : 'indigo'
                        }
                        className="capitalize shrink-0"
                      >
                        {job.status}
                      </Badge>
                    </div>
                    {job.errorMessage && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-400 break-words">
                        {job.errorMessage}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2">
                {migrateBusy ? (
                  <Button variant="outline-danger" onClick={() => void handleCancelMigration()}>
                    Cancel
                  </Button>
                ) : (
                  <Button variant="primary" onClick={closeMigrateModal}>
                    Done
                  </Button>
                )}
              </div>
            </div>
          )}
        </form>
      </Modal>
    </div>
  );
}
