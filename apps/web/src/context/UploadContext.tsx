import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { UploadStatus } from '@akaidrive/shared';
import { apiRequest } from '../lib/api';
import { uploadFileInChunks } from '../lib/chunk-uploader';
import { useToast } from './ToastContext';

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

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const tasksRef = useRef<UploadTask[]>([]);
  tasksRef.current = tasks;
  const abortMap = useRef(new Map<string, AbortController>());
  const uploadIdMap = useRef(new Map<string, string>());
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
      const controller = new AbortController();
      abortMap.current.set(task.localId, controller);
      let lastDestinationName: string | undefined;

      updateTask(task.localId, { status: 'preparing', error: undefined, uploadedBytes: 0, speedBps: 0 });
      try {
        const result = await uploadFileInChunks({
          file: task.file,
          initUrl: '/api/uploads/init',
          chunkUrl: (uploadId) => `/api/uploads/${uploadId}/chunk`,
          cancelUrl: (uploadId) => `/api/uploads/${uploadId}/cancel`,
          initBody: {
            fileName: task.file.name,
            mimeType: task.file.type || 'application/octet-stream',
            sizeBytes: task.file.size,
            folderId: task.folderId,
            storageAccountId: task.storageAccountId,
          },
          idempotencyKey: task.idempotencyKey,
          allowFailover: task.storageAccountId === null,
          maxFailovers: 2,
          signal: controller.signal,
          onStatusChange: (status) => {
            updateTask(task.localId, { status });
          },
          onFailover: ({ nextDestinationName }) => {
            const prevName = lastDestinationName || 'Storage account';
            const nextName = nextDestinationName || 'another destination';
            toast.info(`${prevName} unavailable — rerouted to ${nextName}`);
          },
          onProgress: (progress) => {
            if (progress.destinationName) {
              lastDestinationName = progress.destinationName;
            }
            if (progress.uploadId) {
              uploadIdMap.current.set(task.localId, progress.uploadId);
            } else {
              uploadIdMap.current.delete(task.localId);
            }
            const patch: Partial<UploadTask> = {
              uploadedBytes: progress.uploadedBytes,
              speedBps: progress.speedBps,
              etaSeconds: progress.etaSeconds,
            };
            if (progress.destinationName !== undefined) {
              patch.destinationName = progress.destinationName;
            }
            if (progress.uploadId !== undefined) {
              patch.uploadId = progress.uploadId;
            }
            updateTask(task.localId, patch);
          },
        });

        uploadIdMap.current.delete(task.localId);
        if (cancelledRef.current.has(task.localId)) {
          doneCallbacks.current.delete(task.localId);
          updateTask(task.localId, { status: 'cancelled', etaSeconds: null });
          return;
        }
        updateTask(task.localId, {
          uploadId: result.uploadId,
          status: 'completed',
          uploadedBytes: task.file.size,
          etaSeconds: 0,
        });
        doneCallbacks.current.get(task.localId)?.();
        doneCallbacks.current.delete(task.localId);
      } catch (err) {
        doneCallbacks.current.delete(task.localId);
        const msg = err instanceof Error ? err.message : 'Upload failed';
        if (msg === 'ABORTED' || cancelledRef.current.has(task.localId)) {
          updateTask(task.localId, { status: 'cancelled', etaSeconds: null });
        } else {
          updateTask(task.localId, { status: 'failed', error: msg, etaSeconds: null });
        }
      } finally {
        abortMap.current.delete(task.localId);
      }
    },
    [toast, updateTask],
  );

  runUploadRef.current = runUpload;

  const enqueueFiles = useCallback(
    (
      fileList: FileList | File[],
      options?: { folderId?: string | null; storageAccountId?: string | null; onDone?: () => void },
    ) => {
      const arr = Array.from(fileList);
      const newTasks: UploadTask[] = arr.map((file) => {
        const localId = crypto.randomUUID();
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
      const controller = abortMap.current.get(localId);
      if (controller) {
        // chunk-uploader handles POST cancelUrl when aborted; avoid double-POSTing cancel.
        controller.abort();
        uploadIdMap.current.delete(localId);
        updateTask(localId, { status: 'cancelled', etaSeconds: null });
        return;
      }
      const target = tasksRef.current.find((t) => t.localId === localId);
      const uploadId = uploadIdMap.current.get(localId) ?? target?.uploadId;
      uploadIdMap.current.delete(localId);
      if (uploadId) {
        await apiRequest(`/api/uploads/${uploadId}/cancel`, { method: 'POST' }).catch(
          () => undefined,
        );
      }
      updateTask(localId, { status: 'cancelled', etaSeconds: null });
    },
    [updateTask],
  );

  const retryTask = useCallback(
    (localId: string) => {
      const target = tasksRef.current.find((t) => t.localId === localId);
      if (!target) return;
      cancelledRef.current.delete(localId);
      const previousUploadId = uploadIdMap.current.get(localId) ?? target.uploadId;
      uploadIdMap.current.delete(localId);
      const nextKey = previousUploadId ? crypto.randomUUID() : target.idempotencyKey;
      const nextTask = {
        ...target,
        uploadId: undefined,
        destinationName: undefined,
        idempotencyKey: nextKey,
        uploadedBytes: 0,
        speedBps: 0,
        etaSeconds: null,
        status: 'queued' as const,
        error: undefined,
      };
      updateTask(localId, {
        uploadId: undefined,
        destinationName: undefined,
        idempotencyKey: nextKey,
        uploadedBytes: 0,
        speedBps: 0,
        etaSeconds: null,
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
    [pumpQueue, updateTask],
  );

  const dismissCompleted = useCallback(() => {
    setTasks((prev) =>
      prev.filter((t) => t.status !== 'completed' && t.status !== 'cancelled'),
    );
  }, []);

  useEffect(() => {
    const hasActive = tasks.some(
      (t) =>
        t.status === 'queued' ||
        t.status === 'preparing' ||
        t.status === 'uploading' ||
        t.status === 'processing',
    );
    if (!hasActive) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [tasks]);

  const contextValue = useMemo(
    () => ({ tasks, enqueueFiles, cancelTask, retryTask, dismissCompleted }),
    [tasks, enqueueFiles, cancelTask, retryTask, dismissCompleted],
  );

  return <UploadContext.Provider value={contextValue}>{children}</UploadContext.Provider>;
}

export function useUploads() {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used within UploadProvider');
  return ctx;
}
