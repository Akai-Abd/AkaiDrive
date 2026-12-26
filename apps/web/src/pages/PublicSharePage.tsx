import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Download,
  Eye,
  File as FileIcon,
  Folder,
  Loader2,
  Lock,
  Moon,
  Sun,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import { useParams } from 'react-router-dom';
import { getPreviewKind } from '@akaidrive/shared';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { Alert, Badge, Button } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { uploadFileInChunks } from '../lib/chunk-uploader';
import { formatBytes } from '../lib/format';

interface PublicFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

interface PublicShareResponse {
  locked: boolean;
  type: 'file' | 'folder';
  mode?: 'view' | 'upload';
  allowDownload: boolean;
  maxFileSizeBytes?: number | null;
  maxTotalBytes?: number | null;
  uploadedTotalBytes?: number;
  remainingTotalBytes?: number | null;
  maxDownloads?: number | null;
  remainingDownloads?: number | null;
  file?: PublicFile;
  rootFolder?: { id: string; name: string };
  currentFolderId?: string;
  folders?: Array<{ id: string; name: string; parentId: string | null }>;
  files?: PublicFile[];
}

interface RequestUploadItem {
  id: string;
  name: string;
  sizeBytes: number;
  uploadedBytes: number;
  status: 'preparing' | 'uploading' | 'processing' | 'completed' | 'error' | 'cancelled';
  error?: string;
}

const EMPTY_FOLDER_TRAIL: Array<{ id: string; name: string }> = [];

function ShareHeader({
  theme,
  onToggleTheme,
  subtitle,
}: {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  subtitle?: string;
}) {
  return (
    <header className="flex items-center justify-between gap-2 glass-panel rounded-2xl px-4 sm:px-5 py-3 sm:py-3.5">
      <div className="flex items-center gap-2.5 font-bold">
        <img
          src="/logo.png"
          alt="AkaiDrive"
          className="w-7 h-7 rounded-lg object-contain shrink-0"
        />
        <span>AkaiDrive Shared</span>
      </div>
      <div className="flex items-center gap-3">
        {subtitle && (
          <span className="hidden sm:inline text-xs text-zinc-500 dark:text-zinc-400">
            {subtitle}
          </span>
        )}
        <button
          type="button"
          onClick={onToggleTheme}
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-300 hover:border-indigo-400/60 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70"
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Moon className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}

export function PublicSharePage({ embed = false }: { embed?: boolean }) {
  const { token } = useParams<{ token: string }>();
  const { theme, toggleTheme } = useAuth();
  const passwordId = useId();
  const imgRef = useRef<HTMLImageElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const loadControllerRef = useRef<AbortController | null>(null);
  const loadRequestIdRef = useRef(0);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const uploadIdsRef = useRef<Map<string, string>>(new Map());
  const cancelledItemsRef = useRef<Set<string>>(new Set());
  const pendingUploadsRef = useRef<Array<{ itemId: string; file: File }>>([]);
  const activeUploadsRef = useRef(0);
  const reservedBytesRef = useRef<Map<string, number>>(new Map());
  const MAX_CONCURRENT_REQUEST_UPLOADS = 3;

  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [folderState, setFolderState] = useState<{
    token: string | undefined;
    trail: Array<{ id: string; name: string }>;
  }>({ token, trail: EMPTY_FOLDER_TRAIL });
  const [password, setPassword] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<PublicFile | null>(null);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textError, setTextError] = useState('');
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadItems, setUploadItems] = useState<RequestUploadItem[]>([]);

  const folderTrail = folderState.token === token ? folderState.trail : EMPTY_FOLDER_TRAIL;
  const folderId = folderTrail.length > 0 ? folderTrail[folderTrail.length - 1].id : null;

  useEffect(() => {
    setFolderState({ token, trail: EMPTY_FOLDER_TRAIL });
    setPreview(null);
    setError('');
    for (const controller of uploadControllersRef.current.values()) {
      controller.abort();
    }
    uploadControllersRef.current.clear();
    uploadIdsRef.current.clear();
    cancelledItemsRef.current.clear();
    pendingUploadsRef.current = [];
    activeUploadsRef.current = 0;
    reservedBytesRef.current.clear();
    dragCounterRef.current = 0;
    setIsDragging(false);
    setUploadItems([]);
  }, [token]);

  useEffect(() => {
    const controllers = uploadControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const refreshMeta = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest<PublicShareResponse>(
        `/api/public/shares/${encodeURIComponent(token)}`,
      );
      setData(res);
    } catch {
      // Keep current view state if silent refresh fails
    }
  }, [token]);

  const runRequestUploadRef = useRef<(itemId: string, file: File) => void>(() => {});

  const pumpRequestQueue = useCallback(() => {
    while (
      activeUploadsRef.current < MAX_CONCURRENT_REQUEST_UPLOADS &&
      pendingUploadsRef.current.length > 0
    ) {
      const next = pendingUploadsRef.current.shift()!;
      if (cancelledItemsRef.current.has(next.itemId)) {
        reservedBytesRef.current.delete(next.itemId);
        continue;
      }
      activeUploadsRef.current += 1;
      runRequestUploadRef.current(next.itemId, next.file);
    }
  }, []);

  const runRequestUpload = useCallback(
    (itemId: string, file: File) => {
      if (!token) {
        activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
        reservedBytesRef.current.delete(itemId);
        return;
      }
      const controller = new AbortController();
      uploadControllersRef.current.set(itemId, controller);
      const encodedToken = encodeURIComponent(token);

      void uploadFileInChunks({
        file,
        initUrl: `/api/public/requests/${encodedToken}/init`,
        chunkUrl: (uploadId) =>
          `/api/public/requests/${encodedToken}/chunk/${encodeURIComponent(uploadId)}`,
        cancelUrl: (uploadId) =>
          `/api/public/requests/${encodedToken}/cancel/${encodeURIComponent(uploadId)}`,
        initBody: {
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
        },
        allowFailover: true,
        withCredentials: true,
        idempotencyKey: crypto.randomUUID(),
        signal: controller.signal,
        onStatusChange: (status) => {
          setUploadItems((prev) =>
            prev.map((item) => (item.id === itemId ? { ...item, status } : item)),
          );
        },
        onProgress: (progress) => {
          if (progress.uploadId) {
            uploadIdsRef.current.set(itemId, progress.uploadId);
          } else {
            uploadIdsRef.current.delete(itemId);
          }
          setUploadItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? { ...item, uploadedBytes: progress.uploadedBytes }
                : item,
            ),
          );
        },
      })
        .then(() => {
          uploadControllersRef.current.delete(itemId);
          uploadIdsRef.current.delete(itemId);
          reservedBytesRef.current.delete(itemId);
          if (cancelledItemsRef.current.has(itemId)) {
            setUploadItems((prev) =>
              prev.map((item) => (item.id === itemId ? { ...item, status: 'cancelled' } : item)),
            );
            return;
          }
          setUploadItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? { ...item, status: 'completed', uploadedBytes: file.size }
                : item,
            ),
          );
          void refreshMeta();
        })
        .catch((err) => {
          uploadControllersRef.current.delete(itemId);
          uploadIdsRef.current.delete(itemId);
          reservedBytesRef.current.delete(itemId);
          const aborted =
            controller.signal.aborted ||
            cancelledItemsRef.current.has(itemId) ||
            (err instanceof Error && err.message === 'ABORTED');
          if (aborted) return;
          setUploadItems((prev) =>
            prev.map((item) =>
              item.id === itemId
                ? {
                    ...item,
                    status: 'error',
                    error: err instanceof Error ? err.message : 'Upload failed',
                  }
                : item,
            ),
          );
          void refreshMeta();
        })
        .finally(() => {
          activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
          pumpRequestQueue();
        });
    },
    [token, refreshMeta, pumpRequestQueue],
  );

  runRequestUploadRef.current = runRequestUpload;

  const cancelRequestUpload = useCallback(
    (itemId: string) => {
      cancelledItemsRef.current.add(itemId);
      reservedBytesRef.current.delete(itemId);
      pendingUploadsRef.current = pendingUploadsRef.current.filter((item) => item.itemId !== itemId);
      const controller = uploadControllersRef.current.get(itemId);
      if (controller) {
        // chunk-uploader handles POST cancelUrl on abort; avoid double-POSTing cancel.
        controller.abort();
        uploadControllersRef.current.delete(itemId);
        uploadIdsRef.current.delete(itemId);
        setUploadItems((prev) =>
          prev.map((item) => (item.id === itemId ? { ...item, status: 'cancelled' } : item)),
        );
        window.setTimeout(() => {
          void refreshMeta();
        }, 250);
        return;
      }
      const serverUploadId = uploadIdsRef.current.get(itemId);
      uploadIdsRef.current.delete(itemId);
      if (token && serverUploadId) {
        void fetch(
          `/api/public/requests/${encodeURIComponent(token)}/cancel/${encodeURIComponent(serverUploadId)}`,
          { method: 'POST', credentials: 'include' },
        )
          .catch(() => undefined)
          .finally(() => {
            void refreshMeta();
          });
      }
      setUploadItems((prev) =>
        prev.map((item) => (item.id === itemId ? { ...item, status: 'cancelled' } : item)),
      );
    },
    [token, refreshMeta],
  );

  const enqueueRequestFiles = useCallback(
    (fileList: FileList | File[]) => {
      if (!token || !data || data.mode !== 'upload') return;
      const filesToUpload = Array.from(fileList);
      if (filesToUpload.length === 0) return;

      let inflightReserved = 0;
      for (const bytes of reservedBytesRef.current.values()) {
        inflightReserved += bytes;
      }

      const queuedNow: Array<{ itemId: string; file: File }> = [];
      const newItems: RequestUploadItem[] = [];

      for (const file of filesToUpload) {
        const itemId = crypto.randomUUID();
        if (
          data.maxFileSizeBytes !== undefined &&
          data.maxFileSizeBytes !== null &&
          file.size > data.maxFileSizeBytes
        ) {
          newItems.push({
            id: itemId,
            name: file.name,
            sizeBytes: file.size,
            uploadedBytes: 0,
            status: 'error',
            error: `Exceeds max file size (${formatBytes(data.maxFileSizeBytes)})`,
          });
          continue;
        }

        if (data.remainingTotalBytes !== undefined && data.remainingTotalBytes !== null) {
          const effectiveRemaining = Math.max(0, data.remainingTotalBytes - inflightReserved);
          if (file.size > effectiveRemaining) {
            newItems.push({
              id: itemId,
              name: file.name,
              sizeBytes: file.size,
              uploadedBytes: 0,
              status: 'error',
              error: `Exceeds remaining upload space (${formatBytes(effectiveRemaining)})`,
            });
            continue;
          }
          inflightReserved += file.size;
          reservedBytesRef.current.set(itemId, file.size);
        }

        newItems.push({
          id: itemId,
          name: file.name,
          sizeBytes: file.size,
          uploadedBytes: 0,
          status: 'preparing',
        });
        queuedNow.push({ itemId, file });
      }

      if (newItems.length > 0) {
        setUploadItems((prev) => [...newItems, ...prev]);
      }
      if (queuedNow.length > 0) {
        pendingUploadsRef.current.push(...queuedNow);
        pumpRequestQueue();
      }
    },
    [token, data, pumpRequestQueue],
  );

  const load = useCallback(async () => {
    if (!token) return;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    const requestId = ++loadRequestIdRef.current;

    setLoading(true);
    setError('');
    try {
      const q = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
      const res = await apiRequest<PublicShareResponse>(
        `/api/public/shares/${encodeURIComponent(token)}${q}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || requestId !== loadRequestIdRef.current) return;
      setData(res);
    } catch (err) {
      if (controller.signal.aborted || requestId !== loadRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to open share link');
      setData((prev) =>
        folderId && prev && prev.type === 'folder' && !prev.locked ? prev : null,
      );
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [token, folderId]);

  useEffect(() => {
    void load();
    return () => {
      loadControllerRef.current?.abort();
    };
  }, [load]);

  const inlineFile = data && !data.locked && data.type === 'file' ? data.file ?? null : null;
  const inlineKind = inlineFile ? getPreviewKind(inlineFile.mimeType, inlineFile.name) : 'other';
  const inlineContentUrl =
    inlineFile && token
      ? `/api/public/shares/${encodeURIComponent(token)}/content?fileId=${encodeURIComponent(inlineFile.id)}`
      : '';

  useEffect(() => {
    setTextBody(null);
    setTextError('');

    if (inlineKind !== 'text' || !inlineContentUrl) return;

    const controller = new AbortController();
    fetch(inlineContentUrl, {
      credentials: 'include',
      headers: { Range: 'bytes=0-524287' },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
        return res.text();
      })
      .then((txt) => {
        if (!controller.signal.aborted) setTextBody(txt);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setTextError(err instanceof Error ? err.message : 'Unable to preview text');
      });

    return () => {
      controller.abort();
    };
  }, [inlineKind, inlineContentUrl]);

  useEffect(() => {
    setImgError('');
    if (inlineKind !== 'image' || !inlineContentUrl) {
      setImgLoading(false);
      return;
    }
    const alreadyLoaded = Boolean(imgRef.current?.complete && imgRef.current.naturalWidth > 0);
    setImgLoading(!alreadyLoaded);
  }, [inlineKind, inlineContentUrl]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || unlockBusy) return;
    setUnlockBusy(true);
    setError('');
    try {
      await apiRequest(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setPassword('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect password');
    } finally {
      setUnlockBusy(false);
    }
  };

  if (loading) {
    return (
      <div
        role="status"
        className="min-h-dvh flex items-center justify-center gap-2 text-sm bg-zinc-50 dark:bg-[#09090b] text-zinc-500 dark:text-zinc-400"
      >
        <Loader2 className="w-4 h-4 animate-spin text-indigo-500" aria-hidden="true" />
        <span>Loading shared content...</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className={`min-h-dvh flex flex-col ${
          embed ? 'p-2.5 sm:p-3' : 'p-3.5 sm:p-6 md:p-10'
        } bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100`}
      >
        {!embed && (
          <div className="max-w-5xl w-full mx-auto">
            <ShareHeader theme={theme} onToggleTheme={toggleTheme} />
          </div>
        )}
        <div className="flex-1 flex items-center justify-center py-6">
          <div className="glass-panel rounded-2xl p-8 max-w-md w-full text-center space-y-3">
            <h1 className="text-lg font-bold">Share Unavailable</h1>
            <Alert tone="error">{error || 'This link is invalid or expired.'}</Alert>
            <div className="pt-1 flex justify-center">
              <Button variant="secondary" size="sm" onClick={() => void load()}>
                Retry
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (data.locked) {
    return (
      <div
        className={`min-h-dvh flex flex-col ${
          embed ? 'p-2.5 sm:p-3' : 'p-3.5 sm:p-6 md:p-10'
        } bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100`}
      >
        {!embed && (
          <div className="max-w-5xl w-full mx-auto">
            <ShareHeader theme={theme} onToggleTheme={toggleTheme} />
          </div>
        )}
        <div className="flex-1 flex items-center justify-center py-6">
          <form onSubmit={(e) => void unlock(e)} className="glass-panel rounded-2xl p-7 max-w-sm w-full space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                <Lock className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-bold">
                  {data.mode === 'upload' ? 'Protected Upload Request' : 'Protected Share'}
                </h1>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {data.mode === 'upload'
                    ? 'Enter the password to upload files'
                    : 'Enter the share password to continue'}
                </p>
              </div>
            </div>
            {error && <Alert tone="error">{error}</Alert>}
            <div>
              <label
                htmlFor={passwordId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Password
              </label>
              <input
                id={passwordId}
                type="password"
                required
                autoComplete="off"
                placeholder="Share password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <Button type="submit" variant="primary" loading={unlockBusy} className="w-full">
              {unlockBusy ? 'Unlocking...' : 'Unlock'}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  const contentUrlFor = (fileId: string, download = false) =>
    `/api/public/shares/${encodeURIComponent(token || '')}/content?fileId=${encodeURIComponent(fileId)}${
      download ? '&download=1' : ''
    }`;

  const downloadsExhausted =
    data.maxDownloads !== undefined &&
    data.maxDownloads !== null &&
    data.remainingDownloads !== undefined &&
    data.remainingDownloads !== null &&
    data.remainingDownloads <= 0;

  return (
    <div
      className={`min-h-dvh ${
        embed ? 'p-2.5 sm:p-3' : 'p-3.5 sm:p-6 md:p-10'
      } bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100`}
    >
      <div className="max-w-5xl mx-auto space-y-4 sm:space-y-5">
        {!embed && (
          <ShareHeader
            theme={theme}
            onToggleTheme={toggleTheme}
            subtitle={
              data.mode === 'upload'
                ? 'Upload Drop-Zone'
                : data.allowDownload
                  ? 'View & Download'
                  : 'View only'
            }
          />
        )}

        {data.mode === 'upload' ? (
          <div className="glass-panel rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg sm:text-xl font-bold break-words">
                    {data.rootFolder?.name || 'Upload Drop-Zone'}
                  </h1>
                  <Badge tone="indigo">Drop-Zone</Badge>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Files you upload are sent privately into this folder. Existing contents are never shown.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {data.maxFileSizeBytes !== undefined && data.maxFileSizeBytes !== null && (
                  <Badge tone="neutral">Max {formatBytes(data.maxFileSizeBytes)} / file</Badge>
                )}
                {data.remainingTotalBytes !== undefined && data.remainingTotalBytes !== null && (
                  <Badge tone={data.remainingTotalBytes > 0 ? 'success' : 'warning'}>
                    {formatBytes(data.remainingTotalBytes)} remaining
                  </Badge>
                )}
              </div>
            </div>

            <div
              onDragEnter={(e) => {
                e.preventDefault();
                dragCounterRef.current += 1;
                setIsDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
                if (dragCounterRef.current === 0) {
                  setIsDragging(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                dragCounterRef.current = 0;
                setIsDragging(false);
                const dataItems = e.dataTransfer.items ? Array.from(e.dataTransfer.items) : [];
                const droppedFiles: File[] = [];
                const rejectedDirs: RequestUploadItem[] = [];

                if (dataItems.length > 0 && dataItems.some((item) => typeof item.webkitGetAsEntry === 'function')) {
                  for (const item of dataItems) {
                    if (item.kind !== 'file') continue;
                    const entry = item.webkitGetAsEntry?.();
                    if (entry?.isDirectory) {
                      rejectedDirs.push({
                        id: crypto.randomUUID(),
                        name: entry.name || 'Folder',
                        sizeBytes: 0,
                        uploadedBytes: 0,
                        status: 'error',
                        error: 'Folders cannot be dropped directly. Please select files or upload a ZIP.',
                      });
                      continue;
                    }
                    const file = item.getAsFile();
                    if (file) droppedFiles.push(file);
                  }
                } else if (e.dataTransfer.files?.length) {
                  droppedFiles.push(...Array.from(e.dataTransfer.files));
                }

                if (rejectedDirs.length > 0) {
                  setUploadItems((prev) => [...rejectedDirs, ...prev]);
                }
                if (droppedFiles.length > 0) {
                  enqueueRequestFiles(droppedFiles);
                }
              }}
              className={`rounded-2xl border-2 border-dashed p-8 sm:p-10 text-center space-y-3 transition-colors ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-500/10'
                  : 'border-zinc-300 dark:border-white/15 bg-zinc-50/70 dark:bg-zinc-900/40'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    enqueueRequestFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <div className="mx-auto w-11 h-11 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <UploadCloud className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold">Drag and drop files here</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Large files are uploaded automatically in resumable chunks.
                </p>
              </div>
              <div className="pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={
                    data.remainingTotalBytes !== undefined &&
                    data.remainingTotalBytes !== null &&
                    data.remainingTotalBytes <= 0
                  }
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose Files
                </Button>
              </div>
            </div>

            {uploadItems.length > 0 && (
              <div aria-live="polite" className="space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Uploads
                </h2>
                <ul className="divide-y divide-zinc-200/70 dark:divide-white/10 rounded-xl border border-zinc-200/80 dark:border-white/10 overflow-hidden">
                  {uploadItems.map((item) => {
                    const pct =
                      item.sizeBytes > 0
                        ? Math.min(100, Math.round((item.uploadedBytes / item.sizeBytes) * 100))
                        : item.status === 'completed'
                          ? 100
                          : 0;
                    const active =
                      item.status === 'preparing' ||
                      item.status === 'uploading' ||
                      item.status === 'processing';
                    return (
                      <li
                        key={item.id}
                        className="p-3 sm:p-3.5 bg-white/70 dark:bg-zinc-900/40 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <div className="flex items-center gap-2 min-w-0">
                            {item.status === 'completed' ? (
                              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" aria-hidden="true" />
                            ) : item.status === 'error' || item.status === 'cancelled' ? (
                              <XCircle className="w-4 h-4 shrink-0 text-rose-500" aria-hidden="true" />
                            ) : (
                              <Loader2 className="w-4 h-4 shrink-0 animate-spin text-indigo-500" aria-hidden="true" />
                            )}
                            <span className="truncate font-medium">{item.name}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                            <span className="tabular-nums">
                              {item.status === 'completed'
                                ? formatBytes(item.sizeBytes)
                                : item.status === 'cancelled'
                                  ? 'Cancelled'
                                  : item.status === 'error'
                                    ? 'Failed'
                                    : `${pct}%`}
                            </span>
                            {active && (
                              <button
                                type="button"
                                onClick={() => cancelRequestUpload(item.id)}
                                aria-label={`Cancel ${item.name}`}
                                className="p-1 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        {active && (
                          <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-white/10 overflow-hidden">
                            <div
                              className="h-full bg-indigo-500 transition-all duration-150"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                        {item.error && (
                          <p className="text-xs text-rose-600 dark:text-rose-400">{item.error}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        ) : data.type === 'file' && data.file ? (
          <div className="glass-panel rounded-2xl p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold break-words">{data.file.name}</h1>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {formatBytes(data.file.sizeBytes)} · {data.file.mimeType}
                </p>
              </div>
              {data.allowDownload &&
                (downloadsExhausted ? (
                  <Badge tone="warning">Download limit reached</Badge>
                ) : (
                  <a
                    href={contentUrlFor(data.file.id, true)}
                    className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm transition-colors"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" /> Download
                  </a>
                ))}
            </div>

            {(() => {
              const kind = inlineKind;
              if (kind === 'image') {
                return imgError ? (
                  <div className="max-w-md mx-auto w-full space-y-3 py-6">
                    <Alert tone="error">{imgError}</Alert>
                    {data.allowDownload && !downloadsExhausted && (
                      <div className="flex justify-center">
                        <a
                          href={contentUrlFor(data.file.id, true)}
                          className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm transition-colors"
                        >
                          <Download className="w-4 h-4" aria-hidden="true" /> Download File
                        </a>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="relative rounded-xl overflow-hidden bg-zinc-100/80 dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-white/10 p-3 flex justify-center min-h-[200px]">
                    {imgLoading && (
                      <div
                        role="status"
                        className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 pointer-events-none"
                      >
                        <Loader2 className="w-5 h-5 animate-spin text-indigo-500" aria-hidden="true" />
                        <span>Loading image...</span>
                      </div>
                    )}
                    <img
                      key={inlineContentUrl}
                      ref={imgRef}
                      src={inlineContentUrl}
                      alt={data.file.name}
                      onLoad={() => setImgLoading(false)}
                      onError={() => {
                        setImgLoading(false);
                        setImgError('Unable to load image preview.');
                      }}
                      className={`max-h-[70vh] object-contain rounded-lg transition-opacity duration-200 ${
                        imgLoading ? 'opacity-0' : 'opacity-100'
                      }`}
                    />
                  </div>
                );
              }
              if (kind === 'video') {
                return (
                  <div className="rounded-xl overflow-hidden bg-black p-3 flex justify-center">
                    <video
                      src={inlineContentUrl}
                      controls
                      playsInline
                      className="max-h-[70vh] w-full rounded-lg"
                    />
                  </div>
                );
              }
              if (kind === 'audio') {
                return (
                  <div className="p-6 flex justify-center">
                    <audio src={inlineContentUrl} controls className="w-full max-w-md" />
                  </div>
                );
              }
              if (kind === 'pdf') {
                return (
                  <div className="rounded-xl overflow-hidden bg-zinc-100/80 dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-white/10 p-3 flex justify-center">
                    <iframe
                      src={inlineContentUrl}
                      title={data.file.name}
                      className="w-full h-[70vh] bg-white rounded-lg border border-zinc-200 dark:border-white/10"
                    />
                  </div>
                );
              }
              if (kind === 'text') {
                if (textError) {
                  return (
                    <div className="max-w-md mx-auto w-full space-y-3 py-6">
                      <Alert tone="error">{textError}</Alert>
                      {data.allowDownload && !downloadsExhausted && (
                        <div className="flex justify-center">
                          <a
                            href={contentUrlFor(data.file.id, true)}
                            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm transition-colors"
                          >
                            <Download className="w-4 h-4" aria-hidden="true" /> Download File
                          </a>
                        </div>
                      )}
                    </div>
                  );
                }
                if (textBody === null) {
                  return (
                    <div
                      role="status"
                      className="py-12 flex items-center justify-center gap-2 text-sm text-zinc-500 dark:text-zinc-400"
                    >
                      <Loader2 className="w-5 h-5 animate-spin text-indigo-500" aria-hidden="true" />
                      <span>Loading document preview...</span>
                    </div>
                  );
                }
                return (
                  <pre className="w-full max-h-[70vh] overflow-auto p-4 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-100 font-mono text-xs whitespace-pre-wrap break-words">
                    {textBody}
                  </pre>
                );
              }
              return (
                <div className="p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  Inline preview is not available for this file type.
                </div>
              );
            })()}
          </div>
        ) : (
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <nav aria-label="Shared folder path" className="flex flex-wrap items-center gap-1 text-sm min-w-0">
                <button
                  type="button"
                  onClick={() => setFolderState({ token, trail: EMPTY_FOLDER_TRAIL })}
                  aria-current={folderTrail.length === 0 ? 'page' : undefined}
                  className={`font-bold hover:underline cursor-pointer ${
                    folderTrail.length === 0
                      ? 'text-zinc-900 dark:text-zinc-100'
                      : 'text-indigo-600 dark:text-cyan-400'
                  }`}
                >
                  {data.rootFolder?.name || 'Shared Folder'}
                </button>
                {folderTrail.map((crumb, index) => {
                  const isLast = index === folderTrail.length - 1;
                  return (
                    <React.Fragment key={crumb.id}>
                      <ChevronRight
                        className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0"
                        aria-hidden="true"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setFolderState((prev) => ({
                            token,
                            trail: (prev.token === token ? prev.trail : EMPTY_FOLDER_TRAIL).slice(
                              0,
                              index + 1,
                            ),
                          }))
                        }
                        aria-current={isLast ? 'page' : undefined}
                        className={`truncate max-w-[180px] sm:max-w-[260px] hover:underline cursor-pointer ${
                          isLast
                            ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                            : 'font-medium text-indigo-600 dark:text-cyan-400'
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  );
                })}
              </nav>

              {data.type === 'folder' && data.allowDownload &&
                (downloadsExhausted ? (
                  <Badge tone="warning">Download limit reached</Badge>
                ) : (
                  <a
                    href={`/api/public/shares/${encodeURIComponent(token || '')}/download-zip${
                      folderId ? `?folderId=${encodeURIComponent(folderId)}` : ''
                    }`}
                    className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-semibold shadow-sm transition-colors shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download Folder (.zip)</span>
                  </a>
                ))}
            </div>

            {error ? (
              <div className="space-y-3 py-2">
                <Alert tone="error">{error}</Alert>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setError('');
                      setFolderState({ token, trail: EMPTY_FOLDER_TRAIL });
                    }}
                  >
                    Back to root
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => void load()}>
                    Retry
                  </Button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-zinc-200/70 dark:divide-white/10">
                {data.folders?.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() =>
                      setFolderState((prev) => {
                        const base = prev.token === token ? prev.trail : EMPTY_FOLDER_TRAIL;
                        const existingIndex = base.findIndex((item) => item.id === f.id);
                        const trail =
                          existingIndex !== -1
                            ? base.slice(0, existingIndex + 1)
                            : [...base, { id: f.id, name: f.name }];
                        return { token, trail };
                      })
                    }
                    className="w-full py-2.5 flex items-center gap-2.5 text-left hover:text-indigo-600 dark:hover:text-indigo-400 text-sm font-medium cursor-pointer"
                  >
                    <Folder className="w-4 h-4 text-indigo-500 shrink-0" aria-hidden="true" />
                    <span className="truncate">{f.name}</span>
                  </button>
                ))}
                {data.files?.map((f) => (
                  <div
                    key={f.id}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileIcon className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                      <span className="truncate font-medium">{f.name}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs pl-6 sm:pl-0">
                      <span className="text-zinc-500 dark:text-zinc-400">
                        {formatBytes(f.sizeBytes)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPreview(f)}
                        className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-0 px-2 sm:px-0 text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" /> View
                      </button>
                      {data.allowDownload && !downloadsExhausted && (
                        <a
                          href={contentUrlFor(f.id, true)}
                          className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-0 px-2 sm:px-0 text-cyan-600 dark:text-cyan-400 hover:underline"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" /> Download
                        </a>
                      )}
                    </div>
                  </div>
                ))}
                {!data.folders?.length && !data.files?.length && (
                  <p className="py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                    This shared folder is empty.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <FilePreviewModal
        file={preview}
        contentUrl={preview ? contentUrlFor(preview.id) : ''}
        downloadUrl={preview ? contentUrlFor(preview.id, true) : undefined}
        allowDownload={data.allowDownload && !downloadsExhausted}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}
