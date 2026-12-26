import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { isInlinePreviewable } from '@akaidrive/shared';
import { getDb } from '../db/index.js';
import { files, folders, storageAccounts, uploads } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid } from '../lib/validation.js';
import { isTargetWithinApiKeyScope, requireApiKeyScope } from '../middleware/auth.js';
import { createProviderAdapter } from '../providers/factory.js';
import { getRecycleRetentionDays } from '../services/settings.js';
import { buildFileStreamResponse } from '../services/sharing.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';
import { executeChunkUpload, executeInitUpload, initUploadSchema } from './uploads.js';

const createFolderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  parentId: z.string().uuid().nullable().optional(),
  color: z.string().trim().max(32).nullable().optional(),
  icon: z.string().trim().max(32).nullable().optional(),
});

export function registerApiV1Routes(app: AppHono): void {
  app.use('/api/v1/*', rateLimit({ bucket: 'api-v1', maxRequests: 120, windowSeconds: 60 }));

  app.post('/api/v1/uploads/init', requireApiKeyScope('files:write'), async (c) => {
    const parsed = initUploadSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'INVALID_FILE',
            message: parsed.error.issues[0]?.message || 'Invalid upload metadata',
          },
        },
        400,
      );
    }

    const user = c.get('authUser')!;
    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    const resolvedFolderId =
      parsed.data.folderId === undefined ? apiKeyFolderId : parsed.data.folderId;

    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, resolvedFolderId, apiKeyFolderId);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    return executeInitUpload(c, parsed.data, resolvedFolderId);
  });

  app.put('/api/v1/uploads/:id/chunk', requireApiKeyScope('files:write'), async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }

    const db = getDb();
    const user = c.get('authUser')!;
    const [upload] = await db
      .select({ id: uploads.id, folderId: uploads.folderId })
      .from(uploads)
      .where(and(eq(uploads.id, id), eq(uploads.userId, user.id)))
      .limit(1);

    if (!upload) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Upload session not found' } },
        404,
      );
    }

    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, upload.folderId, apiKeyFolderId, db);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    return executeChunkUpload(c, id, user.id);
  });

  app.get('/api/v1/files', requireApiKeyScope('files:read'), async (c) => {
    const q = c.req.query();
    const requestedFolderId = q.folderId?.trim() || undefined;
    if (requestedFolderId && !isValidUuid(requestedFolderId)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folderId' } },
        400,
      );
    }

    const db = getDb();
    const user = c.get('authUser')!;
    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    const targetFolderId = requestedFolderId ?? apiKeyFolderId;

    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, targetFolderId, apiKeyFolderId, db);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    const page = Math.max(1, Number.parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(q.pageSize || '50', 10) || 50));

    const conditions: SQL[] = [eq(files.userId, user.id), eq(files.status, 'active')];
    if (targetFolderId) {
      conditions.push(eq(files.folderId, targetFolderId));
    }
    const whereExpr = and(...conditions);

    const [items, countRow] = await Promise.all([
      db
        .select({
          id: files.id,
          folderId: files.folderId,
          storageAccountId: files.storageAccountId,
          name: files.name,
          mimeType: files.mimeType,
          extension: files.extension,
          sizeBytes: files.sizeBytes,
          checksum: files.checksum,
          status: files.status,
          createdAt: files.createdAt,
          updatedAt: files.updatedAt,
        })
        .from(files)
        .where(whereExpr)
        .orderBy(desc(files.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db
        .select({ count: sql<number>`count(*)` })
        .from(files)
        .where(whereExpr),
    ]);

    return c.json({
      success: true,
      data: {
        files: items,
        pagination: {
          page,
          pageSize,
          total: Number(countRow[0]?.count ?? 0),
        },
      },
    });
  });

  app.get('/api/v1/files/:id/content', requireApiKeyScope('files:read'), async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } },
        400,
      );
    }

    const db = getDb();
    const user = c.get('authUser')!;
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.userId, user.id), eq(files.status, 'active')))
      .limit(1);

    if (!file) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }

    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, file.folderId, apiKeyFolderId, db);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, file.storageAccountId))
      .limit(1);

    if (!account || account.status === 'disconnected') {
      return c.json(
        {
          success: false,
          error: { code: 'PROVIDER_UNAVAILABLE', message: 'Storage account is disconnected' },
        },
        409,
      );
    }

    const adapter = await createProviderAdapter(account);
    const rangeHeader = c.req.header('range');
    let result;
    try {
      result = await adapter.download(file.providerFileId, rangeHeader, c.req.raw.signal);
    } catch (err) {
      const rawStatus = (err as { statusCode?: number }).statusCode;
      const status = rawStatus === 404 ? 404 : rawStatus === 416 ? 416 : 502;
      const code =
        status === 404
          ? 'NOT_FOUND'
          : status === 416
            ? 'RANGE_NOT_SATISFIABLE'
            : 'PROVIDER_UNAVAILABLE';
      return c.json(
        {
          success: false,
          error: {
            code,
            message: err instanceof Error ? err.message : 'Failed to fetch file from Google Drive',
          },
        },
        status,
      );
    }

    const download = c.req.query('download');
    const wantsDownload = download === '1' || download === 'true';
    return buildFileStreamResponse(file, result, {
      wantsDownload,
      cacheControl:
        wantsDownload || !isInlinePreviewable(file.mimeType, file.name)
          ? undefined
          : 'private, max-age=60',
    });
  });

  app.delete('/api/v1/files/:id', requireApiKeyScope('files:delete'), async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } },
        400,
      );
    }

    const db = getDb();
    const user = c.get('authUser')!;
    const [existing] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.userId, user.id)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }

    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, existing.folderId, apiKeyFolderId, db);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    if (existing.status === 'trashed') {
      return c.json({
        success: true,
        data: {
          id: existing.id,
          folderId: existing.folderId,
          name: existing.name,
          status: existing.status,
          deletedAt: existing.deletedAt,
          purgeAfterAt: existing.purgeAfterAt,
          updatedAt: existing.updatedAt,
        },
      });
    }

    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, existing.storageAccountId))
      .limit(1);
    if (account && account.status !== 'disconnected') {
      try {
        const adapter = await createProviderAdapter(account);
        await adapter.setTrashed?.(existing.providerFileId, true);
      } catch (err) {
        console.warn(
          `Best-effort provider trash failed for file ${existing.id}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    const retentionDays = await getRecycleRetentionDays(db);
    const now = new Date();
    const purgeAfterAt = new Date(now.getTime() + retentionDays * 86_400_000);

    const [updated] = await db
      .update(files)
      .set({
        status: 'trashed',
        deletedAt: now,
        purgeAfterAt,
        originalFolderId: existing.originalFolderId ?? existing.folderId,
        updatedAt: now,
      })
      .where(eq(files.id, id))
      .returning({
        id: files.id,
        folderId: files.folderId,
        name: files.name,
        status: files.status,
        deletedAt: files.deletedAt,
        purgeAfterAt: files.purgeAfterAt,
        updatedAt: files.updatedAt,
      });

    await recordActivity({
      userId: user.id,
      action: 'file.deleted',
      resourceType: 'file',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { name: existing.name, source: 'api_key' },
    });

    return c.json({ success: true, data: updated });
  });

  app.post('/api/v1/folders', requireApiKeyScope('files:write'), async (c) => {
    const parsed = createFolderSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid folder',
          },
        },
        400,
      );
    }

    const db = getDb();
    const user = c.get('authUser')!;
    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    const parentId = parsed.data.parentId === undefined ? apiKeyFolderId : parsed.data.parentId;

    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, parentId, apiKeyFolderId, db);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }
    if (parentId) {
      const [parent] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.id, parentId), eq(folders.userId, user.id), isNull(folders.deletedAt)))
        .limit(1);
      if (!parent) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Parent folder not found' } },
          404,
        );
      }
    }

    const [created] = await db
      .insert(folders)
      .values({
        userId: user.id,
        parentId,
        name: parsed.data.name,
        color: parsed.data.color ?? null,
        icon: parsed.data.icon ?? null,
      })
      .returning();

    return c.json({ success: true, data: created }, 201);
  });
}
