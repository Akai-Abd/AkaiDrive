import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { UploadStatus } from '@akaidrive/shared';
import { apiRequest } from '../lib/api';

export interface UploadTask {
  localId: string;
  idempotencyKey: string;
  uploadId?: string;
  file: File;
  folderId: string | null;
  storageAccountId: string | null;
  destinationName?: string;
  uploadedBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  status: UploadStatus;
  error?: string;
}

interface UploadContextValue {
  tasks: UploadTask[];
  enqueueFiles: (
    files: FileList | File[],
    options?: { folderId?: string | null; storageAccountId?: string | null; onDone?: () => void },
  ) => void;
  cancelTask: (localId: string) => Promise<void>;
  retryTask: (localId: string) => void;
  dismissCompleted: () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);
// 16 MiB chunks keep every request safely under Cloudflare's 100 MB limit & 100s timeout, aligned to Drive's 256 KiB multiple
const UPLOAD_CHUNK_SIZE = 16 * 1024 * 1024;

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const xhrMap = useRef(new Map<string, XMLHttpRequest>());
  const cancelledRef = useRef(new Set<string>());
  const doneCallbacks = useRef(new Map<string, () => void>());
  const activeCountRef = useRef(0);
  const pendingQueueRef = useRef<UploadTask[]>([]);
  const MAX_CONCURRENT = 3;

  const updateTask = useCallback((localId: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.localId === localId ? { ...t, ...patch } : t)));
  }, []);

  const runUploadRef = useRef<(task: UploadTask) => Promise<void>>(async () => {});

  const pumpQueue = useCallback(() => {
    while (activeCountRef.current < MAX_CONCURRENT && pendingQueueRef.current.length > 0) {
      const next = pendingQueueRef.current.shift()!;
      activeCountRef.current += 1;
      void runUploadRef.current(next).finally(() => {
        activeCountRef.current = Math.max(0, activeCountRef.current - 1);
        pumpQueue();
      });
    }
  }, []);

  const runUpload = useCallback(
    async (task: UploadTask) => {
      cancelledRef.current.delete(task.localId);
      updateTask(task.localId, { status: 'preparing', error: undefined, uploadedBytes: 0, speedBps: 0 });
      try {
        const init = await apiRequest<{
          uploadId: string;
          storageAccountName: string;
        }>('/api/uploads/init', {
          method: 'POST',
          body: JSON.stringify({
            fileName: task.file.name,
            mimeType: task.file.type || 'application/octet-stream',
            sizeBytes: task.file.size,
            folderId: task.folderId,
            storageAccountId: task.storageAccountId,
            idempotencyKey: task.idempotencyKey,
          }),
        });

        updateTask(task.localId, {
          uploadId: init.uploadId,
          destinationName: init.storageAccountName,
          status: 'uploading',
        });

        const totalBytes = task.file.size;
        const startedAt = Date.now();
        let offset = 0;

        do {
          if (cancelledRef.current.has(task.localId)) {
            throw new Error('ABORTED');
          }

          const end = Math.min(offset + UPLOAD_CHUNK_SIZE, totalBytes);
          const isFinal = end >= totalBytes;
          const slice = task.file.slice(offset, end);
          const chunkStart = offset;

          const sendChunkOnce = () =>
            new Promise<void>((resolve, reject) => {
              const xhr = new XMLHttpRequest();
              xhrMap.current.set(task.localId, xhr);

              xhr.open('PUT', `/api/uploads/${init.uploadId}/chunk`, true);
              xhr.withCredentials = true;
              xhr.setRequestHeader('Content-Type', 'application/octet-stream');
              xhr.setRequestHeader('x-chunk-start', String(chunkStart));
              xhr.setRequestHeader('x-chunk-final', isFinal ? '1' : '0');

              xhr.upload.onprogress = (evt) => {
                if (!evt.lengthComputable) return;
                const uploadedBytes = Math.min(totalBytes, chunkStart + evt.loaded);
                const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
                const speedBps = uploadedBytes / elapsedSec;
                const remaining = Math.max(0, totalBytes - uploadedBytes);
                const etaSeconds = speedBps > 0 ? Math.round(remaining / speedBps) : null;
                updateTask(task.localId, {
                  uploadedBytes,
                  speedBps,
                  etaSeconds,
                  status: uploadedBytes >= totalBytes ? 'processing' : 'uploading',
                });
              };

              xhr.onload = () => {
                xhrMap.current.delete(task.localId);
                if (xhr.status >= 200 && xhr.status < 300) {
                  resolve();
                } else {
                  let msg = `Upload failed (${xhr.status})`;
                  try {
                    const parsed = JSON.parse(xhr.responseText);
                    if (parsed?.error?.message) msg = parsed.error.message;
                  } catch {
                    // Use default message
                  }
                  const err = new Error(msg) as Error & { retryable?: boolean };
                  err.retryable = xhr.status === 429 || xhr.status === 502 || xhr.status === 503 || xhr.status === 504;
                  reject(err);
                }
              };

              xhr.onerror = () => {
                xhrMap.current.delete(task.localId);
                const err = new Error('Network error during upload') as Error & { retryable?: boolean };
                err.retryable = true;
                reject(err);
              };

              xhr.onabort = () => {
                xhrMap.current.delete(task.localId);
                reject(new Error('ABORTED'));
              };

              xhr.send(slice);
            });

          for (let attempt = 0; ; attempt++) {
            try {
              await sendChunkOnce();
              break;
            } catch (err) {
              const retryable = Boolean((err as { retryable?: boolean }).retryable);
              if (!retryable || attempt >= 2 || cancelledRef.current.has(task.localId)) {
                throw err;
              }
              await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            }
          }

          offset = end;
        } while (offset < totalBytes);

        updateTask(task.localId, {
          status: 'completed',
          uploadedBytes: task.file.size,
          etaSeconds: 0,
        });
        doneCallbacks.current.get(task.localId)?.();
        doneCallbacks.current.delete(task.localId);
      } catch (err) {
        doneCallbacks.current.delete(task.localId);
        const msg = err instanceof Error ? err.message : 'Upload failed';
        if (msg === 'ABORTED') {
          updateTask(task.localId, { status: 'cancelled', etaSeconds: null });
        } else {
          updateTask(task.localId, { status: 'failed', error: msg, etaSeconds: null });
        }
      }
    },
    [updateTask],
  );

  runUploadRef.current = runUpload;

  const enqueueFiles = useCallback(
    (
      fileList: FileList | File[],
      options?: { folderId?: string | null; storageAccountId?: string | null; onDone?: () => void },
    ) => {
      const arr = Array.from(fileList);
      const newTasks: UploadTask[] = arr.map((file) => {
        const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        if (options?.onDone) {
          doneCallbacks.current.set(localId, options.onDone);
        }
        return {
          localId,
          idempotencyKey: crypto.randomUUID(),
          file,
          folderId: options?.folderId ?? null,
          storageAccountId: options?.storageAccountId ?? null,
          uploadedBytes: 0,
          speedBps: 0,
          etaSeconds: null,
          status: 'queued',
        };
      });

      setTasks((prev) => [...newTasks, ...prev]);
      pendingQueueRef.current.push(...newTasks);
      pumpQueue();
    },
    [pumpQueue],
  );

  const cancelTask = useCallback(
    async (localId: string) => {
      cancelledRef.current.add(localId);
      doneCallbacks.current.delete(localId);
      pendingQueueRef.current = pendingQueueRef.current.filter((t) => t.localId !== localId);
      const xhr = xhrMap.current.get(localId);
      if (xhr) xhr.abort();
      const target = tasks.find((t) => t.localId === localId);
      if (target?.uploadId) {
        await apiRequest(`/api/uploads/${target.uploadId}/cancel`, { method: 'POST' }).catch(
          () => undefined,
        );
      }
      updateTask(localId, { status: 'cancelled' });
    },
    [tasks, updateTask],
  );

  const retryTask = useCallback(
    (localId: string) => {
      const target = tasks.find((t) => t.localId === localId);
      if (!target) return;
      cancelledRef.current.delete(localId);
      const previousUploadId = target.uploadId;
      const nextKey = previousUploadId ? crypto.randomUUID() : target.idempotencyKey;
      const nextTask = {
        ...target,
        uploadId: undefined,
        idempotencyKey: nextKey,
        status: 'queued' as const,
        error: undefined,
      };
      updateTask(localId, {
        uploadId: undefined,
        idempotencyKey: nextKey,
        status: 'queued',
        error: undefined,
      });
      if (previousUploadId) {
        void apiRequest(`/api/uploads/${previousUploadId}/cancel`, { method: 'POST' })
          .catch(() => undefined)
          .finally(() => {
            if (cancelledRef.current.has(localId)) return;
            pendingQueueRef.current.push(nextTask);
            pumpQueue();
          });
      } else {
        pendingQueueRef.current.push(nextTask);
        pumpQueue();
      }
    },
    [tasks, pumpQueue, updateTask],
  );

  const dismissCompleted = useCallback(() => {
    setTasks((prev) =>
      prev.filter((t) => t.status !== 'completed' && t.status !== 'cancelled'),
    );
  }, []);

  return (
    <UploadContext.Provider
      value={{ tasks, enqueueFiles, cancelTask, retryTask, dismissCompleted }}
    >
      {children}
    </UploadContext.Provider>
  );
}

export function useUploads() {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used within UploadProvider');
  return ctx;
}
