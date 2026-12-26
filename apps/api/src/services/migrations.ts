import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { files, migrationJobs, routingState, storageAccounts, uploads, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { createProviderAdapter } from '../providers/factory.js';
import type { StorageProvider } from '../providers/types.js';
import {
  computeEffectiveAvailable,
  RoutingError,
  selectDestinationPure,
  type RoutingCandidate,
} from './routing.js';

export const MIGRATION_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB (64 × 256 KiB)
const D1_IN_ARRAY_CHUNK_SIZE = 50;
const STALE_VERIFYING_LEASE_MS = 5 * 60 * 1000; // Reclaim crashed 'verifying' steps after 5 minutes

const ACTIVE_MIGRATION_STATUSES = ['queued', 'copying', 'verifying'] as const;
const EVACUATABLE_FILE_STATUSES = ['active', 'trashed', 'conflict'] as const;

export function serializeMigrationJob<
  T extends typeof migrationJobs.$inferSelect & { fileName?: string | null },
>(row: T) {
  return {
    id: row.id,
    fileId: row.fileId,
    ...(row.fileName !== undefined ? { fileName: row.fileName } : {}),
    sourceAccountId: row.sourceAccountId,
    destinationAccountId: row.destinationAccountId,
    status: row.status,
    bytesCopied: row.bytesCopied,
    totalBytes: row.totalBytes,
    deleteSourceAfterVerify: row.deleteSourceAfterVerify,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    finishedAt: row.finishedAt,
  };
}

function chunkArray<T>(items: T[], size = D1_IN_ARRAY_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export class MigrationError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function readStreamExact(
  stream: ReadableStream<Uint8Array>,
  expectedBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const buffer = new Uint8Array(expectedBytes);
  let offset = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (offset + value.byteLength > expectedBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `Source Drive returned more bytes than requested (${offset + value.byteLength} > ${expectedBytes})`,
        );
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  if (offset !== expectedBytes) {
    throw new Error(
      `Source Drive returned short chunk (expected ${expectedBytes} bytes, got ${offset})`,
    );
  }

  return buffer;
}

async function failJobSafely(
  db: Database,
  jobId: string,
  errorMessage: string,
  extra?: { destUploadId?: string | null; destProviderFileId?: string | null },
): Promise<typeof migrationJobs.$inferSelect | undefined> {
  const now = new Date();
  const [updated] = await db
    .update(migrationJobs)
    .set({
      status: 'failed',
      errorMessage: errorMessage.slice(0, 1000),
      ...(extra?.destUploadId !== undefined ? { destUploadId: extra.destUploadId } : {}),
      ...(extra?.destProviderFileId !== undefined
        ? { destProviderFileId: extra.destProviderFileId }
        : {}),
      updatedAt: now,
      finishedAt: now,
    })
    .where(eq(migrationJobs.id, jobId))
    .returning();
  return updated;
}

async function loadReservedBytesByAccount(
  db: Database,
  accountIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (accountIds.length === 0) return map;

  const now = new Date();
  for (const idChunk of chunkArray(accountIds)) {
    const uploadRows = await db
      .select({
        storageAccountId: uploads.storageAccountId,
        totalReserved: sql<number>`coalesce(sum(${uploads.reservedBytes}), 0)`,
      })
      .from(uploads)
      .where(
        and(
          inArray(uploads.storageAccountId, idChunk),
          inArray(uploads.status, ['queued', 'preparing', 'uploading', 'processing']),
          gt(uploads.expiresAt, now),
        ),
      )
      .groupBy(uploads.storageAccountId);

    for (const row of uploadRows) {
      map.set(row.storageAccountId, (map.get(row.storageAccountId) ?? 0) + Number(row.totalReserved ?? 0));
    }

    const migrationRows = await db
      .select({
        destinationAccountId: migrationJobs.destinationAccountId,
        totalReserved: sql<number>`coalesce(sum(max(0, ${migrationJobs.totalBytes} - ${migrationJobs.bytesCopied})), 0)`,
      })
      .from(migrationJobs)
      .where(
        and(
          inArray(migrationJobs.destinationAccountId, idChunk),
          inArray(migrationJobs.status, [...ACTIVE_MIGRATION_STATUSES]),
        ),
      )
      .groupBy(migrationJobs.destinationAccountId);

    for (const row of migrationRows) {
      map.set(
        row.destinationAccountId,
        (map.get(row.destinationAccountId) ?? 0) + Number(row.totalReserved ?? 0),
      );
    }
  }

  return map;
}

export async function enqueueFileMigrations(
  input: {
    userId: string;
    fileIds: string[];
    destinationAccountId: string | null;
    deleteSourceAfterVerify?: boolean;
  },
  db: Database = getDb(),
): Promise<Array<typeof migrationJobs.$inferSelect>> {
  const uniqueIds = Array.from(new Set(input.fileIds));
  if (uniqueIds.length === 0) {
    throw new MigrationError(400, 'VALIDATION_ERROR', 'At least one file ID is required.');
  }

  // Chunk inArray queries to stay well below Cloudflare D1's 100 bind-parameter limit.
  const targetFiles: Array<typeof files.$inferSelect> = [];
  for (const idChunk of chunkArray(uniqueIds)) {
    const chunkRows = await db
      .select()
      .from(files)
      .where(and(eq(files.userId, input.userId), inArray(files.id, idChunk)));
    targetFiles.push(...chunkRows);
  }

  if (targetFiles.length === 0) {
    throw new MigrationError(404, 'NOT_FOUND', 'No matching files found.');
  }
  if (targetFiles.length !== uniqueIds.length) {
    throw new MigrationError(404, 'NOT_FOUND', 'One or more requested files were not found.');
  }

  const eligibleFiles = targetFiles.filter((f) => f.status !== 'missing');
  if (eligibleFiles.length === 0) {
    throw new MigrationError(400, 'INVALID_FILE', 'Missing files cannot be migrated.');
  }

  // Validate explicit destination does not match any file's source before skipping active jobs
  if (input.destinationAccountId) {
    for (const file of eligibleFiles) {
      if (file.storageAccountId === input.destinationAccountId) {
        throw new MigrationError(
          400,
          'INVALID_DESTINATION',
          'Destination Drive must be different from source Drive.',
        );
      }
    }
  }

  const eligibleFileIds = eligibleFiles.map((f) => f.id);
  const existingActive: Array<{ fileId: string }> = [];
  for (const idChunk of chunkArray(eligibleFileIds)) {
    const chunkRows = await db
      .select({ fileId: migrationJobs.fileId })
      .from(migrationJobs)
      .where(
        and(
          eq(migrationJobs.userId, input.userId),
          inArray(migrationJobs.fileId, idChunk),
          inArray(migrationJobs.status, [...ACTIVE_MIGRATION_STATUSES]),
        ),
      );
    existingActive.push(...chunkRows);
  }

  const activeFileIds = new Set(existingActive.map((r) => r.fileId));
  const filesToEnqueue = eligibleFiles.filter((f) => !activeFileIds.has(f.id));
  if (filesToEnqueue.length === 0) {
    return [];
  }

  const [userRow] = await db
    .select({
      routingPolicy: users.routingPolicy,
      minFreeReserveBytes: users.minFreeReserveBytes,
    })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);

  const policy = userRow?.routingPolicy ?? 'most_available';
  const minFreeReserveBytes = userRow?.minFreeReserveBytes ?? 0;

  const accounts = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.userId, input.userId))
    .orderBy(asc(storageAccounts.createdAt));

  if (input.destinationAccountId) {
    const dest = accounts.find((a) => a.id === input.destinationAccountId);
    if (!dest || !dest.isEnabled || dest.status !== 'connected') {
      throw new MigrationError(
        400,
        'PROVIDER_UNAVAILABLE',
        'Destination storage account is unavailable or disabled.',
      );
    }
  }

  const reservedByAccount = await loadReservedBytesByAccount(
    db,
    accounts.map((a) => a.id),
  );
  const [rrRow] = await db
    .select()
    .from(routingState)
    .where(eq(routingState.userId, input.userId))
    .limit(1);

  const candidates: RoutingCandidate[] = accounts.map((a) => ({
    id: a.id,
    provider: a.provider,
    displayName: a.displayName,
    isEnabled: a.isEnabled,
    status: a.status,
    priority: a.priority,
    quotaAvailableBytes: a.quotaAvailableBytes,
    reservedBytes: reservedByAccount.get(a.id) ?? 0,
    createdAt: a.createdAt,
  }));

  let lastRoundRobinAccountId = rrRow?.lastRoundRobinAccountId ?? null;
  const initialRoundRobinAccountId = lastRoundRobinAccountId;
  const now = new Date();
  const deleteSourceAfterVerify = input.deleteSourceAfterVerify ?? true;

  const rowsToInsert: Array<typeof migrationJobs.$inferInsert> = [];

  for (const file of filesToEnqueue) {
    let destAccountId: string;
    if (input.destinationAccountId) {
      const destCandidate = candidates.find((c) => c.id === input.destinationAccountId)!;
      const effective = computeEffectiveAvailable(destCandidate, minFreeReserveBytes);
      if (effective !== null && effective < file.sizeBytes) {
        throw new MigrationError(
          400,
          'INSUFFICIENT_STORAGE',
          `Destination "${destCandidate.displayName}" does not have enough available capacity.`,
        );
      }
      destAccountId = destCandidate.id;
      destCandidate.reservedBytes += file.sizeBytes;
    } else {
      const nonSourceCandidates = candidates.filter((c) => c.id !== file.storageAccountId);
      try {
        const selected = selectDestinationPure(
          nonSourceCandidates,
          file.sizeBytes,
          policy,
          minFreeReserveBytes,
          lastRoundRobinAccountId,
          null,
        );
        destAccountId = selected.accountId;
        const chosen = candidates.find((c) => c.id === selected.accountId);
        if (chosen) chosen.reservedBytes += file.sizeBytes;
        lastRoundRobinAccountId = selected.accountId;
      } catch (err) {
        if (err instanceof RoutingError) {
          throw new MigrationError(400, err.code, err.message);
        }
        throw err;
      }
    }

    rowsToInsert.push({
      userId: input.userId,
      fileId: file.id,
      sourceAccountId: file.storageAccountId,
      destinationAccountId: destAccountId,
      status: 'queued',
      bytesCopied: 0,
      totalBytes: file.sizeBytes,
      destUploadId: null,
      destProviderFileId: null,
      deleteSourceAfterVerify,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    });
  }

  // Insert one row per statement inside db.batch to stay well below D1's 100 bind-parameter limit.
  const insertOps = rowsToInsert.map((row) => db.insert(migrationJobs).values(row).returning());
  if (
    !input.destinationAccountId &&
    policy === 'round_robin' &&
    lastRoundRobinAccountId &&
    lastRoundRobinAccountId !== initialRoundRobinAccountId
  ) {
    insertOps.push(
      db
        .insert(routingState)
        .values({
          userId: input.userId,
          lastRoundRobinAccountId,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: routingState.userId,
          set: {
            lastRoundRobinAccountId,
            updatedAt: now,
          },
        }) as unknown as typeof insertOps[0],
    );
  }
  const batchResults = await db.batch(
    insertOps as [typeof insertOps[0], ...typeof insertOps],
  );

  // Exclude the optional routingState upsert result from returned migration job rows.
  const jobResults = batchResults.slice(0, rowsToInsert.length);
  return jobResults.flatMap((res) => (Array.isArray(res) ? res : []));
}

export async function stepMigrationJob(
  jobId: string,
  userId: string,
  db: Database = getDb(),
): Promise<typeof migrationJobs.$inferSelect> {
  const [job] = await db
    .select()
    .from(migrationJobs)
    .where(and(eq(migrationJobs.id, jobId), eq(migrationJobs.userId, userId)))
    .limit(1);

  if (!job) {
    throw new MigrationError(404, 'NOT_FOUND', 'Migration job not found.');
  }

  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return job;
  }

  const claimNow = new Date();
  const staleLeaseCutoff = new Date(claimNow.getTime() - STALE_VERIFYING_LEASE_MS);
  if (job.status === 'verifying' && job.updatedAt >= staleLeaseCutoff) {
    throw new MigrationError(
      409,
      'MIGRATION_CONFLICT',
      'A migration step is already in progress for this job.',
    );
  }

  // Atomically claim queued|copying (or reclaim a stale crashed verifying lease) without OR-scans.
  const statusClaimClause =
    job.status === 'verifying'
      ? and(eq(migrationJobs.status, 'verifying'), lt(migrationJobs.updatedAt, staleLeaseCutoff))
      : inArray(migrationJobs.status, ['queued', 'copying']);
  const [claimed] = await db
    .update(migrationJobs)
    .set({ status: 'verifying', updatedAt: claimNow })
    .where(
      and(
        eq(migrationJobs.id, job.id),
        eq(migrationJobs.userId, userId),
        eq(migrationJobs.bytesCopied, job.bytesCopied),
        statusClaimClause,
      ),
    )
    .returning();

  if (!claimed) {
    throw new MigrationError(
      409,
      'MIGRATION_CONFLICT',
      'A migration step is already in progress for this job.',
    );
  }

  let destAdapter: StorageProvider | undefined;
  let destUploadId = claimed.destUploadId;
  let destProviderFileId = claimed.destProviderFileId;

  try {
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, claimed.fileId), eq(files.userId, userId)))
      .limit(1);

    if (!file || file.status === 'missing') {
      throw new Error('Source file not found or marked missing.');
    }
    if (file.storageAccountId !== claimed.sourceAccountId) {
      throw new Error('Source file moved to a different storage account before migration finished.');
    }
    if (file.sizeBytes !== claimed.totalBytes) {
      throw new Error(
        `Source file size changed during migration (expected ${claimed.totalBytes} bytes, got ${file.sizeBytes} bytes).`,
      );
    }
    if (claimed.sourceAccountId === claimed.destinationAccountId) {
      throw new Error('Destination Drive must be different from source Drive.');
    }

    const [sourceAccount] = await db
      .select()
      .from(storageAccounts)
      .where(and(eq(storageAccounts.id, claimed.sourceAccountId), eq(storageAccounts.userId, userId)))
      .limit(1);

    const [destAccount] = await db
      .select()
      .from(storageAccounts)
      .where(
        and(eq(storageAccounts.id, claimed.destinationAccountId), eq(storageAccounts.userId, userId)),
      )
      .limit(1);

    if (!sourceAccount || sourceAccount.status === 'disconnected') {
      throw new Error('Source storage account is unavailable or disconnected.');
    }
    if (!destAccount || !destAccount.isEnabled || destAccount.status !== 'connected') {
      throw new Error('Destination storage account is unavailable or disabled.');
    }

    const sourceAdapter = await createProviderAdapter(sourceAccount);
    destAdapter = await createProviderAdapter(destAccount);

    if (!destUploadId) {
      const init = await destAdapter.initUpload({
        fileId: claimed.id,
        fileName: file.name,
        mimeType: file.mimeType,
        expectedSizeBytes: file.sizeBytes,
      });
      destUploadId = init.providerUploadId;
      await db
        .update(migrationJobs)
        .set({ destUploadId, updatedAt: new Date() })
        .where(eq(migrationJobs.id, claimed.id));
    }

    const totalBytes = file.sizeBytes;
    const startByte = claimed.bytesCopied;

    let chunk: Uint8Array;
    let isFinal: boolean;

    if (totalBytes === 0) {
      chunk = new Uint8Array(0);
      isFinal = true;
    } else {
      const remaining = totalBytes - startByte;
      if (remaining <= 0) {
        throw new Error(`Invalid migration offset (${startByte} >= ${totalBytes}).`);
      }
      const chunkLength = Math.min(MIGRATION_CHUNK_BYTES, remaining);
      const endByte = startByte + chunkLength - 1;
      isFinal = startByte + chunkLength >= totalBytes;

      const dl = await sourceAdapter.download(file.providerFileId, `bytes=${startByte}-${endByte}`);
      if (dl.contentRange) {
        const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(dl.contentRange.trim());
        if (match) {
          const rangeStart = Number(match[1]);
          const rangeEnd = Number(match[2]);
          const rangeTotal = match[3] === '*' ? null : Number(match[3]);
          if (
            rangeStart !== startByte ||
            rangeEnd !== endByte ||
            (rangeTotal !== null && rangeTotal !== totalBytes)
          ) {
            throw new Error(`Unexpected Content-Range from source Drive: ${dl.contentRange}`);
          }
        }
      }
      chunk = await readStreamExact(dl.stream, chunkLength);
    }

    const uploadRes = await destAdapter.uploadChunk({
      providerUploadId: destUploadId,
      partNumber: Math.floor(startByte / MIGRATION_CHUNK_BYTES) + 1,
      startByte,
      totalBytes,
      chunk,
      chunkLength: chunk.byteLength,
      isFinal,
    });

    const nextBytesCopied = startByte + chunk.byteLength;

    if (!isFinal) {
      const now = new Date();
      const [updated] = await db
        .update(migrationJobs)
        .set({
          status: 'copying',
          bytesCopied: nextBytesCopied,
          destUploadId,
          updatedAt: now,
        })
        .where(and(eq(migrationJobs.id, claimed.id), eq(migrationJobs.status, 'verifying')))
        .returning();

      return (
        updated ?? {
          ...claimed,
          status: 'copying',
          bytesCopied: nextBytesCopied,
          destUploadId,
          updatedAt: now,
        }
      );
    }

    const completedMeta =
      uploadRes.completedProviderFile ??
      (await destAdapter.completeUpload({
        providerUploadId: destUploadId,
        parts: [],
      }));

    destProviderFileId = completedMeta.providerFileId;

    // Review Focus #4: strictly verify size (and checksum when both sides report one) before touching DB or source.
    if (completedMeta.sizeBytes !== file.sizeBytes) {
      throw new Error(
        `Verification failed: size mismatch (expected ${file.sizeBytes} bytes, got ${completedMeta.sizeBytes} bytes).`,
      );
    }
    if (file.checksum && completedMeta.checksum && completedMeta.checksum !== file.checksum) {
      throw new Error(
        `Verification failed: checksum mismatch (expected ${file.checksum}, got ${completedMeta.checksum}).`,
      );
    }

    const oldProviderFileId = file.providerFileId;
    const finishedAt = new Date();

    const batchResults = await db.batch([
      db
        .update(files)
        .set({
          storageAccountId: destAccount.id,
          providerFileId: completedMeta.providerFileId,
          checksum: completedMeta.checksum ?? file.checksum,
          providerEtag: completedMeta.eTag ?? file.providerEtag,
          providerModifiedAt: completedMeta.modifiedAt ?? finishedAt,
          updatedAt: finishedAt,
        })
        .where(and(eq(files.id, file.id), eq(files.storageAccountId, sourceAccount.id))),
      db
        .update(storageAccounts)
        .set({
          quotaUsedBytes: sql`coalesce(${storageAccounts.quotaUsedBytes}, 0) + ${file.sizeBytes}`,
          quotaAvailableBytes: sql`CASE WHEN ${storageAccounts.quotaAvailableBytes} IS NOT NULL THEN max(0, ${storageAccounts.quotaAvailableBytes} - ${file.sizeBytes}) ELSE NULL END`,
          updatedAt: finishedAt,
        })
        .where(sql`${storageAccounts.id} = ${destAccount.id} AND changes() > 0`),
      db
        .update(storageAccounts)
        .set({
          quotaUsedBytes: sql`CASE WHEN ${storageAccounts.quotaUsedBytes} IS NOT NULL THEN max(0, ${storageAccounts.quotaUsedBytes} - ${file.sizeBytes}) ELSE NULL END`,
          quotaAvailableBytes: sql`CASE
            WHEN ${storageAccounts.quotaAvailableBytes} IS NULL THEN NULL
            WHEN ${storageAccounts.quotaTotalBytes} IS NOT NULL THEN min(${storageAccounts.quotaTotalBytes}, ${storageAccounts.quotaAvailableBytes} + ${file.sizeBytes})
            ELSE ${storageAccounts.quotaAvailableBytes} + ${file.sizeBytes}
          END`,
          updatedAt: finishedAt,
        })
        .where(sql`${storageAccounts.id} = ${sourceAccount.id} AND changes() > 0`),
      db
        .update(migrationJobs)
        .set({
          status: 'completed',
          bytesCopied: totalBytes,
          destUploadId,
          destProviderFileId: completedMeta.providerFileId,
          errorMessage: null,
          updatedAt: finishedAt,
          finishedAt,
        })
        .where(sql`${migrationJobs.id} = ${claimed.id} AND changes() > 0`)
        .returning(),
    ]);

    const completedRows = batchResults[3] as Array<typeof migrationJobs.$inferSelect> | undefined;
    const completedJob = completedRows?.[0];
    if (!completedJob) {
      throw new Error('Source file changed concurrently before migration commit.');
    }

    // ONLY delete source Drive object AFTER db.batch has committed cleanly.
    if (claimed.deleteSourceAfterVerify) {
      try {
        await sourceAdapter.delete(oldProviderFileId);
      } catch (delErr) {
        console.error(
          `Post-migration source delete failed for file ${file.id} on account ${sourceAccount.id}:`,
          delErr instanceof Error ? delErr.message : String(delErr),
        );
      }
    }

    await recordActivity(
      {
        userId,
        action: 'file.migrated',
        resourceType: 'file',
        resourceId: file.id,
        status: 'success',
        metadata: {
          jobId: claimed.id,
          sourceAccountId: sourceAccount.id,
          destinationAccountId: destAccount.id,
          sizeBytes: file.sizeBytes,
          deletedSource: claimed.deleteSourceAfterVerify,
        },
      },
      db,
    );

    return completedJob;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Migration step failed.';

    if (destAdapter) {
      if (destProviderFileId) {
        try {
          await destAdapter.delete(destProviderFileId);
        } catch {
          // Best-effort cleanup of unverified/uncommitted destination copy
        }
      } else if (destUploadId) {
        try {
          await destAdapter.abortUpload(destUploadId);
        } catch {
          // Best-effort abort of incomplete destination upload session
        }
      }
    }

    const failed = await failJobSafely(db, claimed.id, message, {
      destUploadId,
      destProviderFileId,
    });

    await recordActivity(
      {
        userId,
        action: 'file.migrated',
        resourceType: 'file',
        resourceId: claimed.fileId,
        status: 'failure',
        metadata: {
          jobId: claimed.id,
          sourceAccountId: claimed.sourceAccountId,
          destinationAccountId: claimed.destinationAccountId,
          error: message,
        },
      },
      db,
    );

    return (
      failed ?? {
        ...claimed,
        status: 'failed',
        destUploadId,
        destProviderFileId,
        errorMessage: message,
        updatedAt: new Date(),
        finishedAt: new Date(),
      }
    );
  }
}

export async function cancelMigrationJob(
  jobId: string,
  userId: string,
  db: Database = getDb(),
): Promise<void> {
  const [job] = await db
    .select()
    .from(migrationJobs)
    .where(and(eq(migrationJobs.id, jobId), eq(migrationJobs.userId, userId)))
    .limit(1);

  if (!job) {
    throw new MigrationError(404, 'NOT_FOUND', 'Migration job not found.');
  }

  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return;
  }

  const now = new Date();
  const staleLeaseCutoff = new Date(now.getTime() - STALE_VERIFYING_LEASE_MS);
  if (job.status === 'verifying' && job.updatedAt >= staleLeaseCutoff) {
    throw new MigrationError(
      409,
      'MIGRATION_CONFLICT',
      'Cannot cancel a migration job while a step is actively running.',
    );
  }

  const cancelStatusClause =
    job.status === 'verifying'
      ? and(eq(migrationJobs.status, 'verifying'), lt(migrationJobs.updatedAt, staleLeaseCutoff))
      : inArray(migrationJobs.status, ['queued', 'copying']);
  const [cancelled] = await db
    .update(migrationJobs)
    .set({ status: 'cancelled', updatedAt: now, finishedAt: now })
    .where(
      and(
        eq(migrationJobs.id, job.id),
        eq(migrationJobs.userId, userId),
        cancelStatusClause,
      ),
    )
    .returning();

  if (!cancelled) {
    throw new MigrationError(
      409,
      'MIGRATION_CONFLICT',
      'Cannot cancel a migration job while a step is actively running.',
    );
  }

  if (cancelled.destUploadId) {
    const [destAccount] = await db
      .select()
      .from(storageAccounts)
      .where(
        and(eq(storageAccounts.id, cancelled.destinationAccountId), eq(storageAccounts.userId, userId)),
      )
      .limit(1);

    if (destAccount && destAccount.status !== 'disconnected') {
      try {
        const destAdapter = await createProviderAdapter(destAccount);
        await destAdapter.abortUpload(cancelled.destUploadId);
      } catch {
        // Best-effort abort
      }
    }
  }
}

export async function enqueueAccountEvacuation(
  userId: string,
  sourceAccountId: string,
  destinationAccountId: string | null,
  db: Database = getDb(),
): Promise<Array<typeof migrationJobs.$inferSelect>> {
  const [sourceAccount] = await db
    .select()
    .from(storageAccounts)
    .where(and(eq(storageAccounts.id, sourceAccountId), eq(storageAccounts.userId, userId)))
    .limit(1);

  if (!sourceAccount) {
    throw new MigrationError(404, 'NOT_FOUND', 'Storage account not found.');
  }

  if (destinationAccountId && destinationAccountId === sourceAccountId) {
    throw new MigrationError(
      400,
      'INVALID_DESTINATION',
      'Destination Drive must be different from source Drive.',
    );
  }

  const sourceFiles = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.storageAccountId, sourceAccountId),
        inArray(files.status, [...EVACUATABLE_FILE_STATUSES]),
      ),
    );

  if (sourceFiles.length === 0) {
    return [];
  }

  return enqueueFileMigrations(
    {
      userId,
      fileIds: sourceFiles.map((f) => f.id),
      destinationAccountId,
      deleteSourceAfterVerify: true,
    },
    db,
  );
}
