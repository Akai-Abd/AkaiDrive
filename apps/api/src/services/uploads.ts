import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { getEnv, scheduleBackground } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { files, storageAccounts, uploads } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { getFileExtension } from '../lib/validation.js';
import { createProviderAdapter } from '../providers/factory.js';
import type { ProviderFileMetadata, StorageProvider } from '../providers/types.js';
import { DEFAULT_UPLOAD_CHUNK_SIZE, streamInChunks } from './chunker.js';
import { isAuthExpiredError } from './google-oauth.js';
import { reserveDestinationAndCreateUpload, RoutingError } from './routing.js';
import { getUserAccessForFolder } from './sharing.js';
import { dispatchWebhookEvent } from './webhooks.js';

const GOOGLE_DRIVE_CHUNK_ALIGN_BYTES = 256 * 1024;
const ACTIVE_UPLOAD_TTL_MS = 60 * 60 * 1000;

export type FailoverReason = 'quota' | 'auth_expired' | 'provider_error';

export function getFailoverReason(err: unknown): FailoverReason | null {
  if (isAuthExpiredError(err)) {
    return 'auth_expired';
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!message || message === 'FILE_TOO_LARGE') {
    return null;
  }
  if (/storageQuotaExceeded|insufficientStorage|insufficient\s+storage/i.test(message)) {
    return 'quota';
  }
  if (/\(401\)|\b401\s+unauthorized\b|invalid_grant|invalid credentials|unauthenticated/i.test(message)) {
    return 'auth_expired';
  }
  if (/\((500|502|503|504)\)|Service Unavailable|Backend Error/i.test(message)) {
    return 'provider_error';
  }
  return null;
}

export function isFailoverEligibleError(err: unknown): boolean {
  return getFailoverReason(err) !== null;
}

function scheduleQuotaRefresh(
  db: Database,
  account: typeof storageAccounts.$inferSelect,
  adapter?: StorageProvider,
): void {
  const job = (async () => {
    const resolvedAdapter = adapter ?? (await createProviderAdapter(account));
    const quota = await resolvedAdapter.getQuota();
    if (!quota.isKnown) return;
    const now = new Date();
    await db
      .update(storageAccounts)
      .set({
        quotaTotalBytes: quota.totalBytes,
        quotaUsedBytes: quota.usedBytes,
        quotaAvailableBytes: quota.availableBytes,
        quotaUpdatedAt: now,
        updatedAt: now,
      })
      .where(eq(storageAccounts.id, account.id));
  })().catch((err) => {
    console.error(
      `Background quota refresh failed for storage account ${account.id}:`,
      err instanceof Error ? err.message : String(err),
    );
  });
  scheduleBackground(job);
}

export class UploadChunkError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function initiateUpload(input: {
  userId: string;
  folderId: string | null;
  fileName: string;
  mimeType: string;
  expectedSizeBytes: number;
  isSizeExact?: boolean;
  routingPolicy: 'most_available' | 'round_robin' | 'priority';
  minFreeReserveBytes: number;
  manualAccountId?: string | null;
  excludeAccountIds?: string[];
  idempotencyKey?: string | null;
}) {
  const env = getEnv();
  const db = getDb();

  if (input.expectedSizeBytes < 0) {
    throw new Error('Invalid file size');
  }
  if (env.MAX_UPLOAD_SIZE > 0 && input.expectedSizeBytes > env.MAX_UPLOAD_SIZE) {
    const err = new Error('File exceeds configured MAX_UPLOAD_SIZE');
    (err as Error & { code?: string }).code = 'FILE_TOO_LARGE';
    throw err;
  }

  if (input.folderId) {
    const folderAccess = await getUserAccessForFolder(input.userId, input.folderId, db);
    if (!folderAccess || folderAccess.access.role === 'viewer') {
      throw new Error('Target folder not found or read-only');
    }
  }

  const { upload, account, deduplicated } = await reserveDestinationAndCreateUpload({
    userId: input.userId,
    folderId: input.folderId,
    fileName: input.fileName,
    mimeType: input.mimeType || 'application/octet-stream',
    expectedSizeBytes: input.expectedSizeBytes,
    policy: input.routingPolicy,
    minFreeReserveBytes: input.minFreeReserveBytes,
    manualAccountId: input.manualAccountId,
    excludeAccountIds: input.excludeAccountIds,
    idempotencyKey: input.idempotencyKey ?? null,
  });

  if (deduplicated) {
    if (upload.providerUploadId || upload.status === 'completed') {
      return { upload, account, deduplicated: true };
    }
    if (upload.status === 'preparing') {
      throw new RoutingError(
        'PROVIDER_UNAVAILABLE',
        'Upload initialization is already in progress. Please retry shortly.',
      );
    }
  }

  let adapter: StorageProvider | undefined;
  try {
    adapter = await createProviderAdapter(account);
    const providerInit = await adapter.initUpload({
      fileId: upload.id,
      fileName: input.fileName,
      mimeType: input.mimeType || 'application/octet-stream',
      expectedSizeBytes: input.isSizeExact === false ? null : input.expectedSizeBytes,
    });

    const [updated] = await db
      .update(uploads)
      .set({
        providerUploadId: providerInit.providerUploadId,
        providerKey: providerInit.providerKey ?? null,
        status: 'queued',
        updatedAt: new Date(),
      })
      .where(eq(uploads.id, upload.id))
      .returning();

    return { upload: updated, account, deduplicated: false };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Storage provider initialization failed';
    const failoverReason = getFailoverReason(err);
    const shouldFailover = !input.manualAccountId && failoverReason !== null;
    const errorCode = shouldFailover ? 'PROVIDER_FAILOVER_ELIGIBLE' : 'PROVIDER_UNAVAILABLE';

    await db
      .update(uploads)
      .set({
        status: 'failed',
        reservedBytes: 0,
        errorCode,
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(uploads.id, upload.id));

    if (failoverReason === 'quota') {
      scheduleQuotaRefresh(db, account, adapter);
    }

    if (shouldFailover) {
      throw new RoutingError('PROVIDER_FAILOVER_ELIGIBLE', message, {
        failedAccountId: account.id,
        reason: failoverReason,
      });
    }

    scheduleBackground(
      dispatchWebhookEvent(
        input.userId,
        'upload.failed',
        {
          uploadId: upload.id,
          fileName: upload.fileName,
          storageAccountId: account.id,
          errorCode,
          errorMessage: message,
        },
        db,
      ),
    );

    throw new RoutingError('PROVIDER_UNAVAILABLE', message);
  }
}

async function completeUploadSession(
  db: Database,
  upload: typeof uploads.$inferSelect,
  account: typeof storageAccounts.$inferSelect,
  adapter: StorageProvider,
  completedMeta: ProviderFileMetadata | undefined,
  parts: Array<{ partNumber: number; eTag: string }>,
  actualSize: number,
  ip?: string | null,
) {
  await db
    .update(uploads)
    .set({ status: 'processing', updatedAt: new Date() })
    .where(eq(uploads.id, upload.id));

  const meta =
    completedMeta ??
    (await adapter.completeUpload({
      providerUploadId: upload.providerUploadId!,
      providerKey: upload.providerKey ?? undefined,
      parts,
    }));

  const fileRow = await finalizeUploadRecord(db, upload, meta, actualSize);

  await recordActivity(
    {
      userId: upload.userId,
      action: 'file.uploaded',
      resourceType: 'file',
      resourceId: fileRow.id,
      status: 'success',
      ip,
      metadata: {
        name: fileRow.name,
        sizeBytes: fileRow.sizeBytes,
        storageAccountId: upload.storageAccountId,
        provider: account.provider,
      },
    },
    db,
  );

  scheduleBackground(
    dispatchWebhookEvent(
      upload.userId,
      'file.uploaded',
      {
        fileId: fileRow.id,
        name: fileRow.name,
        mimeType: fileRow.mimeType,
        sizeBytes: fileRow.sizeBytes,
        folderId: fileRow.folderId,
        storageAccountId: upload.storageAccountId,
      },
      db,
    ),
  );

  return { upload: { ...upload, status: 'completed' as const, fileId: fileRow.id }, file: fileRow };
}

async function failUploadSession(
  db: Database,
  upload: typeof uploads.$inferSelect,
  adapter: StorageProvider,
  providerUploadId: string,
  ip: string | null | undefined,
  err: unknown,
  alreadyCompletedMeta?: ProviderFileMetadata,
): Promise<never> {
  const message = err instanceof Error ? err.message : 'Upload stream failed';

  if (alreadyCompletedMeta) {
    await db
      .update(uploads)
      .set({
        status: 'processing',
        errorCode: 'RECONCILIATION_PENDING',
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(uploads.id, upload.id));
    throw err;
  }

  try {
    await adapter.abortUpload(providerUploadId, upload.providerKey ?? undefined);
  } catch {
    // Best-effort abort; still release reservation and record failure below.
  }

  const errorCode =
    err instanceof UploadChunkError
      ? err.code
      : message === 'FILE_TOO_LARGE'
        ? 'FILE_TOO_LARGE'
        : 'PROVIDER_UNAVAILABLE';

  await db
    .update(uploads)
    .set({
      status: 'failed',
      reservedBytes: 0,
      errorCode,
      errorMessage: message,
      updatedAt: new Date(),
    })
    .where(eq(uploads.id, upload.id));

  await recordActivity(
    {
      userId: upload.userId,
      action: 'file.uploaded',
      resourceType: 'upload',
      resourceId: upload.id,
      status: 'failure',
      ip,
      metadata: { fileName: upload.fileName, error: message },
    },
    db,
  );

  if (errorCode !== 'PROVIDER_FAILOVER_ELIGIBLE') {
    scheduleBackground(
      dispatchWebhookEvent(
        upload.userId,
        'upload.failed',
        {
          uploadId: upload.id,
          fileName: upload.fileName,
          storageAccountId: upload.storageAccountId,
          errorCode,
          errorMessage: message,
        },
        db,
      ),
    );
  }

  throw err;
}

export async function processUploadStream(
  uploadId: string,
  userId: string,
  stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  ip?: string | null,
  options?: { isSizeExact?: boolean },
) {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, userId)))
    .limit(1);

  if (!existing) {
    throw new Error('Upload session not found');
  }
  if (existing.status === 'completed' && existing.fileId) {
    const [existingFile] = await db
      .select()
      .from(files)
      .where(eq(files.id, existing.fileId))
      .limit(1);
    if (existingFile) return { upload: existing, file: existingFile };
  }
  if (existing.status === 'cancelled') {
    throw new Error('Upload was cancelled');
  }
  if (!existing.providerUploadId) {
    throw new Error('Upload provider session missing');
  }

  const [upload] = await db
    .update(uploads)
    .set({ status: 'uploading', updatedAt: new Date() })
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, userId), eq(uploads.status, 'queued')))
    .returning();

  if (!upload) {
    throw new Error(`Upload cannot be started from status '${existing.status}'`);
  }
  const providerUploadId = upload.providerUploadId ?? existing.providerUploadId;

  const [account] = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.id, upload.storageAccountId))
    .limit(1);

  if (!account) {
    throw new Error('Storage account not found');
  }

  const adapter = await createProviderAdapter(account);
  const parts: Array<{ partNumber: number; eTag: string }> = [];
  let completedMeta: ProviderFileMetadata | undefined;
  let uploadedSoFar = 0;

  try {
    const actualSize = await streamInChunks(
      stream,
      DEFAULT_UPLOAD_CHUNK_SIZE,
      getEnv().MAX_UPLOAD_SIZE,
      async (ctx) => {
        const res = await adapter.uploadChunk({
          providerUploadId,
          providerKey: upload.providerKey ?? undefined,
          partNumber: ctx.partNumber,
          startByte: ctx.startByte,
          totalBytes: options?.isSizeExact === false ? null : upload.expectedSizeBytes,
          chunk: ctx.chunk,
          chunkLength: ctx.chunk.byteLength,
          isFinal: ctx.isFinal,
        });

        if (res.eTag) {
          parts.push({ partNumber: ctx.partNumber, eTag: res.eTag });
        }
        if (res.completedProviderFile) {
          completedMeta = res.completedProviderFile;
        }

        uploadedSoFar += ctx.chunk.length;
        await db
          .update(uploads)
          .set({ uploadedBytes: uploadedSoFar, partsJson: parts, updatedAt: new Date() })
          .where(eq(uploads.id, upload.id));
      },
    );

    return await completeUploadSession(
      db,
      upload,
      account,
      adapter,
      completedMeta,
      parts,
      actualSize,
      ip,
    );
  } catch (err) {
    return await failUploadSession(
      db,
      upload,
      adapter,
      providerUploadId,
      ip,
      err,
      completedMeta,
    );
  }
}

export async function processUploadChunk(input: {
  uploadId: string;
  userId: string;
  startByte: number;
  chunk: Uint8Array | ReadableStream<Uint8Array>;
  chunkLength: number;
  isFinal: boolean;
  ip?: string | null;
  allowFailover?: boolean;
}) {
  const db = getDb();
  const env = getEnv();
  const [existing] = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, input.uploadId), eq(uploads.userId, input.userId)))
    .limit(1);

  if (!existing) {
    throw new UploadChunkError(404, 'NOT_FOUND', 'Upload session not found');
  }
  if (existing.status === 'completed' && existing.fileId) {
    const [existingFile] = await db
      .select()
      .from(files)
      .where(eq(files.id, existing.fileId))
      .limit(1);
    if (existingFile) {
      return { upload: existing, file: existingFile, completed: true as const };
    }
  }
  if (existing.status === 'cancelled') {
    throw new UploadChunkError(409, 'UPLOAD_CANCELLED', 'Upload was cancelled');
  }
  if (!existing.providerUploadId) {
    throw new UploadChunkError(400, 'INVALID_UPLOAD', 'Upload provider session missing');
  }
  if (existing.status !== 'queued' && existing.status !== 'uploading') {
    throw new UploadChunkError(
      409,
      'UPLOAD_CONFLICT',
      `Upload cannot accept chunks in status '${existing.status}'`,
    );
  }
  if (input.startByte !== existing.uploadedBytes) {
    throw new UploadChunkError(
      409,
      'INVALID_CHUNK_OFFSET',
      `Expected chunk offset ${existing.uploadedBytes}, got ${input.startByte}`,
    );
  }
  if (!input.isFinal && (input.chunkLength <= 0 || input.chunkLength % GOOGLE_DRIVE_CHUNK_ALIGN_BYTES !== 0)) {
    throw new UploadChunkError(
      400,
      'INVALID_CHUNK_SIZE',
      'Non-final chunk size must be a positive multiple of 256 KiB',
    );
  }
  if (env.MAX_UPLOAD_SIZE > 0 && input.startByte + input.chunkLength > env.MAX_UPLOAD_SIZE) {
    throw new UploadChunkError(413, 'FILE_TOO_LARGE', 'File exceeds configured MAX_UPLOAD_SIZE');
  }

  const [account] = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.id, existing.storageAccountId))
    .limit(1);

  if (!account) {
    throw new UploadChunkError(404, 'NOT_FOUND', 'Storage account not found');
  }

  // Atomically claim the chunk slot for both queued and uploading sessions so overlapping retries cannot race on Google Drive.
  const [upload] = await db
    .update(uploads)
    .set({ status: 'processing', updatedAt: new Date() })
    .where(
      and(
        eq(uploads.id, input.uploadId),
        eq(uploads.userId, input.userId),
        eq(uploads.uploadedBytes, input.startByte),
        inArray(uploads.status, ['queued', 'uploading']),
      ),
    )
    .returning();
  if (!upload) {
    throw new UploadChunkError(409, 'UPLOAD_CONFLICT', 'Another chunk upload is already in progress');
  }

  const providerUploadId = upload.providerUploadId ?? existing.providerUploadId;

  const adapter = await createProviderAdapter(account);
  const parts = Array.isArray(upload.partsJson) ? [...upload.partsJson] : [];
  const partNumber = parts.length + 1;
  let completedMeta: ProviderFileMetadata | undefined;

  try {
    const res = await adapter.uploadChunk({
      providerUploadId,
      providerKey: upload.providerKey ?? undefined,
      partNumber,
      startByte: input.startByte,
      totalBytes: upload.expectedSizeBytes,
      chunk: input.chunk,
      chunkLength: input.chunkLength,
      isFinal: input.isFinal,
    });

    if (res.eTag) {
      parts.push({ partNumber, eTag: res.eTag });
    }
    if (res.completedProviderFile) {
      completedMeta = res.completedProviderFile;
    }

    const nextUploaded = input.startByte + input.chunkLength;

    if (input.isFinal || completedMeta) {
      const finalized = await completeUploadSession(
        db,
        upload,
        account,
        adapter,
        completedMeta,
        parts,
        nextUploaded,
        input.ip,
      );
      return { ...finalized, completed: true as const };
    }

    const now = new Date();
    const [updated] = await db
      .update(uploads)
      .set({
        status: 'uploading',
        uploadedBytes: nextUploaded,
        partsJson: parts,
        expiresAt: new Date(now.getTime() + ACTIVE_UPLOAD_TTL_MS),
        updatedAt: now,
      })
      .where(eq(uploads.id, upload.id))
      .returning();

    return { upload: updated ?? { ...upload, status: 'uploading', uploadedBytes: nextUploaded }, completed: false as const };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Chunk upload failed';
    const failoverReason = getFailoverReason(err);
    const isPermanentProviderClientError =
      isAuthExpiredError(err) ||
      /Drive uploadChunk failed \((400|401|403|404|410)\)/.test(message) ||
      message === 'FILE_TOO_LARGE';

    if (failoverReason === 'quota') {
      scheduleQuotaRefresh(db, account, adapter);
    }

    if (!completedMeta && !isPermanentProviderClientError) {
      const shouldFailover = Boolean(input.allowFailover && failoverReason);
      const errorCode = shouldFailover ? 'PROVIDER_FAILOVER_ELIGIBLE' : 'PROVIDER_UNAVAILABLE';
      await db
        .update(uploads)
        .set({
          status: 'uploading',
          errorCode,
          errorMessage: message,
          updatedAt: new Date(),
        })
        .where(eq(uploads.id, upload.id));
      if (shouldFailover) {
        throw new UploadChunkError(503, 'PROVIDER_FAILOVER_ELIGIBLE', message, {
          failedAccountId: account.id,
          reason: failoverReason,
        });
      }
      throw new UploadChunkError(503, 'PROVIDER_UNAVAILABLE', message);
    }
    const errorToThrow =
      !completedMeta && input.allowFailover && failoverReason
        ? new UploadChunkError(503, 'PROVIDER_FAILOVER_ELIGIBLE', message, {
            failedAccountId: account.id,
            reason: failoverReason,
          })
        : err;
    return await failUploadSession(
      db,
      upload,
      adapter,
      providerUploadId,
      input.ip,
      errorToThrow,
      completedMeta,
    );
  }
}

export async function cancelUpload(uploadId: string, userId: string): Promise<void> {
  const db = getDb();
  const [upload] = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, userId)))
    .limit(1);

  if (!upload) throw new Error('Upload not found');
  if (
    upload.status === 'completed' ||
    upload.status === 'failed' ||
    upload.status === 'cancelled'
  ) {
    return;
  }

  if (upload.providerUploadId) {
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, upload.storageAccountId))
      .limit(1);
    if (account) {
      const adapter = await createProviderAdapter(account);
      await adapter.abortUpload(upload.providerUploadId, upload.providerKey ?? undefined);
    }
  }

  await db
    .update(uploads)
    .set({ status: 'cancelled', reservedBytes: 0, updatedAt: new Date() })
    .where(eq(uploads.id, upload.id));
}

export async function cleanupExpiredUploads(): Promise<number> {
  const db = getDb();
  const now = new Date();
  // Partial uploads with uploadedBytes > 0 are recovered by reconcileStaleUploads to avoid duplicate Drive lookups.
  const expired = await db
    .select()
    .from(uploads)
    .where(
      and(
        or(
          inArray(uploads.status, ['queued', 'preparing']),
          and(eq(uploads.status, 'uploading'), eq(uploads.uploadedBytes, 0)),
        ),
        lt(uploads.expiresAt, now),
      ),
    )
    .limit(20);

  for (const up of expired) {
    if (up.providerUploadId) {
      const [account] = await db
        .select()
        .from(storageAccounts)
        .where(eq(storageAccounts.id, up.storageAccountId))
        .limit(1);
      if (account && account.status !== 'disconnected') {
        try {
          const adapter = await createProviderAdapter(account);
          await adapter.abortUpload(up.providerUploadId, up.providerKey ?? undefined);
        } catch {
          // Best-effort abort; still release reservation and expire the stale upload row below.
        }
      }
    }
    await db
      .update(uploads)
      .set({
        status: 'failed',
        reservedBytes: 0,
        errorCode: 'EXPIRED',
        errorMessage: 'Upload session expired',
        updatedAt: now,
      })
      .where(eq(uploads.id, up.id));
  }

  return expired.length;
}

export async function finalizeUploadRecord(
  db: Database,
  upload: typeof uploads.$inferSelect,
  meta: ProviderFileMetadata,
  actualSize: number,
) {
  const [current] = await db.select().from(uploads).where(eq(uploads.id, upload.id)).limit(1);

  if (current?.fileId) {
    const [existing] = await db.select().from(files).where(eq(files.id, current.fileId)).limit(1);
    if (existing) return existing;
  }

  const [existingByProvider] = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.storageAccountId, upload.storageAccountId),
        eq(files.providerFileId, meta.providerFileId),
      ),
    )
    .limit(1);

  const ext = getFileExtension(upload.fileName);
  let insertedNew = false;
  let fileRow = existingByProvider;
  if (!fileRow) {
    const inserted = await db
      .insert(files)
      .values({
        userId: upload.userId,
        folderId: upload.folderId,
        storageAccountId: upload.storageAccountId,
        providerFileId: meta.providerFileId,
        name: upload.fileName,
        mimeType: upload.mimeType,
        extension: ext,
        sizeBytes: meta.sizeBytes || actualSize,
        checksum: meta.checksum ?? null,
        providerEtag: meta.eTag ?? null,
        providerModifiedAt: meta.modifiedAt ?? new Date(),
        status: 'active',
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) {
      fileRow = inserted[0];
      insertedNew = true;
    } else {
      const [refetched] = await db
        .select()
        .from(files)
        .where(
          and(
            eq(files.storageAccountId, upload.storageAccountId),
            eq(files.providerFileId, meta.providerFileId),
          ),
        )
        .limit(1);
      if (!refetched) {
        throw new Error('Failed to finalize uploaded file record');
      }
      fileRow = refetched;
    }
  }

  const now = new Date();
  const uploadCompleteUpdate = db
    .update(uploads)
    .set({
      status: 'completed',
      uploadedBytes: fileRow.sizeBytes,
      reservedBytes: 0,
      fileId: fileRow.id,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(and(eq(uploads.id, upload.id), isNull(uploads.fileId)));

  if (insertedNew) {
    // Only adjust cached quota when the preceding uploads UPDATE actually transitioned fileId from NULL.
    await db.batch([
      uploadCompleteUpdate,
      db
        .update(storageAccounts)
        .set({
          quotaUsedBytes: sql`coalesce(${storageAccounts.quotaUsedBytes}, 0) + ${fileRow.sizeBytes}`,
          quotaAvailableBytes: sql`CASE WHEN ${storageAccounts.quotaAvailableBytes} IS NOT NULL THEN max(0, ${storageAccounts.quotaAvailableBytes} - ${fileRow.sizeBytes}) ELSE NULL END`,
          updatedAt: now,
        })
        .where(sql`${storageAccounts.id} = ${upload.storageAccountId} AND changes() > 0`),
    ]);
  } else {
    await uploadCompleteUpdate;
  }

  return fileRow;
}

export async function refundAccountQuotas(
  db: Database,
  deletedFiles: Array<Pick<typeof files.$inferSelect, 'storageAccountId' | 'sizeBytes'>>,
): Promise<void> {
  const bytesByAccount = new Map<string, number>();
  for (const f of deletedFiles) {
    if (f.sizeBytes > 0) {
      bytesByAccount.set(f.storageAccountId, (bytesByAccount.get(f.storageAccountId) ?? 0) + f.sizeBytes);
    }
  }
  if (bytesByAccount.size === 0) return;

  const now = new Date();
  const updates = Array.from(bytesByAccount.entries()).map(([accountId, freedBytes]) =>
    db
      .update(storageAccounts)
      .set({
        quotaUsedBytes: sql`CASE WHEN ${storageAccounts.quotaUsedBytes} IS NOT NULL THEN max(0, ${storageAccounts.quotaUsedBytes} - ${freedBytes}) ELSE NULL END`,
        quotaAvailableBytes: sql`CASE
          WHEN ${storageAccounts.quotaAvailableBytes} IS NULL THEN NULL
          WHEN ${storageAccounts.quotaTotalBytes} IS NOT NULL THEN min(${storageAccounts.quotaTotalBytes}, ${storageAccounts.quotaAvailableBytes} + ${freedBytes})
          ELSE ${storageAccounts.quotaAvailableBytes} + ${freedBytes}
        END`,
        updatedAt: now,
      })
      .where(eq(storageAccounts.id, accountId)),
  );
  await db.batch(updates as [typeof updates[0], ...typeof updates]);
}

export async function reconcileStaleUploads(staleBeforeMs = 2 * 60 * 1000): Promise<number> {
  const db = getDb();
  const now = new Date();
  const staleCutoff = new Date(Date.now() - staleBeforeMs);
  const candidates = await db
    .select()
    .from(uploads)
    .where(
      or(
        and(eq(uploads.status, 'processing'), lt(uploads.updatedAt, staleCutoff)),
        and(
          eq(uploads.status, 'uploading'),
          gt(uploads.uploadedBytes, 0),
          lt(uploads.expiresAt, now),
        ),
      ),
    )
    .limit(20);

  let reconciled = 0;
  for (const up of candidates) {
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, up.storageAccountId))
      .limit(1);

    if (!account || account.status === 'disconnected') {
      if (!account || up.expiresAt < now) {
        await db
          .update(uploads)
          .set({
            status: 'failed',
            reservedBytes: 0,
            errorCode: 'PROVIDER_UNAVAILABLE',
            errorMessage: !account
              ? 'Storage account missing during reconciliation'
              : 'Storage account disconnected during upload',
            updatedAt: now,
          })
          .where(eq(uploads.id, up.id));
        reconciled += 1;
      }
      continue;
    }

    try {
      const adapter = await createProviderAdapter(account);
      const found = adapter.findUploadFile ? await adapter.findUploadFile(up.id) : null;
      if (found) {
        const fileRow = await finalizeUploadRecord(
          db,
          up,
          found,
          found.sizeBytes || up.uploadedBytes,
        );
        await recordActivity(
          {
            userId: up.userId,
            action: 'file.uploaded',
            resourceType: 'file',
            resourceId: fileRow.id,
            status: 'success',
            metadata: {
              name: fileRow.name,
              sizeBytes: fileRow.sizeBytes,
              storageAccountId: up.storageAccountId,
              provider: account.provider,
              reconciled: true,
            },
          },
          db,
        );
        reconciled += 1;
        continue;
      }

      if (up.expiresAt < now) {
        if (up.providerUploadId) {
          await adapter.abortUpload(up.providerUploadId, up.providerKey ?? undefined);
        }
        await db
          .update(uploads)
          .set({
            status: 'failed',
            reservedBytes: 0,
            errorCode: 'EXPIRED',
            errorMessage: 'Upload session expired without provider completion',
            updatedAt: now,
          })
          .where(eq(uploads.id, up.id));
        reconciled += 1;
      }
    } catch (err) {
      if (up.expiresAt < now && isAuthExpiredError(err)) {
        await db
          .update(uploads)
          .set({
            status: 'failed',
            reservedBytes: 0,
            errorCode: 'PROVIDER_UNAVAILABLE',
            errorMessage: err instanceof Error ? err.message : 'Storage account authorization expired',
            updatedAt: now,
          })
          .where(eq(uploads.id, up.id));
        reconciled += 1;
      }
      // Leave transient errors in current state so a subsequent reconciliation pass can retry.
    }
  }

  return reconciled;
}
