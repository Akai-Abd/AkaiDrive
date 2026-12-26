import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { getEnv, scheduleBackground } from '../config/env.js';
import { getDb } from '../db/index.js';
import { files, migrationJobs, storageAccounts, syncJobs, uploads, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { notifyAdmins } from '../lib/mailer.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid } from '../lib/validation.js';
import { requireSession } from '../middleware/auth.js';
import { createProviderAdapter } from '../providers/factory.js';
import { isAuthExpiredError, revokeGoogleToken } from '../services/google-oauth.js';
import {
  enqueueAccountEvacuation,
  MigrationError,
  serializeMigrationJob,
} from '../services/migrations.js';
import { syncStorageAccount } from '../services/sync.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

export function registerStorageRoutes(app: AppHono): void {
  app.use('/api/storage-accounts/*', requireSession);

  app.post(
    '/api/storage-accounts/request-access',
    rateLimit({ bucket: 'storage-request-access', maxRequests: 5, windowSeconds: 3600 }),
    async (c) => {
    const schema = z.object({
      email: z.string().trim().email('Please enter a valid Google account email').max(255).optional(),
    });
    const parsed = schema.safeParse((await parseJsonBody(c)) ?? {});
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid email' },
        },
        400,
      );
    }

    const authUser = c.get('authUser')!;
    if (authUser.role === 'admin' || authUser.driveAccessStatus === 'approved') {
      return c.json({
        success: true,
        data: {
          driveAccessStatus: 'approved' as const,
          driveAccessEmail: authUser.driveAccessEmail ?? authUser.email,
          driveAccessRequestedAt: authUser.driveAccessRequestedAt,
        },
      });
    }

    const targetEmail = (parsed.data.email || authUser.email).toLowerCase();
    const now = new Date();
    const db = getDb();

    // Avoid spamming admins if the same pending request already exists.
    if (
      authUser.driveAccessStatus === 'pending' &&
      authUser.driveAccessEmail?.toLowerCase() === targetEmail
    ) {
      return c.json({
        success: true,
        data: {
          driveAccessStatus: 'pending' as const,
          driveAccessEmail: targetEmail,
          driveAccessRequestedAt: authUser.driveAccessRequestedAt ?? now,
        },
      });
    }

    await db
      .update(users)
      .set({
        driveAccessStatus: 'pending',
        driveAccessEmail: targetEmail,
        driveAccessRequestedAt: now,
        driveAccessReviewedAt: null,
        updatedAt: now,
      })
      .where(eq(users.id, authUser.id));

    await recordActivity({
      userId: authUser.id,
      action: 'storage.access_requested',
      resourceType: 'user',
      resourceId: authUser.id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { email: targetEmail },
    });

    notifyAdmins(
      db,
      `Google Drive access requested: ${targetEmail}`,
      `User "${authUser.name}" (${authUser.email}) requested Google Drive access for ${targetEmail}.\n\nApprove or reject their request in Settings -> Admin: Google Drive Access Requests.`,
    );

    return c.json({
      success: true,
      data: {
        driveAccessStatus: 'pending' as const,
        driveAccessEmail: targetEmail,
        driveAccessRequestedAt: now,
      },
    });
  });

  app.get('/api/storage-accounts', async (c) => {
    const db = getDb();
    const rows = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.userId, c.get('authUser')!.id))
      .orderBy(storageAccounts.priority, storageAccounts.createdAt);

    return c.json({
      success: true,
      data: rows.map((a) => ({
        id: a.id,
        provider: a.provider,
        displayName: a.displayName,
        accountEmail: a.accountEmail,
        isEnabled: a.isEnabled,
        priority: a.priority,
        status: a.status,
        lastError: a.lastError,
        quotaTotalBytes: a.quotaTotalBytes,
        quotaUsedBytes: a.quotaUsedBytes,
        quotaAvailableBytes: a.quotaAvailableBytes,
        quotaUpdatedAt: a.quotaUpdatedAt,
        lastSyncedAt: a.lastSyncedAt,
        createdAt: a.createdAt,
      })),
    });
  });

  app.patch('/api/storage-accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const schema = z.object({
      displayName: z.string().trim().min(1).max(100).optional(),
      isEnabled: z.boolean().optional(),
      priority: z.number().int().min(1).max(10000).optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid input' },
        },
        400,
      );
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(storageAccounts)
      .where(and(eq(storageAccounts.id, id), eq(storageAccounts.userId, c.get('authUser')!.id)))
      .limit(1);

    if (!existing) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Storage account not found' } },
        404,
      );
    }

    const nextEnabled = parsed.data.isEnabled ?? existing.isEnabled;
    const nextStatus =
      parsed.data.isEnabled === false
        ? 'disabled'
        : parsed.data.isEnabled === true && existing.status === 'disabled'
          ? 'connected'
          : existing.status;

    const [updated] = await db
      .update(storageAccounts)
      .set({
        ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName } : {}),
        ...(parsed.data.isEnabled !== undefined ? { isEnabled: nextEnabled, status: nextStatus } : {}),
        ...(parsed.data.priority !== undefined ? { priority: parsed.data.priority } : {}),
        updatedAt: new Date(),
      })
      .where(eq(storageAccounts.id, id))
      .returning();

    return c.json({
      success: true,
      data: { id: updated.id, status: updated.status, isEnabled: updated.isEnabled },
    });
  });

  app.post(
    '/api/storage-accounts/:id/test',
    rateLimit({ bucket: 'storage-test', maxRequests: 20, windowSeconds: 60 }),
    async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const db = getDb();
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(and(eq(storageAccounts.id, id), eq(storageAccounts.userId, c.get('authUser')!.id)))
      .limit(1);

    if (!account) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Storage account not found' } },
        404,
      );
    }

    try {
      const adapter = await createProviderAdapter(account);
      const ok = await adapter.testConnection();
      const quota = await adapter.getQuota();
      const now = new Date();
      await db
        .update(storageAccounts)
        .set({
          status: ok ? (account.isEnabled ? 'connected' : 'disabled') : 'error',
          lastError: ok ? null : 'Connection test returned false',
          quotaTotalBytes: quota.totalBytes,
          quotaUsedBytes: quota.usedBytes,
          quotaAvailableBytes: quota.availableBytes,
          quotaUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(storageAccounts.id, account.id));

      return c.json({ success: true, data: { connected: ok, quota, quotaUpdatedAt: now } });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Connection test failed';
      await db
        .update(storageAccounts)
        .set({
          status: isAuthExpiredError(err) ? 'auth_expired' : 'error',
          lastError: message,
          updatedAt: new Date(),
        })
        .where(eq(storageAccounts.id, account.id));
      return c.json({ success: false, error: { code: 'CONNECTION_FAILED', message } }, 400);
    }
  });

  app.post(
    '/api/storage-accounts/:id/refresh-quota',
    rateLimit({ bucket: 'storage-refresh-quota', maxRequests: 20, windowSeconds: 60 }),
    async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const db = getDb();
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(and(eq(storageAccounts.id, id), eq(storageAccounts.userId, c.get('authUser')!.id)))
      .limit(1);

    if (!account) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Storage account not found' } },
        404,
      );
    }

    try {
      const adapter = await createProviderAdapter(account);
      const quota = await adapter.getQuota();
      const now = new Date();
      await db
        .update(storageAccounts)
        .set({
          quotaTotalBytes: quota.totalBytes,
          quotaUsedBytes: quota.usedBytes,
          quotaAvailableBytes: quota.availableBytes,
          quotaUpdatedAt: now,
          status: account.isEnabled ? 'connected' : 'disabled',
          lastError: null,
          updatedAt: now,
        })
        .where(eq(storageAccounts.id, account.id));

      return c.json({ success: true, data: { quota, quotaUpdatedAt: now } });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Quota refresh failed';
      await db
        .update(storageAccounts)
        .set({
          status: isAuthExpiredError(err) ? 'auth_expired' : 'error',
          lastError: message,
          updatedAt: new Date(),
        })
        .where(eq(storageAccounts.id, account.id));
      return c.json({ success: false, error: { code: 'PROVIDER_UNAVAILABLE', message } }, 400);
    }
  });

  app.post(
    '/api/storage-accounts/:id/sync',
    rateLimit({ bucket: 'storage-sync', maxRequests: 15, windowSeconds: 300 }),
    async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    try {
      const job = await syncStorageAccount(id, c.get('authUser')!.id, getClientIp(c));
      return c.json({ success: true, data: job });
    } catch (err) {
      return c.json(
        { success: false, error: { code: 'SYNC_FAILED', message: err instanceof Error ? err.message : 'Sync failed' } },
        400,
      );
    }
  });

  app.get('/api/storage-accounts/:id/sync-jobs', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const db = getDb();
    const jobs = await db
      .select()
      .from(syncJobs)
      .where(and(eq(syncJobs.storageAccountId, id), eq(syncJobs.userId, c.get('authUser')!.id)))
      .orderBy(desc(syncJobs.startedAt))
      .limit(20);
    return c.json({ success: true, data: jobs });
  });

  app.post('/api/storage-accounts/:id/evacuate', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const schema = z.object({
      destinationAccountId: z.string().uuid().nullable().optional(),
    });
    const parsed = schema.safeParse((await parseJsonBody(c)) ?? {});
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid evacuation request',
          },
        },
        400,
      );
    }

    try {
      const jobs = await enqueueAccountEvacuation(
        c.get('authUser')!.id,
        id,
        parsed.data.destinationAccountId ?? null,
      );
      return c.json({ success: true, data: jobs.map(serializeMigrationJob) }, 201);
    } catch (err) {
      if (err instanceof MigrationError) {
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.statusCode as ContentfulStatusCode,
        );
      }
      throw err;
    }
  });

  // Disconnect without deleting underlying Google Drive files (BR-009 / FR-STORAGE-004)
  app.delete('/api/storage-accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storage account ID' } },
        400,
      );
    }
    const db = getDb();
    const authUser = c.get('authUser')!;
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(and(eq(storageAccounts.id, id), eq(storageAccounts.userId, authUser.id)))
      .limit(1);

    if (!account) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Storage account not found' } },
        404,
      );
    }

    const now = new Date();
    const encryptionKey = getEnv().ENCRYPTION_KEY;
    const emptyCreds = await encryptSecret('{}', encryptionKey);

    if (account.provider === 'google_drive' && account.credentialsEncrypted) {
      try {
        const parsedCreds = JSON.parse(
          await decryptSecret(account.credentialsEncrypted, encryptionKey),
        ) as { refreshToken?: string; accessToken?: string };
        const tokenToRevoke = parsedCreds.refreshToken || parsedCreds.accessToken;
        if (tokenToRevoke) {
          scheduleBackground(revokeGoogleToken(tokenToRevoke));
        }
      } catch {
        // Ignore malformed/legacy credentials during disconnect.
      }
    }

    await db.batch([
      db.update(files).set({ status: 'missing', updatedAt: now }).where(eq(files.storageAccountId, account.id)),
      db
        .update(uploads)
        .set({
          status: 'cancelled',
          reservedBytes: 0,
          errorCode: 'ACCOUNT_DISCONNECTED',
          errorMessage: 'Storage account was disconnected',
          updatedAt: now,
        })
        .where(
          and(
            eq(uploads.storageAccountId, account.id),
            inArray(uploads.status, ['queued', 'preparing', 'uploading', 'processing']),
          ),
        ),
      db
        .update(migrationJobs)
        .set({
          status: 'cancelled',
          errorMessage: 'Storage account was disconnected',
          updatedAt: now,
          finishedAt: now,
        })
        .where(
          and(
            or(
              eq(migrationJobs.sourceAccountId, account.id),
              eq(migrationJobs.destinationAccountId, account.id),
            ),
            inArray(migrationJobs.status, ['queued', 'copying', 'verifying']),
          ),
        ),
      db
        .update(storageAccounts)
        .set({
          status: 'disconnected',
          isEnabled: false,
          syncCursor: null,
          credentialsEncrypted: emptyCreds,
          updatedAt: now,
        })
        .where(eq(storageAccounts.id, account.id)),
    ]);

    await recordActivity({
      userId: authUser.id,
      action: 'storage.disconnected',
      resourceType: 'storage_account',
      resourceId: account.id,
      status: 'success',
      ip: getClientIp(c),
    });

    return c.json({ success: true, data: { disconnected: true } });
  });
}
