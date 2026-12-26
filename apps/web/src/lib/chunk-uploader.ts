// 16 MiB chunks keep every request safely under Cloudflare's 100 MB limit & 100s timeout, aligned to Drive's 256 KiB multiple
export const UPLOAD_CHUNK_SIZE = 16 * 1024 * 1024;

export interface ChunkUploadProgress {
  uploadedBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  destinationName?: string;
  uploadId?: string;
}

export interface ChunkUploadFailoverInfo {
  failedAccountId: string;
  nextDestinationName?: string;
  reason?: string;
}

export interface UploadFileInChunksInput {
  file: File;
  initUrl: string;
  chunkUrl: (uploadId: string) => string;
  cancelUrl?: (uploadId: string) => string;
  initBody: Record<string, unknown>;
  onProgress: (progress: ChunkUploadProgress) => void;
  onStatusChange?: (status: 'preparing' | 'uploading' | 'processing') => void;
  onFailover?: (info: ChunkUploadFailoverInfo) => void;
  signal: AbortSignal;
  allowFailover?: boolean;
  maxFailovers?: number;
  withCredentials?: boolean;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

interface UploadErrorShape extends Error {
  code?: string;
  status?: number;
  details?: Record<string, unknown>;
  retryable?: boolean;
}

interface InitResponseData {
  uploadId: string;
  storageAccountName?: string;
  storageAccountId?: string;
}

function createUploadError(
  message: string,
  status: number,
  code?: string,
  details?: Record<string, unknown>,
  retryable?: boolean,
): UploadErrorShape {
  const err = new Error(message) as UploadErrorShape;
  err.status = status;
  err.code = code;
  err.details = details;
  err.retryable = retryable;
  return err;
}

function parseErrorPayload(rawText: string, status: number): {
  code?: string;
  message: string;
  details?: Record<string, unknown>;
} {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
    };
    return {
      code: parsed?.error?.code,
      message: parsed?.error?.message || `Upload failed (${status})`,
      details: parsed?.error?.details,
    };
  } catch {
    return { message: `Upload failed (${status})` };
  }
}

function getFailoverDetails(err: unknown): { failedAccountId: string; reason?: string } | null {
  const typed = err as UploadErrorShape | null;
  if (typed?.code !== 'PROVIDER_FAILOVER_ELIGIBLE') return null;
  const failedAccountId =
    typeof typed.details?.failedAccountId === 'string' ? typed.details.failedAccountId : null;
  if (!failedAccountId) return null;
  const reason = typeof typed.details?.reason === 'string' ? typed.details.reason : undefined;
  return { failedAccountId, reason };
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('ABORTED'));
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function initUploadSession(
  url: string,
  body: Record<string, unknown>,
  options: { withCredentials: boolean; headers?: Record<string, string>; signal: AbortSignal },
): Promise<InitResponseData> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      credentials: options.withCredentials ? 'include' : 'omit',
      headers: {
        ...options.headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new Error('ABORTED');
    }
    throw err;
  }

  const rawText = await res.text().catch(() => '');
  let parsed: { success?: boolean; data?: InitResponseData } | null = null;
  try {
    parsed = JSON.parse(rawText) as { success?: boolean; data?: InitResponseData };
  } catch {
    parsed = null;
  }

  if (!res.ok || !parsed?.success || !parsed.data?.uploadId) {
    const errInfo = parseErrorPayload(rawText, res.status);
    throw createUploadError(errInfo.message, res.status, errInfo.code, errInfo.details);
  }

  return parsed.data;
}

export async function uploadFileInChunks(
  input: UploadFileInChunksInput,
): Promise<{ uploadId: string; file?: unknown }> {
  const allowFailover = input.allowFailover ?? false;
  const maxFailovers = allowFailover ? Math.max(0, input.maxFailovers ?? 2) : 0;
  const withCredentials = input.withCredentials ?? true;
  const excludeAccountIds: string[] = [];
  let failoverCount = 0;
  let currentIdempotencyKey = input.idempotencyKey;
  let pendingFailover: { failedAccountId: string; reason?: string } | null = null;

  for (;;) {
    if (input.signal.aborted) {
      throw new Error('ABORTED');
    }

    const initBody: Record<string, unknown> = { ...input.initBody };
    if (currentIdempotencyKey !== undefined) {
      initBody.idempotencyKey = currentIdempotencyKey;
    }
    if (excludeAccountIds.length > 0) {
      initBody.excludeAccountIds = [...excludeAccountIds];
    }

    let initData: InitResponseData;
    try {
      initData = await initUploadSession(input.initUrl, initBody, {
        withCredentials,
        headers: input.headers,
        signal: input.signal,
      });
    } catch (err) {
      const failover = getFailoverDetails(err);
      if (
        allowFailover &&
        failoverCount < maxFailovers &&
        failover &&
        !excludeAccountIds.includes(failover.failedAccountId)
      ) {
        excludeAccountIds.push(failover.failedAccountId);
        failoverCount += 1;
        currentIdempotencyKey = crypto.randomUUID();
        pendingFailover = failover;
        continue;
      }
      throw err;
    }

    if (input.signal.aborted) {
      if (input.cancelUrl) {
        void fetch(input.cancelUrl(initData.uploadId), {
          method: 'POST',
          credentials: withCredentials ? 'include' : 'omit',
          headers: input.headers,
        }).catch(() => undefined);
      }
      throw new Error('ABORTED');
    }

    if (pendingFailover) {
      input.onFailover?.({
        failedAccountId: pendingFailover.failedAccountId,
        nextDestinationName: initData.storageAccountName,
        reason: pendingFailover.reason,
      });
      pendingFailover = null;
    }

    input.onStatusChange?.('uploading');
    input.onProgress({
      uploadedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      destinationName: initData.storageAccountName,
      uploadId: initData.uploadId,
    });

    const totalBytes = input.file.size;
    const startedAt = Date.now();
    let offset = 0;
    let lastFile: unknown;

    try {
      do {
        if (input.signal.aborted) {
          throw new Error('ABORTED');
        }

        const end = Math.min(offset + UPLOAD_CHUNK_SIZE, totalBytes);
        const isFinal = end >= totalBytes;
        const slice = input.file.slice(offset, end);
        const chunkStart = offset;

        const sendChunkOnce = () =>
          new Promise<{ file?: unknown }>((resolve, reject) => {
            if (input.signal.aborted) {
              reject(new Error('ABORTED'));
              return;
            }

            const xhr = new XMLHttpRequest();
            const onAbort = () => {
              xhr.abort();
            };
            const cleanup = () => {
              input.signal.removeEventListener('abort', onAbort);
            };

            input.signal.addEventListener('abort', onAbort, { once: true });
            xhr.open('PUT', input.chunkUrl(initData.uploadId), true);
            xhr.timeout = 120_000;
            xhr.withCredentials = withCredentials;
            const reservedHeaders = new Set([
              'content-type',
              'x-chunk-start',
              'x-chunk-final',
              'x-allow-failover',
            ]);
            if (input.headers) {
              for (const [key, value] of Object.entries(input.headers)) {
                if (!reservedHeaders.has(key.toLowerCase())) {
                  xhr.setRequestHeader(key, value);
                }
              }
            }
            xhr.setRequestHeader('Content-Type', 'application/octet-stream');
            xhr.setRequestHeader('x-chunk-start', String(chunkStart));
            xhr.setRequestHeader('x-chunk-final', isFinal ? '1' : '0');
            if (allowFailover) {
              xhr.setRequestHeader('x-allow-failover', '1');
            }

            xhr.upload.onprogress = (evt) => {
              if (!evt.lengthComputable) return;
              const uploadedBytes = Math.min(totalBytes, chunkStart + evt.loaded);
              const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
              const speedBps = uploadedBytes / elapsedSec;
              const remaining = Math.max(0, totalBytes - uploadedBytes);
              const etaSeconds = speedBps > 0 ? Math.round(remaining / speedBps) : null;
              input.onStatusChange?.(uploadedBytes >= totalBytes ? 'processing' : 'uploading');
              input.onProgress({
                uploadedBytes,
                speedBps,
                etaSeconds,
                destinationName: initData.storageAccountName,
                uploadId: initData.uploadId,
              });
            };

            xhr.onload = () => {
              cleanup();
              if (xhr.status >= 200 && xhr.status < 300) {
                try {
                  const parsed = JSON.parse(xhr.responseText) as {
                    data?: { file?: unknown };
                  };
                  resolve({ file: parsed?.data?.file });
                } catch {
                  resolve({});
                }
              } else {
                const errInfo = parseErrorPayload(xhr.responseText, xhr.status);
                const isImmediateFailover =
                  errInfo.code === 'PROVIDER_FAILOVER_ELIGIBLE' &&
                  errInfo.details?.reason !== 'provider_error';
                const retryable =
                  !isImmediateFailover &&
                  (xhr.status === 429 ||
                    xhr.status === 502 ||
                    xhr.status === 503 ||
                    xhr.status === 504);
                reject(
                  createUploadError(
                    errInfo.message,
                    xhr.status,
                    errInfo.code,
                    errInfo.details,
                    retryable,
                  ),
                );
              }
            };

            xhr.onerror = () => {
              cleanup();
              reject(createUploadError('Network error during upload', 0, 'NETWORK_ERROR', undefined, true));
            };

            xhr.ontimeout = () => {
              cleanup();
              reject(createUploadError('Upload chunk timed out', 0, 'UPLOAD_TIMEOUT', undefined, true));
            };

            xhr.onabort = () => {
              cleanup();
              reject(new Error('ABORTED'));
            };

            try {
              xhr.send(slice);
            } catch (err) {
              cleanup();
              reject(err);
            }
          });

        let chunkResult: { file?: unknown } | undefined;
        for (let attempt = 0; ; attempt++) {
          try {
            chunkResult = await sendChunkOnce();
            break;
          } catch (err) {
            const retryable = Boolean((err as UploadErrorShape).retryable);
            if (!retryable || attempt >= 2 || input.signal.aborted) {
              throw err;
            }
            await abortableDelay(1000 * (attempt + 1), input.signal);
          }
        }

        if (chunkResult?.file !== undefined) {
          lastFile = chunkResult.file;
        }
        offset = end;
      } while (offset < totalBytes);

      return { uploadId: initData.uploadId, file: lastFile };
    } catch (err) {
      if (input.signal.aborted || (err instanceof Error && err.message === 'ABORTED')) {
        if (input.cancelUrl) {
          void fetch(input.cancelUrl(initData.uploadId), {
            method: 'POST',
            credentials: withCredentials ? 'include' : 'omit',
            headers: input.headers,
          }).catch(() => undefined);
        }
        throw new Error('ABORTED');
      }
      const failover = getFailoverDetails(err);
      if (
        allowFailover &&
        failoverCount < maxFailovers &&
        failover &&
        !excludeAccountIds.includes(failover.failedAccountId)
      ) {
        if (input.cancelUrl && (failover.reason === 'provider_error' || failover.reason === 'quota')) {
          await fetch(input.cancelUrl(initData.uploadId), {
            method: 'POST',
            credentials: withCredentials ? 'include' : 'omit',
            headers: input.headers,
          }).catch(() => undefined);
        }
        excludeAccountIds.push(failover.failedAccountId);
        failoverCount += 1;
        currentIdempotencyKey = crypto.randomUUID();
        pendingFailover = failover;
        input.onStatusChange?.('preparing');
        input.onProgress({
          uploadedBytes: 0,
          speedBps: 0,
          etaSeconds: null,
        });
        continue;
      }
      throw err;
    }
  }
}
