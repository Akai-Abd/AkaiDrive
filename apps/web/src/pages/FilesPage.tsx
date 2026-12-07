import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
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
  Grid,
  List,
  Pencil,
  Search,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { ConfirmModal, Modal, PromptModal } from '../components/Modal';
import { ShareModal } from '../components/ShareModal';
import { useUploads } from '../context/UploadContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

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

export function FilesPage() {
  const [searchParams] = useSearchParams();
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [allFolders, setAllFolders] = useState<FolderItem[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [accounts, setAccounts] = useState<StorageOption[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('grid');
  const [searchInput, setSearchInput] = useState(searchParams.get('q') || '');
  const [debouncedQuery, setDebouncedQuery] = useState(searchParams.get('q') || '');
  const [typeFilter, setTypeFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [totalFiles, setTotalFiles] = useState(0);
  const pageSize = 50;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [manualAccountId, setManualAccountId] = useState<string>('');
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);

  // Modals
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ type: 'file' | 'folder' | 'bulk'; id?: string; name: string } | null>(null);
  const [moveTargetIds, setMoveTargetIds] = useState<string[] | null>(null);
  const [moveDestFolderId, setMoveDestFolderId] = useState<string>('');
  const [shareTarget, setShareTarget] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const { enqueueFiles } = useUploads();

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadMeta = useCallback(async () => {
    try {
      const [tree, accs] = await Promise.all([
        apiRequest<FolderItem[]>('/api/folders/tree'),
        apiRequest<StorageOption[]>('/api/storage-accounts'),
      ]);
      setAllFolders(tree);
      setAccounts(accs);
    } catch {
      // Handled by main load banner if needed
    }
  }, []);

  const loadFiles = useCallback(async () => {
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

      setFolders(res.folders);
      setFiles(res.files);
      setTotalFiles(res.pagination.total);
      setSelectedIds(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load files');
    } finally {
      setLoading(false);
    }
  }, [currentFolderId, debouncedQuery, typeFilter, accountFilter, sortBy, sortOrder, page]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  // Clipboard paste-to-upload support
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pasted = e.clipboardData?.files;
      if (pasted && pasted.length > 0) {
        enqueueFiles(pasted, {
          folderId: currentFolderId,
          storageAccountId: manualAccountId || null,
          onDone: () => void loadFiles(),
        });
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enqueueFiles, currentFolderId, manualAccountId, loadFiles]);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadMeta(), loadFiles()]);
  }, [loadMeta, loadFiles]);

  const breadcrumbs: FolderItem[] = [];
  let cursor = currentFolderId;
  while (cursor) {
    const found = allFolders.find((f) => f.id === cursor);
    if (!found) break;
    breadcrumbs.unshift(found);
    cursor = found.parentId;
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalPages = Math.max(1, Math.ceil(totalFiles / pageSize));

  return (
    <div
      className="relative space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) {
          enqueueFiles(e.dataTransfer.files, {
            folderId: currentFolderId,
            storageAccountId: manualAccountId || null,
            onDone: () => void loadFiles(),
          });
        }
      }}
    >
      {dragActive && (
        <div className="pointer-events-none fixed inset-4 z-40 rounded-3xl border-2 border-dashed border-cyan-400 bg-indigo-950/40 backdrop-blur-xs flex items-center justify-center">
          <div className="glass-panel px-8 py-6 rounded-2xl text-center space-y-2">
            <Upload className="w-8 h-8 text-cyan-400 mx-auto animate-bounce" />
            <div className="font-bold text-base">Drop files to stream to Google Drive</div>
            <div className="text-xs text-slate-400">
              Destination: {manualAccountId ? 'Selected account' : 'Automatic routing policy'}
            </div>
          </div>
        </div>
      )}

      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-sm flex-wrap min-w-0">
          <button
            type="button"
            onClick={() => {
              setCurrentFolderId(null);
              setPage(1);
            }}
            className="font-bold text-lg hover:text-indigo-500 transition-colors"
          >
            My Files
          </button>
          {breadcrumbs.map((b) => (
            <React.Fragment key={b.id}>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              <button
                type="button"
                onClick={() => {
                  setCurrentFolderId(b.id);
                  setPage(1);
                }}
                className="font-semibold hover:text-indigo-500 transition-colors truncate max-w-[180px] sm:max-w-none"
              >
                {b.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="w-full sm:w-auto grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <select
            value={manualAccountId}
            onChange={(e) => setManualAccountId(e.target.value)}
            aria-label="Upload destination"
            className="col-span-2 sm:w-auto px-3 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-xs font-medium"
          >
            <option value="">Auto-route (policy)</option>
            {accounts
              .filter((a) => a.isEnabled && a.status === 'connected')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName}
                </option>
              ))}
          </select>

          <button
            type="button"
            onClick={() => setCreateFolderOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl glass-panel text-sm font-semibold hover:border-indigo-400"
          >
            <FolderPlus className="w-4 h-4 text-indigo-500" />
            <span>New Folder</span>
          </button>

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
                  onDone: () => void loadFiles(),
                });
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
          >
            <Upload className="w-4 h-4" />
            <span>Upload</span>
          </button>
        </div>
      </div>

      {/* Search, Filters, Sort & View Toggle */}
      <div className="p-2 rounded-2xl glass-panel flex flex-col lg:flex-row lg:items-center gap-2">
        <div className="relative w-full lg:flex-1 lg:min-w-[220px]">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
          <input
            type="search"
            placeholder="Search files across all Google Drives..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/70 dark:bg-white/[0.04] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/60"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5 w-full lg:w-auto">
          <select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by file type"
            className="w-full sm:w-auto px-2.5 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/70 dark:bg-zinc-900/70 text-xs font-medium"
          >
            <option value="">All types</option>
            <option value="image">Images</option>
            <option value="video">Videos</option>
            <option value="pdf">PDF</option>
            <option value="text">Text / CSV</option>
          </select>

          <select
            value={accountFilter}
            onChange={(e) => {
              setAccountFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by Drive account"
            className="w-full sm:w-auto px-2.5 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/70 dark:bg-zinc-900/70 text-xs font-medium"
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>

          <select
            value={`${sortBy}:${sortOrder}`}
            onChange={(e) => {
              const [s, o] = e.target.value.split(':');
              setSortBy(s);
              setSortOrder(o as 'asc' | 'desc');
              setPage(1);
            }}
            aria-label="Sort files"
            className="w-full sm:w-auto px-2.5 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/70 dark:bg-zinc-900/70 text-xs font-medium"
          >
            <option value="createdAt:desc">Newest first</option>
            <option value="name:asc">Name (A–Z)</option>
            <option value="size:desc">Largest first</option>
            <option value="updatedAt:desc">Recently modified</option>
          </select>

          <div className="flex justify-self-end sm:ml-auto rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.03] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === 'list'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
              aria-label="List view"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === 'grid'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
              aria-label="Grid view"
            >
              <Grid className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => void loadFiles()} className="underline font-semibold">
            Retry
          </button>
        </div>
      )}

      {/* Bulk Toolbar */}
      {selectedIds.size > 0 && (
        <div className="px-4 py-2.5 rounded-xl glass-panel border border-indigo-400/40 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-semibold">{selectedIds.size} selected</span>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setMoveDestFolderId(currentFolderId || '');
                setMoveTargetIds(Array.from(selectedIds));
              }}
              className="inline-flex items-center gap-1 text-indigo-500 font-semibold hover:underline"
            >
              <FolderInput className="w-4 h-4" /> Move
            </button>
            <button
              type="button"
              onClick={() =>
                setDeleteTarget({
                  type: 'bulk',
                  name: `${selectedIds.size} selected file(s)`,
                })
              }
              className="text-rose-500 font-semibold hover:underline"
            >
              Move to Recycle Bin
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-32 rounded-2xl glass-panel animate-pulse" />
          ))}
        </div>
      ) : folders.length === 0 && files.length === 0 ? (
        <div className="p-12 rounded-2xl glass-panel border-dashed text-center space-y-2">
          <Upload className="w-8 h-8 text-indigo-400 mx-auto opacity-80" />
          <p className="text-sm font-medium">This folder is empty</p>
          <p className="text-xs text-slate-500">
            Drag & drop files anywhere, paste an image (Ctrl+V), or click Upload.
          </p>
        </div>
      ) : viewMode === 'list' ? (
        <div className="rounded-2xl glass-panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
              <tr>
                <th className="p-3 w-8"></th>
                <th className="p-3">Name</th>
                <th className="hidden md:table-cell p-3">Size</th>
                <th className="hidden md:table-cell p-3">Drive Account</th>
                <th className="hidden md:table-cell p-3">Modified</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
              {folders.map((folder) => (
                <tr key={folder.id} className="hover:bg-indigo-500/5">
                  <td className="p-2.5 sm:p-3" />
                  <td className="p-2.5 sm:p-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentFolderId(folder.id);
                        setPage(1);
                      }}
                      className="inline-flex items-center gap-2 font-semibold text-indigo-600 dark:text-cyan-400 hover:underline text-left max-w-full"
                    >
                      <Folder className="w-4 h-4 shrink-0" />
                      <span className="truncate max-w-[160px] sm:max-w-xs">{folder.name}</span>
                    </button>
                    <div className="md:hidden text-xs text-slate-400 mt-0.5">Virtual folder</div>
                  </td>
                  <td className="hidden md:table-cell p-3 text-slate-400">—</td>
                  <td className="hidden md:table-cell p-3 text-slate-400">Virtual folder</td>
                  <td className="hidden md:table-cell p-3 text-slate-400">—</td>
                  <td className="p-2.5 sm:p-3 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-0.5 sm:gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setShareTarget({ type: 'folder', id: folder.id, name: folder.name })
                        }
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="Share folder"
                      >
                        <Share2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRenameTarget({ type: 'folder', id: folder.id, name: folder.name })
                        }
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="Rename folder"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({ type: 'folder', id: folder.id, name: folder.name })
                        }
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-rose-500"
                        title="Delete folder"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {files.map((file) => {
                const { Icon: TypeIcon, iconClass } = getFileVisual(file.mimeType, file.extension);
                return (
                <tr key={file.id} className="hover:bg-indigo-500/5 transition-colors">
                  <td className="p-2.5 sm:p-3 align-top md:align-middle">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(file.id)}
                      onChange={() => toggleSelect(file.id)}
                      className="accent-indigo-600 mt-1 md:mt-0"
                    />
                  </td>
                  <td className="p-2.5 sm:p-3 font-medium min-w-0">
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      className="flex items-center gap-2 text-left hover:text-indigo-500 transition-colors max-w-full"
                    >
                      <TypeIcon className={`w-4 h-4 ${iconClass} shrink-0`} />
                      <span className="truncate max-w-[160px] sm:max-w-xs">{file.name}</span>
                    </button>
                    <div className="md:hidden text-xs text-zinc-500 mt-0.5 truncate max-w-[180px] sm:max-w-xs tabular-nums">
                      {formatBytes(file.sizeBytes)} · {file.storageAccountName}
                    </div>
                  </td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 tabular-nums">{formatBytes(file.sizeBytes)}</td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 text-xs">{file.storageAccountName}</td>
                  <td className="hidden md:table-cell p-3 text-zinc-500 text-xs">{formatRelativeTime(file.updatedAt)}</td>
                  <td className="p-2.5 sm:p-3 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-0.5 sm:gap-1 max-w-[130px] sm:max-w-none">
                      <button
                        type="button"
                        onClick={() => setPreviewFile(file)}
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="View"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <a
                        href={`/api/files/${file.id}/content?download=1`}
                        className="inline-block p-2 sm:p-1.5 text-slate-500 hover:text-cyan-500"
                        title="Download"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                      <button
                        type="button"
                        onClick={() => setShareTarget({ type: 'file', id: file.id, name: file.name })}
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="Share"
                      >
                        <Share2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMoveDestFolderId(file.folderId || '');
                          setMoveTargetIds([file.id]);
                        }}
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="Move"
                      >
                        <FolderInput className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRenameTarget({ type: 'file', id: file.id, name: file.name })
                        }
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-indigo-500"
                        title="Rename"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({ type: 'file', id: file.id, name: file.name })
                        }
                        className="p-2 sm:p-1.5 text-slate-500 hover:text-rose-500"
                        title="Move to Recycle Bin"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
          {folders.map((folder) => (
            <div
              key={folder.id}
              className="group relative min-w-0 p-3.5 sm:p-4 rounded-2xl glass-panel hover:border-indigo-400/50 transition-colors space-y-3"
            >
              <button
                type="button"
                onClick={() => {
                  setCurrentFolderId(folder.id);
                  setPage(1);
                }}
                className="w-full text-left space-y-2.5"
              >
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/15 to-cyan-500/15 border border-indigo-400/25 flex items-center justify-center">
                  <Folder className="w-5 h-5 text-indigo-500 dark:text-cyan-400" />
                </div>
                <div className="font-semibold text-sm truncate">{folder.name}</div>
              </button>
              <div className="flex items-center justify-end gap-1 pt-2 border-t border-zinc-200/50 dark:border-white/[0.06] sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={() =>
                    setShareTarget({ type: 'folder', id: folder.id, name: folder.name })
                  }
                  className="p-1.5 sm:p-1 rounded-lg text-zinc-400 hover:text-indigo-500"
                  title="Share"
                >
                  <Share2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setRenameTarget({ type: 'folder', id: folder.id, name: folder.name })
                  }
                  className="p-1.5 sm:p-1 rounded-lg text-zinc-400 hover:text-indigo-500"
                  title="Rename"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDeleteTarget({ type: 'folder', id: folder.id, name: folder.name })
                  }
                  className="p-1.5 sm:p-1 rounded-lg text-zinc-400 hover:text-rose-500"
                  title="Delete"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}

          {files.map((file) => {
            const { Icon: TypeIcon, iconClass, boxClass } = getFileVisual(file.mimeType, file.extension);
            const isSelected = selectedIds.has(file.id);
            return (
              <div
                key={file.id}
                className={`group min-w-0 p-3.5 sm:p-4 rounded-2xl glass-panel transition-colors flex flex-col justify-between space-y-2.5 ${
                  isSelected
                    ? 'border-indigo-500/60 ring-1 ring-indigo-500/40'
                    : 'hover:border-indigo-400/50'
                }`}
              >
                <div className="space-y-2.5 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors ${boxClass}`}
                      aria-label={`Preview ${file.name}`}
                    >
                      <TypeIcon className={`w-5 h-5 ${iconClass}`} />
                    </button>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(file.id)}
                      aria-label={`Select ${file.name}`}
                      className={`accent-indigo-600 w-4 h-4 mt-1 transition-opacity ${
                        isSelected ? 'opacity-100' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
                      }`}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewFile(file)}
                    className="font-semibold text-sm truncate text-left w-full hover:text-indigo-500 transition-colors"
                    title={file.name}
                  >
                    {file.name}
                  </button>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate tabular-nums">
                    {formatBytes(file.sizeBytes)} · {file.storageAccountName}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-zinc-200/50 dark:border-white/[0.06] sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
                  <div className="flex items-center gap-0.5 sm:gap-1">
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      className="p-1.5 sm:p-1 rounded-lg text-zinc-500 hover:text-indigo-500"
                      title="View"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    <a
                      href={`/api/files/${file.id}/content?download=1`}
                      className="p-1.5 sm:p-1 rounded-lg text-zinc-500 hover:text-cyan-500"
                      title="Download"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => setShareTarget({ type: 'file', id: file.id, name: file.name })}
                      className="p-1.5 sm:p-1 rounded-lg text-zinc-500 hover:text-indigo-500"
                      title="Share"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-0.5 sm:gap-1">
                    <button
                      type="button"
                      onClick={() => setRenameTarget({ type: 'file', id: file.id, name: file.name })}
                      className="p-1.5 sm:p-1 rounded-lg text-zinc-500 hover:text-indigo-500"
                      title="Rename"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget({ type: 'file', id: file.id, name: file.name })}
                      className="p-1.5 sm:p-1 rounded-lg text-zinc-500 hover:text-rose-500"
                      title="Move to Recycle Bin"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Server-side Pagination */}
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-2">
          <span>
            Showing page {page} of {totalPages} ({totalFiles} files)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl glass-panel disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl glass-panel disabled:opacity-40"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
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
          await reloadAll();
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Move to Recycle Bin"
        message={`Move "${deleteTarget?.name}" to the Recycle Bin?`}
        confirmLabel="Move to Bin"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          if (deleteTarget.type === 'bulk') {
            await apiRequest('/api/files/bulk', {
              method: 'POST',
              body: JSON.stringify({ action: 'delete', fileIds: Array.from(selectedIds) }),
            });
          } else if (deleteTarget.type === 'folder' && deleteTarget.id) {
            await apiRequest(`/api/folders/${deleteTarget.id}`, { method: 'DELETE' });
          } else if (deleteTarget.id) {
            await apiRequest(`/api/files/${deleteTarget.id}`, { method: 'DELETE' });
          }
          await reloadAll();
        }}
      />

      <Modal
        open={Boolean(moveTargetIds)}
        onClose={() => setMoveTargetIds(null)}
        title={`Move ${moveTargetIds?.length ?? 0} File(s)`}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Destination Folder
            </label>
            <select
              value={moveDestFolderId}
              onChange={(e) => setMoveDestFolderId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
            >
              <option value="">My Files (Root)</option>
              {allFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMoveTargetIds(null)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!moveTargetIds?.length) return;
                await apiRequest('/api/files/bulk', {
                  method: 'POST',
                  body: JSON.stringify({
                    action: 'move',
                    fileIds: moveTargetIds,
                    folderId: moveDestFolderId || null,
                  }),
                });
                setMoveTargetIds(null);
                await loadFiles();
              }}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold"
            >
              Move Here
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
