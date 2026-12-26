import { and, asc, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { ConflictResolution } from '@akaidrive/shared';
import { scheduleBackground } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { files, storageAccounts, syncJobs } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { getFileExtension, splitFileName } from '../lib/validation.js';
import { createProviderAdapter } from '../providers/factory.js';
import { isAuthExpiredError } from './google-oauth.js';
import { getRecycleRetentionDays } from './settings.js';
import { dispatchWebhookEvent } from './webhooks.js';

const SYNC_LEASE_MS = 10 * 60 * 1000;

export async function recoverStaleSyncs(leaseMs = SYNC_LEASE_MS): Promise<number> {
  const db = getDb();
  const now = new Date();
  const cutoff = new Date(now.getTime() - leaseMs);
  const staleAccounts = await db
    .select({ id: storageAccounts.id })
    .from(storageAccounts)
    .where(and(eq(storageAccounts.status, 'syncing'), lt(storageAccounts.updatedAt, cutoff)))
    .limit(20);

  if (staleAccounts.length === 0) return 0;

  await db.batch([
    db
      .update(storageAccounts)
      .set({ status: 'error', lastError: 'Previous sync timed out', updatedAt: now })
      .where(and(eq(storageAccounts.status, 'syncing'), lt(storageAccounts.updatedAt, cutoff))),
    db
      .update(syncJobs)
      .set({ status: 'failed', finishedAt: now })
      .where(and(eq(syncJobs.status, 'running'), lt(syncJobs.startedAt, cutoff))),
  ]);

  return staleAccounts.length;
}

const DEFAULT_SCHEDULED_SYNC_STALE_MS = 60 * 60 * 1000;

export async function runScheduledSyncs(
  limit = 1,
  staleMs = DEFAULT_SCHEDULED_SYNC_STALE_MS,
  db: Database = getDb(),
): Promise<{ synced: number; skipped: number; failed: number }> {
  const safeLimit = Math.max(1, limit);
  const cutoff = new Date(Date.now() - staleMs);

  const candidates = await db
    .select({
      id: storageAccounts.id,
      userId: storageAccounts.userId,
      isEnabled: storageAccounts.isEnabled,
      status: storageAccounts.status,
    })
    .from(storageAccounts)
    .where(
      and(
        eq(storageAccounts.provider, 'google_drive'),
        eq(storageAccounts.isEnabled, true),
        eq(storageAccounts.status, 'connected'),
        or(isNull(storageAccounts.lastSyncedAt), lt(storageAccounts.lastSyncedAt, cutoff)),
      ),
    )
    .orderBy(sql`${storageAccounts.lastSyncedAt} IS NOT NULL`, asc(storageAccounts.lastSyncedAt))
    .limit(safeLimit);

  let synced = 0;
  let skipped = 0;
  let failed = 0;

  for (const account of candidates) {
    if (!account.isEnabled || account.status !== 'connected') {
      skipped += 1;
      continue;
    }

    try {
      const job = await syncStorageAccount(account.id, account.userId);
      if (job.status === 'completed') {
        synced += 1;
      } else {
        failed += 1;
      }
    } catch (err) {
      failed += 1;
      console.error(
        `Scheduled sync failed for account ${account.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return { synced, skipped, failed };
}

export async function syncStorageAccount(
  accountId: string,
  userId: string,
  ip?: string | null,
) {
  const db = getDb();
  const [account] = await db
    .select()
    .from(storageAccounts)
    .where(and(eq(storageAccounts.id, accountId), eq(storageAccounts.userId, userId)))
    .limit(1);

  if (!account) throw new Error('Storage account not found');
  if (account.provider !== 'google_drive') {
    throw new Error('Synchronization is only supported for Google Drive accounts');
  }

  if (account.status === 'disconnected') {
    throw new Error('Storage account is disconnected');
  }
  const staleSyncCutoff = new Date(Date.now() - SYNC_LEASE_MS);
  if (account.status === 'syncing' && (!account.updatedAt || account.updatedAt > staleSyncCutoff)) {
    throw new Error('Synchronization is already in progress for this account');
  }

  const [claimed] = await db
    .update(storageAccounts)
    .set({ status: 'syncing', updatedAt: new Date() })
    .where(
      and(
        eq(storageAccounts.id, account.id),
        ne(storageAccounts.status, 'disconnected'),
        or(ne(storageAccounts.status, 'syncing'), lt(storageAccounts.updatedAt, staleSyncCutoff)),
      ),
    )
    .returning({ id: storageAccounts.id });

  if (!claimed) {
    throw new Error('Synchronization is already in progress or account is disconnected');
  }

  const [job] = await db
    .insert(syncJobs)
    .values({
      storageAccountId: account.id,
      userId,
      status: 'running',
    })
    .returning();

  let changesCount = 0;
  let errorsCount = 0;
  const failedItems: Array<{ id?: string; name?: string; error: string }> = [];

  try {
    const adapter = await createProviderAdapter(account);
    if (!adapter.listChanges) {
      throw new Error('Provider adapter does not support change listing');
    }

    const { nextCursor, changes } = await adapter.listChanges(account.syncCursor);
    const lastSyncTime = account.lastSyncedAt ?? new Date(0);
    const retentionDays = await getRecycleRetentionDays(db);
    const existingRows = await db
      .select()
      .from(files)
      .where(eq(files.storageAccountId, account.id));
    const existingByProviderId = new Map(existingRows.map((row) => [row.providerFileId, row]));

    type BatchItem = Parameters<typeof db.batch>[0][number];
    const pendingWrites: BatchItem[] = [];
    const detectedConflicts: Array<{
      fileId: string;
      name: string;
      providerName: string;
      providerSizeBytes: number;
      storageAccountId: string;
    }> = [];

    for (const change of changes) {
      try {
        const existing = existingByProviderId.get(change.providerFileId);

        if (change.removed) {
          if (existing && existing.status === 'active') {
            pendingWrites.push(
              db
                .update(files)
                .set({ status: 'missing', updatedAt: new Date() })
                .where(eq(files.id, existing.id)),
            );
            changesCount += 1;
          }
          continue;
        }

        const remote = change.file;
        if (!remote) continue;

        if (remote.trashed) {
          if (existing && existing.status !== 'trashed') {
            const now = new Date();
            pendingWrites.push(
              db
                .update(files)
                .set({
                  status: 'trashed',
                  deletedAt: existing.deletedAt ?? now,
                  purgeAfterAt: existing.purgeAfterAt ?? new Date(now.getTime() + retentionDays * 86_400_000),
                  originalFolderId: existing.originalFolderId ?? existing.folderId,
                  updatedAt: now,
                })
                .where(eq(files.id, existing.id)),
            );
            changesCount += 1;
          }
          continue;
        }

        if (!existing) {
          const ext = getFileExtension(remote.name);
          const newRecord = {
            userId,
            folderId: null,
            storageAccountId: account.id,
            providerFileId: remote.providerFileId,
            name: remote.name,
            mimeType: remote.mimeType || 'application/octet-stream',
            extension: ext,
            sizeBytes: remote.sizeBytes,
            checksum: remote.checksum ?? null,
            providerModifiedAt: remote.modifiedAt ?? new Date(),
            status: 'active' as const,
          };
          pendingWrites.push(db.insert(files).values(newRecord).onConflictDoNothing());
          existingByProviderId.set(remote.providerFileId, {
            id: '',
            providerEtag: null,
            conflictDataJson: null,
            originalFolderId: null,
            deletedAt: null,
            purgeAfterAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...newRecord,
          });
          changesCount += 1;
        } else {
          if (existing.status === 'trashed' || existing.status === 'missing') {
            pendingWrites.push(
              db
                .update(files)
                .set({
                  status: 'active',
                  ...(remote.checksum ? { checksum: remote.checksum } : {}),
                  deletedAt: null,
                  purgeAfterAt: null,
                  updatedAt: new Date(),
                })
                .where(eq(files.id, existing.id)),
            );
            changesCount += 1;
            continue;
          }

          const remoteChanged =
            remote.name !== existing.name ||
            remote.sizeBytes !== existing.sizeBytes ||
            (remote.checksum && remote.checksum !== existing.checksum);

          const localModifiedSinceLastSync = existing.updatedAt > lastSyncTime;

          if (remoteChanged && localModifiedSinceLastSync) {
            // FR-SYNC-003: Detect conflict without silently overwriting newer content
            pendingWrites.push(
              db
                .update(files)
                .set({
                  status: 'conflict',
                  conflictDataJson: {
                    providerName: remote.name,
                    providerSizeBytes: remote.sizeBytes,
                    providerChecksum: remote.checksum ?? null,
                    providerModifiedAt: remote.modifiedAt?.toISOString() ?? null,
                  },
                  updatedAt: new Date(),
                })
                .where(eq(files.id, existing.id)),
            );
            if (existing.status !== 'conflict') {
              detectedConflicts.push({
                fileId: existing.id,
                name: existing.name,
                providerName: remote.name,
                providerSizeBytes: remote.sizeBytes,
                storageAccountId: account.id,
              });
            }
            changesCount += 1;
          } else if (remoteChanged) {
            const ext = getFileExtension(remote.name);
            pendingWrites.push(
              db
                .update(files)
                .set({
                  name: remote.name,
                  extension: ext,
                  sizeBytes: remote.sizeBytes,
                  checksum: remote.checksum ?? existing.checksum,
                  providerModifiedAt: remote.modifiedAt ?? new Date(),
                  updatedAt: new Date(),
                })
                .where(eq(files.id, existing.id)),
            );
            changesCount += 1;
          }
        }
      } catch (itemErr) {
        errorsCount += 1;
        failedItems.push({
          id: change.providerFileId,
          name: change.file?.name,
          error: itemErr instanceof Error ? itemErr.message : 'Sync item failed',
        });
      }
    }

    for (let i = 0; i < pendingWrites.length; i += 50) {
      const chunk = pendingWrites.slice(i, i + 50);
      await db.batch(chunk as unknown as [Parameters<typeof db.batch>[0][0], ...Parameters<typeof db.batch>[0]]);
    }

    for (const conflict of detectedConflicts) {
      scheduleBackground(dispatchWebhookEvent(userId, 'sync.conflict', conflict, db));
    }

    const now = new Date();
    const quota = await adapter.getQuota();
    const [updatedAccount] = await db
      .update(storageAccounts)
      .set({
        status: account.isEnabled ? 'connected' : 'disabled',
        syncCursor: nextCursor,
        lastSyncedAt: now,
        lastError: null,
        quotaTotalBytes: quota.totalBytes,
        quotaUsedBytes: quota.usedBytes,
        quotaAvailableBytes: quota.availableBytes,
        quotaUpdatedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(storageAccounts.id, account.id),
          eq(storageAccounts.status, 'syncing'),
        ),
      )
      .returning({ id: storageAccounts.id });
    if (!updatedAccount) {
      await db
        .update(storageAccounts)
        .set({
          syncCursor: nextCursor,
          lastSyncedAt: now,
          quotaTotalBytes: quota.totalBytes,
          quotaUsedBytes: quota.usedBytes,
          quotaAvailableBytes: quota.availableBytes,
          quotaUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(storageAccounts.id, account.id));
    }

    const [finishedJob] = await db
      .update(syncJobs)
      .set({
        status: 'completed',
        changesCount,
        errorsCount,
        failedItemsJson: failedItems,
        finishedAt: now,
      })
      .where(eq(syncJobs.id, job.id))
      .returning();

    await recordActivity({
      userId,
      action: 'storage.synced',
      resourceType: 'storage_account',
      resourceId: account.id,
      status: 'success',
      ip,
      metadata: { changesCount, errorsCount },
    });

    return finishedJob;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Synchronization failed';
    await db
      .update(storageAccounts)
      .set({
        status: isAuthExpiredError(err) || account.status === 'auth_expired' ? 'auth_expired' : 'error',
        lastError: msg,
        updatedAt: new Date(),
      })
      .where(eq(storageAccounts.id, account.id));

    const [failedJob] = await db
      .update(syncJobs)
      .set({
        status: 'failed',
        changesCount,
        errorsCount: errorsCount + 1,
        failedItemsJson: [...failedItems, { error: msg }],
        finishedAt: new Date(),
      })
      .where(eq(syncJobs.id, job.id))
      .returning();

    await recordActivity({
      userId,
      action: 'storage.synced',
      resourceType: 'storage_account',
      resourceId: account.id,
      status: 'failure',
      ip,
      metadata: { error: msg },
    });

    return failedJob;
  }
}

export async function resolveConflict(
  fileId: string,
  userId: string,
  resolution: ConflictResolution,
) {
  const db = getDb();
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .limit(1);

  if (!file || file.status !== 'conflict') {
    throw new Error('Conflicted file not found');
  }

  const conflict = (file.conflictDataJson || {}) as {
    providerName?: string;
    providerSizeBytes?: number;
    providerChecksum?: string | null;
    providerModifiedAt?: string | null;
  };

  if (resolution === 'keep_akaidrive') {
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, file.storageAccountId))
      .limit(1);
    if (account) {
      const adapter = await createProviderAdapter(account);
      await adapter.rename(file.providerFileId, file.name);
    }
    const [updated] = await db
      .update(files)
      .set({ status: 'active', conflictDataJson: null, updatedAt: new Date() })
      .where(and(eq(files.id, file.id), eq(files.userId, userId), eq(files.status, 'conflict')))
      .returning();
    if (!updated) {
      throw new Error('Conflict is already being resolved');
    }
    return updated;
  }

  if (resolution === 'keep_provider') {
    const nextName = conflict.providerName || file.name;
    const ext = getFileExtension(nextName);
    const [updated] = await db
      .update(files)
      .set({
        name: nextName,
        extension: ext,
        sizeBytes: conflict.providerSizeBytes ?? file.sizeBytes,
        checksum: conflict.providerChecksum ?? file.checksum,
        providerModifiedAt: conflict.providerModifiedAt
          ? new Date(conflict.providerModifiedAt)
          : file.providerModifiedAt,
        status: 'active',
        conflictDataJson: null,
        updatedAt: new Date(),
      })
      .where(and(eq(files.id, file.id), eq(files.userId, userId), eq(files.status, 'conflict')))
      .returning();
    if (!updated) {
      throw new Error('Conflict is already being resolved');
    }
    return updated;
  }

  // save_both: create an independent copy on the storage provider so deleting one never deletes the other
  const copyName = conflict.providerName
    ? (() => {
        const { stem, extWithDot } = splitFileName(conflict.providerName);
        return `${stem} (provider copy)${extWithDot}`;
      })()
    : `${file.name} (provider copy)`;

  const [account] = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.id, file.storageAccountId))
    .limit(1);

  if (!account || account.status === 'disconnected') {
    throw new Error('Storage account is disconnected; cannot create a second copy');
  }

  const [claimed] = await db
    .update(files)
    .set({ status: 'active', conflictDataJson: null, updatedAt: new Date() })
    .where(and(eq(files.id, file.id), eq(files.userId, userId), eq(files.status, 'conflict')))
    .returning();

  if (!claimed) {
    throw new Error('Conflict is already being resolved');
  }

  const restoreConflict = async () => {
    try {
      await db
        .update(files)
        .set({ status: 'conflict', conflictDataJson: file.conflictDataJson, updatedAt: new Date() })
        .where(eq(files.id, file.id));
    } catch {
      // Best-effort rollback; leave original error to propagate to caller.
    }
  };

  const adapter = await createProviderAdapter(account);
  if (!adapter.copy) {
    await restoreConflict();
    throw new Error('Storage provider does not support duplicating files for save_both');
  }

  let copied;
  try {
    copied = await adapter.copy(file.providerFileId, copyName);
  } catch (err) {
    await restoreConflict();
    throw err;
  }

  const copySizeBytes = copied.sizeBytes || conflict.providerSizeBytes || file.sizeBytes;
  const now = new Date();
  try {
    await db.batch([
      db
        .insert(files)
        .values({
          userId: file.userId,
          folderId: file.folderId,
          storageAccountId: file.storageAccountId,
          providerFileId: copied.providerFileId,
          name: copyName,
          mimeType: copied.mimeType || file.mimeType,
          extension: getFileExtension(copyName),
          sizeBytes: copySizeBytes,
          checksum: copied.checksum ?? conflict.providerChecksum ?? file.checksum,
          providerModifiedAt: copied.modifiedAt ?? now,
          status: 'active',
        })
        .onConflictDoNothing(),
      db
        .update(storageAccounts)
        .set({
          quotaUsedBytes: sql`coalesce(${storageAccounts.quotaUsedBytes}, 0) + ${copySizeBytes}`,
          quotaAvailableBytes: sql`CASE WHEN ${storageAccounts.quotaAvailableBytes} IS NOT NULL THEN max(0, ${storageAccounts.quotaAvailableBytes} - ${copySizeBytes}) ELSE NULL END`,
          updatedAt: now,
        })
        .where(sql`${storageAccounts.id} = ${file.storageAccountId} AND changes() > 0`),
    ]);
  } catch (err) {
    await adapter.delete(copied.providerFileId).catch(() => undefined);
    await restoreConflict();
    throw err;
  }

  return claimed;
}
