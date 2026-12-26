import { and, asc, desc, eq, isNull, notInArray, or, sql } from 'drizzle-orm';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { isInlinePreviewable } from '@akaidrive/shared';
import { getEnv, scheduleBackground } from '../config/env.js';
import { getDb } from '../db/index.js';
import { files, folders, permissions, shares, storageAccounts, uploads, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import {
  generateSecureToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../lib/crypto.js';
import { isValidUuid, readBodyBounded } from '../lib/validation.js';
import { buildZipResponseHeaders, createZipStoreStream } from '../lib/zip-stream.js';
import { rateLimit } from '../lib/rate-limit.js';
import { requireSession } from '../middleware/auth.js';
import { createProviderAdapter } from '../providers/factory.js';
import { RoutingError } from '../services/routing.js';
import {
  buildFileStreamResponse,
  collectFolderZipPlan,
  consumeShareDownload,
  findActiveShareByRawToken,
  getUserAccessForFolder,
  isFolderDescendantOf,
  refundShareDownload,
  refundShareUploadBudget,
  reserveShareUploadBudget,
  signShareUnlockCookie,
  touchShareAccess,
  verifyShareUnlockCookie,
} from '../services/sharing.js';
import { initiateUpload, processUploadChunk, UploadChunkError } from '../services/uploads.js';
import { dispatchWebhookEvent } from '../services/webhooks.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

const MAX_CHUNK_REQUEST_BYTES = 64 * 1024 * 1024; // Must stay below Cloudflare's 100 MB request cap
const NON_REFUNDABLE_CHUNK_ERROR_CODES = new Set([
  'UPLOAD_CONFLICT',
  'UPLOAD_CANCELLED',
  'INVALID_CHUNK_OFFSET',
  'INVALID_CHUNK_SIZE',
  'INVALID_UPLOAD',
  'FILE_TOO_LARGE',
  'CHUNK_TOO_LARGE',
  'NOT_FOUND',
]);

export function registerSharesRoutes(app: AppHono): void {
  app.get('/api/shares', requireSession, async (c) => {
    const db = getDb();
    const rows = await db
      .select({
        id: shares.id,
        fileId: shares.fileId,
        folderId: shares.folderId,
        tokenPrefix: shares.tokenPrefix,
        hasPassword: shares.passwordHash,
        allowDownload: shares.allowDownload,
        mode: shares.mode,
        maxFileSizeBytes: shares.maxFileSizeBytes,
        maxTotalBytes: shares.maxTotalBytes,
        uploadedTotalBytes: shares.uploadedTotalBytes,
        maxDownloads: shares.maxDownloads,
        accessCount: shares.accessCount,
        lastAccessedAt: shares.lastAccessedAt,
        expiresAt: shares.expiresAt,
        isActive: shares.isActive,
        createdAt: shares.createdAt,
        fileName: files.name,
        fileMimeType: files.mimeType,
        fileSizeBytes: files.sizeBytes,
        folderName: folders.name,
      })
      .from(shares)
      .leftJoin(files, eq(shares.fileId, files.id))
      .leftJoin(folders, eq(shares.folderId, folders.id))
      .where(eq(shares.ownerId, c.get('authUser')!.id))
      .orderBy(desc(shares.createdAt));

    return c.json({
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        fileId: r.fileId,
        folderId: r.folderId,
        targetType: r.fileId ? 'file' : 'folder',
        targetName: r.fileName ?? r.folderName ?? 'Deleted item',
        fileMimeType: r.fileMimeType,
        fileSizeBytes: r.fileSizeBytes,
        tokenPrefix: r.tokenPrefix,
        hasPassword: Boolean(r.hasPassword),
        allowDownload: r.allowDownload,
        mode: r.mode,
        maxFileSizeBytes: r.maxFileSizeBytes,
        maxTotalBytes: r.maxTotalBytes,
        uploadedTotalBytes: r.uploadedTotalBytes,
        maxDownloads: r.maxDownloads,
        accessCount: r.accessCount,
        lastAccessedAt: r.lastAccessedAt,
        expiresAt: r.expiresAt,
        isActive: r.isActive,
        createdAt: r.createdAt,
      })),
    });
  });

  app.post('/api/shares', requireSession, async (c) => {
    const schema = z
      .object({
        fileId: z.string().uuid().optional(),
        folderId: z.string().uuid().optional(),
        password: z.string().min(8, 'Share password must be at least 8 characters').max(128).nullable().optional(),
        allowDownload: z.boolean().default(true),
        mode: z.enum(['view', 'upload']).default('view'),
        maxFileSizeBytes: z.number().int().positive().nullable().optional(),
        maxTotalBytes: z.number().int().positive().nullable().optional(),
        maxDownloads: z.number().int().positive().nullable().optional(),
        expiresAt: z.string().datetime().nullable().optional(),
      })
      .refine((v) => Boolean(v.fileId) !== Boolean(v.folderId), {
        message: 'Provide either fileId or folderId',
      })
      .refine((v) => v.mode !== 'upload' || Boolean(v.folderId), {
        message: 'Upload drop-zones require a folderId',
      });

    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid share input' },
        },
        400,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;

    if (parsed.data.fileId) {
      const [file] = await db
        .select({ id: files.id, status: files.status })
        .from(files)
        .where(and(eq(files.id, parsed.data.fileId), eq(files.userId, userId)))
        .limit(1);
      if (!file || file.status !== 'active') {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Active file not found' } }, 404);
      }
    } else if (parsed.data.folderId) {
      const [folder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, parsed.data.folderId),
            eq(folders.userId, userId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!folder) {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Folder not found' } }, 404);
      }
    }

    const isUploadMode = parsed.data.mode === 'upload';
    const rawToken = `akd_sh_${generateSecureToken(24)}`;
    const passwordHash = parsed.data.password ? await hashPassword(parsed.data.password) : null;
    const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;

    const [created] = await db
      .insert(shares)
      .values({
        ownerId: userId,
        fileId: parsed.data.fileId ?? null,
        folderId: parsed.data.folderId ?? null,
        tokenHash: await sha256Hex(rawToken),
        tokenPrefix: rawToken.slice(0, 14),
        passwordHash,
        allowDownload: isUploadMode ? false : parsed.data.allowDownload,
        mode: parsed.data.mode,
        maxFileSizeBytes: isUploadMode ? (parsed.data.maxFileSizeBytes ?? null) : null,
        maxTotalBytes: isUploadMode ? (parsed.data.maxTotalBytes ?? null) : null,
        maxDownloads: isUploadMode ? null : (parsed.data.maxDownloads ?? null),
        expiresAt,
        isActive: true,
      })
      .returning();

    await recordActivity({
      userId,
      action: 'share.created',
      resourceType: 'share',
      resourceId: created.id,
      status: 'success',
      ip: getClientIp(c),
      metadata: {
        targetType: parsed.data.fileId ? 'file' : 'folder',
        mode: created.mode,
        allowDownload: created.allowDownload,
        hasPassword: Boolean(passwordHash),
      },
    });

    return c.json(
      {
        success: true,
        data: {
          id: created.id,
          token: rawToken,
          tokenPrefix: created.tokenPrefix,
          hasPassword: Boolean(passwordHash),
          allowDownload: created.allowDownload,
          mode: created.mode,
          maxFileSizeBytes: created.maxFileSizeBytes,
          maxTotalBytes: created.maxTotalBytes,
          uploadedTotalBytes: created.uploadedTotalBytes,
          maxDownloads: created.maxDownloads,
          accessCount: created.accessCount,
          lastAccessedAt: created.lastAccessedAt,
          expiresAt: created.expiresAt,
          isActive: created.isActive,
          createdAt: created.createdAt,
        },
      },
      201,
    );
  });

  app.patch('/api/shares/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid share ID' } }, 400);
    }

    const schema = z.object({
      allowDownload: z.boolean().optional(),
      isActive: z.boolean().optional(),
      expiresAt: z.string().datetime().nullable().optional(),
      password: z.string().min(8, 'Share password must be at least 8 characters').max(128).nullable().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid update' },
        },
        400,
      );
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(shares)
      .where(and(eq(shares.id, id), eq(shares.ownerId, c.get('authUser')!.id)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Share not found' } }, 404);
    }

    const passwordPatch =
      parsed.data.password === undefined
        ? {}
        : parsed.data.password === null
          ? { passwordHash: null }
          : { passwordHash: await hashPassword(parsed.data.password) };

    const [updated] = await db
      .update(shares)
      .set({
        ...(parsed.data.allowDownload !== undefined
          ? { allowDownload: existing.mode === 'upload' ? false : parsed.data.allowDownload }
          : existing.mode === 'upload'
            ? { allowDownload: false }
            : {}),
        ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
        ...(parsed.data.expiresAt !== undefined
          ? { expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null }
          : {}),
        ...passwordPatch,
      })
      .where(eq(shares.id, id))
      .returning();

    return c.json({
      success: true,
      data: {
        id: updated.id,
        allowDownload: updated.allowDownload,
        isActive: updated.isActive,
        expiresAt: updated.expiresAt,
        hasPassword: Boolean(updated.passwordHash),
      },
    });
  });

  app.post('/api/shares/:id/regenerate', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid share ID' } }, 400);
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(shares)
      .where(and(eq(shares.id, id), eq(shares.ownerId, c.get('authUser')!.id)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Share not found' } }, 404);
    }

    const rawToken = `akd_sh_${generateSecureToken(24)}`;
    await db
      .update(shares)
      .set({
        tokenHash: await sha256Hex(rawToken),
        tokenPrefix: rawToken.slice(0, 14),
        isActive: true,
      })
      .where(eq(shares.id, id));

    return c.json({ success: true, data: { token: rawToken, tokenPrefix: rawToken.slice(0, 14) } });
  });

  app.delete('/api/shares/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid share ID' } }, 400);
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [deleted] = await db
      .delete(shares)
      .where(and(eq(shares.id, id), eq(shares.ownerId, userId)))
      .returning({ id: shares.id });

    if (!deleted) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Share not found' } }, 404);
    }

    await recordActivity({
      userId,
      action: 'share.revoked',
      resourceType: 'share',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
    });

    return c.json({ success: true, data: { revoked: true } });
  });

  app.get(
    '/api/public/shares/:token',
    rateLimit({ bucket: 'share-view', maxRequests: 120, windowSeconds: 60 }),
    async (c) => {
    const token = c.req.param('token');
    const folderId = c.req.query('folderId');
    if (folderId && !isValidUuid(folderId)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folderId' } }, 400);
    }

    const db = getDb();
    const share = await findActiveShareByRawToken(token, db);
    if (!share) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Share link is invalid, expired, or revoked' } },
        404,
      );
    }

    const unlocked =
      !share.passwordHash ||
      (await verifyShareUnlockCookie(
        getCookie(c, `akd_share_${share.id}`),
        share.id,
        share.passwordHash,
      ));

    if (!unlocked) {
      return c.json({
        success: true,
        data: {
          locked: true,
          type: share.fileId ? 'file' : 'folder',
          mode: share.mode,
          allowDownload: share.mode === 'upload' ? false : share.allowDownload,
        },
      });
    }

    scheduleBackground(
      (folderId
        ? touchShareAccess(share.id, db)
        : Promise.all([
            touchShareAccess(share.id, db),
            recordActivity({
              userId: share.ownerId,
              action: 'share.accessed',
              resourceType: 'share',
              resourceId: share.id,
              status: 'success',
              ip: getClientIp(c),
            }),
          ])
      ).then(() => undefined),
    );

    if (share.mode === 'upload') {
      if (!share.folderId) {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Upload folder not found' } }, 404);
      }

      const [rootFolder] = await db
        .select({ id: folders.id, name: folders.name })
        .from(folders)
        .where(
          and(
            eq(folders.id, share.folderId),
            eq(folders.userId, share.ownerId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);

      if (!rootFolder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Upload folder is no longer available' } },
          404,
        );
      }

      return c.json({
        success: true,
        data: {
          locked: false,
          type: 'folder',
          mode: 'upload',
          allowDownload: false,
          expiresAt: share.expiresAt,
          rootFolder: { id: rootFolder.id, name: rootFolder.name },
          maxFileSizeBytes: share.maxFileSizeBytes,
          maxTotalBytes: share.maxTotalBytes,
          uploadedTotalBytes: share.uploadedTotalBytes,
          remainingTotalBytes:
            share.maxTotalBytes !== null
              ? Math.max(0, share.maxTotalBytes - share.uploadedTotalBytes)
              : null,
        },
      });
    }

    const remainingDownloads =
      share.maxDownloads !== null ? Math.max(0, share.maxDownloads - share.accessCount) : null;

    if (share.fileId) {
      const [file] = await db
        .select({
          id: files.id,
          name: files.name,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          status: files.status,
          createdAt: files.createdAt,
        })
        .from(files)
        .where(eq(files.id, share.fileId))
        .limit(1);

      if (!file || file.status !== 'active') {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Shared file is no longer available' } },
          404,
        );
      }

      return c.json({
        success: true,
        data: {
          locked: false,
          type: 'file',
          mode: 'view',
          allowDownload: share.allowDownload,
          maxDownloads: share.maxDownloads,
          remainingDownloads,
          expiresAt: share.expiresAt,
          file,
        },
      });
    }

    if (!share.folderId) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Shared folder not found' } }, 404);
    }

    const [rootFolder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, share.folderId), isNull(folders.deletedAt)))
      .limit(1);

    if (!rootFolder) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Shared folder is no longer available' } },
        404,
      );
    }

    const activeFolderId = folderId || rootFolder.id;
    if (activeFolderId !== rootFolder.id) {
      const isInside = await isFolderDescendantOf(activeFolderId, rootFolder.id, db);
      if (!isInside) {
        return c.json({ success: false, error: { code: 'FORBIDDEN', message: 'Folder is outside this share' } }, 403);
      }
    }

    const [childFolders, childFiles] = await Promise.all([
      db
        .select({ id: folders.id, name: folders.name, parentId: folders.parentId })
        .from(folders)
        .where(and(eq(folders.parentId, activeFolderId), isNull(folders.deletedAt)))
        .orderBy(asc(folders.name)),
      db
        .select({
          id: files.id,
          name: files.name,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          createdAt: files.createdAt,
        })
        .from(files)
        .where(and(eq(files.folderId, activeFolderId), eq(files.status, 'active')))
        .orderBy(asc(files.name)),
    ]);

    return c.json({
      success: true,
      data: {
        locked: false,
        type: 'folder',
        mode: 'view',
        allowDownload: share.allowDownload,
        maxDownloads: share.maxDownloads,
        remainingDownloads,
        expiresAt: share.expiresAt,
        rootFolder: { id: rootFolder.id, name: rootFolder.name },
        currentFolderId: activeFolderId,
        folders: childFolders,
        files: childFiles,
      },
    });
  });

  app.post(
    '/api/public/shares/:token/unlock',
    rateLimit({ bucket: 'share-unlock', maxRequests: 15, windowSeconds: 300 }),
    async (c) => {
    const token = c.req.param('token');
    const schema = z.object({ password: z.string().min(1) });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Password is required' } }, 400);
    }

    const share = await findActiveShareByRawToken(token);
    if (!share) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Share link is invalid, expired, or revoked' } },
        404,
      );
    }

    if (!share.passwordHash) {
      return c.json({ success: true, data: { unlocked: true } });
    }

    const ok = await verifyPassword(parsed.data.password, share.passwordHash);
    if (!ok) {
      return c.json({ success: false, error: { code: 'INVALID_PASSWORD', message: 'Incorrect share password' } }, 403);
    }

    const env = getEnv();
    setCookie(c, `akd_share_${share.id}`, await signShareUnlockCookie(share.id, share.passwordHash), {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: env.NODE_ENV === 'production',
      maxAge: 2 * 60 * 60,
    });

    return c.json({ success: true, data: { unlocked: true } });
  });

  app.get(
    '/api/public/shares/:token/content',
    rateLimit({ bucket: 'share-content', maxRequests: 120, windowSeconds: 60 }),
    async (c) => {
    const token = c.req.param('token');
    const fileId = c.req.query('fileId');
    const download = c.req.query('download');
    if (fileId && !isValidUuid(fileId)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid fileId' } }, 400);
    }

    const db = getDb();
    const share = await findActiveShareByRawToken(token, db);
    if (!share) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Share link is invalid, expired, or revoked' } },
        404,
      );
    }

    // Upload drop-zone tokens must never be used to read or download files.
    if (share.mode === 'upload') {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Upload drop-zone links cannot be used to access files' } },
        403,
      );
    }

    if (
      share.passwordHash &&
      !(await verifyShareUnlockCookie(
        getCookie(c, `akd_share_${share.id}`),
        share.id,
        share.passwordHash,
      ))
    ) {
      return c.json(
        { success: false, error: { code: 'LOCKED', message: 'Password required to access this share' } },
        403,
      );
    }

    const targetFileId = share.fileId ?? fileId;
    if (!targetFileId) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'fileId is required for folder shares' } },
        400,
      );
    }

    const [file] = await db.select().from(files).where(eq(files.id, targetFileId)).limit(1);
    if (!file || file.status !== 'active') {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }

    if (share.fileId && file.id !== share.fileId) {
      return c.json({ success: false, error: { code: 'FORBIDDEN', message: 'File is not part of this share' } }, 403);
    }

    if (share.folderId) {
      if (!file.folderId || !(await isFolderDescendantOf(file.folderId, share.folderId, db))) {
        return c.json(
          { success: false, error: { code: 'FORBIDDEN', message: 'File is outside the shared folder' } },
          403,
        );
      }
    }

    const wantsDownload = download === '1' || download === 'true';
    const inlineOk = isInlinePreviewable(file.mimeType, file.name);
    if (!share.allowDownload && (wantsDownload || !inlineOk)) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Downloads are disabled for this share' } },
        403,
      );
    }

    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, file.storageAccountId))
      .limit(1);

    if (!account || account.status === 'disconnected') {
      return c.json({ success: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'Storage account is disconnected' } }, 409);
    }

    // Non-previewable files are always served as attachments, so they count against maxDownloads even without ?download=1.
    const countsAsDownload = wantsDownload || !inlineOk;
    let consumedDownload = false;
    if (countsAsDownload) {
      consumedDownload = await consumeShareDownload(share.id, share.maxDownloads !== null, db);
      if (!consumedDownload) {
        return c.json(
          { success: false, error: { code: 'GONE', message: 'Download limit reached for this share link' } },
          410,
        );
      }
    } else {
      scheduleBackground(touchShareAccess(share.id, db));
    }

    const rangeHeader = c.req.header('range');
    let result;
    try {
      const adapter = await createProviderAdapter(account);
      result = await adapter.download(file.providerFileId, rangeHeader, c.req.raw.signal);
    } catch (err) {
      if (consumedDownload) {
        await refundShareDownload(share.id, db);
      }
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
            message: err instanceof Error ? err.message : 'Failed to fetch shared file',
          },
        },
        status,
      );
    }

    return buildFileStreamResponse(file, result, {
      wantsDownload,
      cacheControl: share.allowDownload ? undefined : 'no-store',
    });
  });

  app.get(
    '/api/public/shares/:token/download-zip',
    rateLimit({ bucket: 'share-zip', maxRequests: 20, windowSeconds: 300 }),
    async (c) => {
      const token = c.req.param('token');
      const requestedFolderId = c.req.query('folderId');
      if (requestedFolderId && !isValidUuid(requestedFolderId)) {
        return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folderId' } }, 400);
      }

      const db = getDb();
      const share = await findActiveShareByRawToken(token, db);
      if (!share) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Share link is invalid, expired, or revoked' } },
          404,
        );
      }

      if (share.mode === 'upload') {
        return c.json(
          { success: false, error: { code: 'FORBIDDEN', message: 'Upload drop-zone links cannot be used to download files' } },
          403,
        );
      }

      if (
        share.passwordHash &&
        !(await verifyShareUnlockCookie(
          getCookie(c, `akd_share_${share.id}`),
          share.id,
          share.passwordHash,
        ))
      ) {
        return c.json(
          { success: false, error: { code: 'LOCKED', message: 'Password required to access this share' } },
          403,
        );
      }

      if (!share.allowDownload) {
        return c.json(
          { success: false, error: { code: 'FORBIDDEN', message: 'Downloads are disabled for this share' } },
          403,
        );
      }

      if (!share.folderId) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'ZIP download is only available for folder shares' } },
          400,
        );
      }

      const targetFolderId = requestedFolderId || share.folderId;
      if (targetFolderId !== share.folderId) {
        const isInside = await isFolderDescendantOf(targetFolderId, share.folderId, db);
        if (!isInside) {
          return c.json({ success: false, error: { code: 'FORBIDDEN', message: 'Folder is outside this share' } }, 403);
        }
      }

      const [targetFolder] = await db
        .select({ id: folders.id, userId: folders.userId, name: folders.name })
        .from(folders)
        .where(
          and(
            eq(folders.id, targetFolderId),
            eq(folders.userId, share.ownerId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);

      if (!targetFolder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Shared folder is no longer available' } },
          404,
        );
      }

      const plan = await collectFolderZipPlan(targetFolder, db);
      if ('error' in plan) {
        return c.json(
          { success: false, error: { code: plan.error.code, message: plan.error.message } },
          plan.error.status,
        );
      }

      const consumed = await consumeShareDownload(share.id, share.maxDownloads !== null, db);
      if (!consumed) {
        return c.json(
          { success: false, error: { code: 'GONE', message: 'Download limit reached for this share link' } },
          410,
        );
      }

      let firstEntryOpened = false;
      let refunded = false;
      const entries = plan.items.map((item, idx) => ({
        path: item.entryPath,
        modifiedAt: item.file.updatedAt,
        openStream: async () => {
          try {
            const adapter = await createProviderAdapter(item.account);
            const result = await adapter.download(item.file.providerFileId, undefined, c.req.raw.signal);
            if (idx === 0) firstEntryOpened = true;
            return result.stream;
          } catch (err) {
            if (!firstEntryOpened && !refunded) {
              refunded = true;
              await refundShareDownload(share.id, db).catch(() => undefined);
            }
            throw err;
          }
        },
      }));

      return new Response(createZipStoreStream(entries), {
        status: 200,
        headers: buildZipResponseHeaders(targetFolder.name),
      });
    },
  );

  app.post(
    '/api/public/requests/:token/init',
    rateLimit({ bucket: 'request-init', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
      const token = c.req.param('token');
      const schema = z.object({
        fileName: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().max(255).default('application/octet-stream'),
        sizeBytes: z.number().int().min(0),
        excludeAccountIds: z.array(z.string().uuid()).max(20).optional(),
        idempotencyKey: z.string().trim().min(1).max(128).optional(),
      });

      const parsed = schema.safeParse(await parseJsonBody(c));
      if (!parsed.success) {
        return c.json(
          {
            success: false,
            error: { code: 'INVALID_FILE', message: parsed.error.issues[0]?.message || 'Invalid upload metadata' },
          },
          400,
        );
      }

      const db = getDb();
      const share = await findActiveShareByRawToken(token, db);
      if (!share) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Upload request link is invalid, expired, or revoked' } },
          404,
        );
      }

      if (share.mode !== 'upload' || !share.folderId) {
        return c.json(
          { success: false, error: { code: 'FORBIDDEN', message: 'This share link does not accept uploads' } },
          403,
        );
      }

      if (
        share.passwordHash &&
        !(await verifyShareUnlockCookie(
          getCookie(c, `akd_share_${share.id}`),
          share.id,
          share.passwordHash,
        ))
      ) {
        return c.json(
          { success: false, error: { code: 'LOCKED', message: 'Password required to upload to this request link' } },
          403,
        );
      }

      const [rootFolder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, share.folderId),
            eq(folders.userId, share.ownerId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);

      if (!rootFolder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Upload folder is no longer available' } },
          404,
        );
      }

      if (share.maxFileSizeBytes !== null && parsed.data.sizeBytes > share.maxFileSizeBytes) {
        return c.json(
          {
            success: false,
            error: {
              code: 'FILE_TOO_LARGE',
              message: 'File exceeds the maximum allowed size for this upload request',
            },
          },
          413,
        );
      }

      const scopedIdempotencyKey = parsed.data.idempotencyKey
        ? `req:${share.id}:${parsed.data.idempotencyKey}`
        : null;

      if (scopedIdempotencyKey) {
        const [existingUpload] = await db
          .select({
            id: uploads.id,
            folderId: uploads.folderId,
            storageAccountId: uploads.storageAccountId,
            status: uploads.status,
            fileName: uploads.fileName,
            expectedSizeBytes: uploads.expectedSizeBytes,
            expiresAt: uploads.expiresAt,
          })
          .from(uploads)
          .where(
            and(
              eq(uploads.userId, share.ownerId),
              eq(uploads.idempotencyKey, scopedIdempotencyKey),
            ),
          )
          .limit(1);

        if (
          existingUpload &&
          existingUpload.folderId === share.folderId &&
          existingUpload.status !== 'failed' &&
          existingUpload.status !== 'cancelled' &&
          (!existingUpload.expiresAt || existingUpload.expiresAt > new Date())
        ) {
          if (
            (existingUpload.fileName !== undefined &&
              existingUpload.fileName !== parsed.data.fileName) ||
            (existingUpload.expectedSizeBytes !== undefined &&
              existingUpload.expectedSizeBytes !== parsed.data.sizeBytes)
          ) {
            return c.json(
              {
                success: false,
                error: {
                  code: 'IDEMPOTENCY_CONFLICT',
                  message: 'Idempotency key was already used for a different file upload',
                },
              },
              409,
            );
          }
          return c.json(
            {
              success: true,
              data: {
                uploadId: existingUpload.id,
                status: existingUpload.status,
              },
            },
            200,
          );
        }
      }

      const [owner] = await db
        .select({
          id: users.id,
          routingPolicy: users.routingPolicy,
          minFreeReserveBytes: users.minFreeReserveBytes,
        })
        .from(users)
        .where(eq(users.id, share.ownerId))
        .limit(1);

      if (!owner) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Upload request owner not found' } },
          404,
        );
      }

      const reserved = await reserveShareUploadBudget(share.id, parsed.data.sizeBytes, db);
      if (!reserved) {
        return c.json(
          {
            success: false,
            error: {
              code: 'REQUEST_BUDGET_EXCEEDED',
              message: 'This upload request has reached its total storage limit',
            },
          },
          409,
        );
      }

      try {
        const { upload, deduplicated } = await initiateUpload({
          userId: owner.id,
          folderId: share.folderId,
          fileName: parsed.data.fileName,
          mimeType: parsed.data.mimeType,
          expectedSizeBytes: parsed.data.sizeBytes,
          routingPolicy: owner.routingPolicy,
          minFreeReserveBytes: owner.minFreeReserveBytes,
          excludeAccountIds: parsed.data.excludeAccountIds,
          idempotencyKey: scopedIdempotencyKey,
        });

        if (deduplicated) {
          await refundShareUploadBudget(share.id, parsed.data.sizeBytes, db);
        }

        return c.json(
          {
            success: true,
            data: {
              uploadId: upload.id,
              status: upload.status,
            },
          },
          deduplicated ? 200 : 201,
        );
      } catch (err) {
        await refundShareUploadBudget(share.id, parsed.data.sizeBytes, db);
        if (err instanceof RoutingError) {
          return c.json(
            {
              success: false,
              error: {
                code: err.code,
                message: err.message,
                ...(err.details ? { details: err.details } : {}),
              },
            },
            err.code === 'INSUFFICIENT_STORAGE' ? 507 : 503,
          );
        }
        const code = (err as Error & { code?: string }).code || 'INVALID_FILE';
        return c.json(
          {
            success: false,
            error: { code, message: err instanceof Error ? err.message : 'Upload init failed' },
          },
          code === 'FILE_TOO_LARGE' ? 413 : 400,
        );
      }
    },
  );

  app.put(
    '/api/public/requests/:token/chunk/:uploadId',
    rateLimit({ bucket: 'request-chunk', maxRequests: 300, windowSeconds: 300 }),
    async (c) => {
    const token = c.req.param('token');
    const uploadId = c.req.param('uploadId');
    if (!isValidUuid(uploadId)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }

    const startRaw = c.req.header('x-chunk-start');
    const startByte = Number(startRaw);
    if (startRaw === undefined || !Number.isInteger(startByte) || startByte < 0) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'x-chunk-start header must be a non-negative integer' },
        },
        400,
      );
    }

    const finalHeader = String(c.req.header('x-chunk-final') ?? '').toLowerCase();
    const isFinal = finalHeader === '1' || finalHeader === 'true';
    const allowFailover = c.req.header('x-allow-failover') === '1';

    const db = getDb();
    const share = await findActiveShareByRawToken(token, db);
    if (!share) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Upload request link is invalid, expired, or revoked' } },
        404,
      );
    }

    if (share.mode !== 'upload' || !share.folderId) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'This share link does not accept uploads' } },
        403,
      );
    }

    if (
      share.passwordHash &&
      !(await verifyShareUnlockCookie(
        getCookie(c, `akd_share_${share.id}`),
        share.id,
        share.passwordHash,
      ))
    ) {
      return c.json(
        { success: false, error: { code: 'LOCKED', message: 'Password required to upload to this request link' } },
        403,
      );
    }

    const [rootFolder] = await db
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.id, share.folderId),
          eq(folders.userId, share.ownerId),
          isNull(folders.deletedAt),
        ),
      )
      .limit(1);

    if (!rootFolder) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Upload folder is no longer available' } },
        404,
      );
    }

    const [uploadRow] = await db
      .select({
        id: uploads.id,
        expectedSizeBytes: uploads.expectedSizeBytes,
        status: uploads.status,
      })
      .from(uploads)
      .where(
        and(
          eq(uploads.id, uploadId),
          eq(uploads.userId, share.ownerId),
          eq(uploads.folderId, share.folderId),
        ),
      )
      .limit(1);

    if (!uploadRow) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Upload session not found' } }, 404);
    }

    const contentLengthHeader = c.req.header('content-length');
    const declaredLen = contentLengthHeader !== undefined ? Number(contentLengthHeader) : Number.NaN;

    let chunk: Uint8Array | ReadableStream<Uint8Array>;
    let chunkLength: number;

    if (c.req.raw.body && Number.isInteger(declaredLen) && declaredLen > 0) {
      if (declaredLen > MAX_CHUNK_REQUEST_BYTES) {
        return c.json(
          { success: false, error: { code: 'CHUNK_TOO_LARGE', message: `Chunk exceeds ${MAX_CHUNK_REQUEST_BYTES} bytes` } },
          413,
        );
      }
      chunk = c.req.raw.body;
      chunkLength = declaredLen;
    } else if (declaredLen === 0) {
      chunk = new Uint8Array(0);
      chunkLength = 0;
    } else {
      const buf = await readBodyBounded(c.req.raw.body, MAX_CHUNK_REQUEST_BYTES);
      if (!buf) {
        return c.json(
          { success: false, error: { code: 'CHUNK_TOO_LARGE', message: `Chunk exceeds ${MAX_CHUNK_REQUEST_BYTES} bytes` } },
          413,
        );
      }
      chunk = buf;
      chunkLength = buf.byteLength;
    }

    if (startByte + chunkLength > uploadRow.expectedSizeBytes) {
      return c.json(
        { success: false, error: { code: 'FILE_TOO_LARGE', message: 'Uploaded data exceeds the declared file size' } },
        413,
      );
    }

    const wasActiveBeforeChunk = uploadRow.status === 'queued' || uploadRow.status === 'uploading';

    try {
      const result = await processUploadChunk({
        uploadId,
        userId: share.ownerId,
        startByte,
        chunk,
        chunkLength,
        isFinal,
        ip: getClientIp(c),
        allowFailover,
      });

      if (result.completed) {
        scheduleBackground(
          dispatchWebhookEvent(
            share.ownerId,
            'request.uploaded',
            {
              shareId: share.id,
              folderId: share.folderId,
              fileId: result.file.id,
              fileName: result.file.name,
              sizeBytes: result.file.sizeBytes,
            },
            db,
          ),
        );
        await recordActivity(
          {
            userId: share.ownerId,
            action: 'request.uploaded',
            resourceType: 'share',
            resourceId: share.id,
            status: 'success',
            ip: getClientIp(c),
            metadata: {
              folderId: share.folderId,
              fileId: result.file.id,
              fileName: result.file.name,
              sizeBytes: result.file.sizeBytes,
            },
          },
          db,
        );
      }

      return c.json({
        success: true,
        data: {
          uploadId: result.upload.id,
          uploadedBytes: result.completed ? result.file.sizeBytes : result.upload.uploadedBytes,
          completed: result.completed,
          file: result.completed
            ? {
                id: result.file.id,
                name: result.file.name,
                mimeType: result.file.mimeType,
                sizeBytes: result.file.sizeBytes,
              }
            : undefined,
        },
      });
    } catch (err) {
      const errorCode = err instanceof UploadChunkError ? err.code : '';
      if (
        wasActiveBeforeChunk &&
        !NON_REFUNDABLE_CHUNK_ERROR_CODES.has(errorCode) &&
        uploadRow.expectedSizeBytes > 0
      ) {
        const [markedRefunded] = await db
          .update(uploads)
          .set({
            errorCode: sql`COALESCE(${uploads.errorCode}, 'UPLOAD_FAILED') || '_REFUNDED'`,
          })
          .where(
            and(
              eq(uploads.id, uploadId),
              eq(uploads.userId, share.ownerId),
              eq(uploads.folderId, share.folderId),
              eq(uploads.status, 'failed'),
              or(
                isNull(uploads.errorCode),
                sql`${uploads.errorCode} NOT LIKE '%\\_REFUNDED' ESCAPE '\\'`,
              ),
            ),
          )
          .returning({ id: uploads.id });
        if (markedRefunded) {
          await refundShareUploadBudget(share.id, uploadRow.expectedSizeBytes, db);
        }
      }

      if (err instanceof UploadChunkError) {
        return c.json(
          {
            success: false,
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          err.statusCode as 400 | 404 | 409 | 413 | 502 | 503,
        );
      }
      return c.json(
        {
          success: false,
          error: {
            code: 'UPLOAD_FAILED',
            message: err instanceof Error ? err.message : 'Chunk upload failed',
          },
        },
        500,
      );
    }
    },
  );

  app.post(
    '/api/public/requests/:token/cancel/:uploadId',
    rateLimit({ bucket: 'request-cancel', maxRequests: 60, windowSeconds: 300 }),
    async (c) => {
    const token = c.req.param('token');
    const uploadId = c.req.param('uploadId');
    if (!isValidUuid(uploadId)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }

    const db = getDb();
    const share = await findActiveShareByRawToken(token, db);
    if (!share) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Upload request link is invalid, expired, or revoked' } },
        404,
      );
    }

    if (share.mode !== 'upload' || !share.folderId) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'This share link does not accept uploads' } },
        403,
      );
    }

    if (
      share.passwordHash &&
      !(await verifyShareUnlockCookie(
        getCookie(c, `akd_share_${share.id}`),
        share.id,
        share.passwordHash,
      ))
    ) {
      return c.json(
        { success: false, error: { code: 'LOCKED', message: 'Password required to manage this upload request' } },
        403,
      );
    }

    const [claimed] = await db
      .update(uploads)
      .set({ status: 'cancelled', reservedBytes: 0, updatedAt: new Date() })
      .where(
        and(
          eq(uploads.id, uploadId),
          eq(uploads.userId, share.ownerId),
          eq(uploads.folderId, share.folderId),
          notInArray(uploads.status, ['processing', 'completed', 'failed', 'cancelled']),
        ),
      )
      .returning({
        expectedSizeBytes: uploads.expectedSizeBytes,
        providerUploadId: uploads.providerUploadId,
        providerKey: uploads.providerKey,
        storageAccountId: uploads.storageAccountId,
      });

    if (!claimed) {
      const [existing] = await db
        .select({ id: uploads.id, status: uploads.status })
        .from(uploads)
        .where(
          and(
            eq(uploads.id, uploadId),
            eq(uploads.userId, share.ownerId),
            eq(uploads.folderId, share.folderId),
          ),
        )
        .limit(1);
      if (!existing) {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Upload session not found' } }, 404);
      }
      if (existing.status === 'processing') {
        return c.json(
          {
            success: false,
            error: {
              code: 'UPLOAD_CONFLICT',
              message: 'Cannot cancel upload while a chunk is actively processing',
            },
          },
          409,
        );
      }
      return c.json({ success: true, data: { cancelled: true } });
    }

    if (claimed.expectedSizeBytes > 0) {
      await refundShareUploadBudget(share.id, claimed.expectedSizeBytes, db);
    }

    if (claimed.providerUploadId) {
      scheduleBackground(
        (async () => {
          const [account] = await db
            .select()
            .from(storageAccounts)
            .where(eq(storageAccounts.id, claimed.storageAccountId))
            .limit(1);
          if (!account || account.status === 'disconnected') return;
          const adapter = await createProviderAdapter(account);
          await adapter.abortUpload(claimed.providerUploadId!, claimed.providerKey ?? undefined);
        })().catch(() => undefined),
      );
    }

    return c.json({ success: true, data: { cancelled: true } });
    },
  );

  app.get('/api/permissions', requireSession, async (c) => {
    const db = getDb();
    const userId = c.get('authUser')!.id;

    const [byMe, withMe] = await Promise.all([
      db
        .select({
          id: permissions.id,
          fileId: permissions.fileId,
          folderId: permissions.folderId,
          role: permissions.role,
          allowDownload: permissions.allowDownload,
          allowDelete: permissions.allowDelete,
          createdAt: permissions.createdAt,
          granteeName: users.name,
          granteeEmail: users.email,
          fileName: files.name,
          folderName: folders.name,
        })
        .from(permissions)
        .innerJoin(users, eq(permissions.granteeUserId, users.id))
        .leftJoin(files, eq(permissions.fileId, files.id))
        .leftJoin(folders, eq(permissions.folderId, folders.id))
        .where(eq(permissions.invitedById, userId))
        .orderBy(desc(permissions.createdAt)),
      db
        .select({
          id: permissions.id,
          fileId: permissions.fileId,
          folderId: permissions.folderId,
          role: permissions.role,
          allowDownload: permissions.allowDownload,
          allowDelete: permissions.allowDelete,
          createdAt: permissions.createdAt,
          ownerName: users.name,
          ownerEmail: users.email,
          fileName: files.name,
          fileMimeType: files.mimeType,
          fileSizeBytes: files.sizeBytes,
          fileStatus: files.status,
          folderName: folders.name,
          folderDeletedAt: folders.deletedAt,
        })
        .from(permissions)
        .innerJoin(users, eq(permissions.invitedById, users.id))
        .leftJoin(files, eq(permissions.fileId, files.id))
        .leftJoin(folders, eq(permissions.folderId, folders.id))
        .where(eq(permissions.granteeUserId, userId))
        .orderBy(desc(permissions.createdAt)),
    ]);

    return c.json({
      success: true,
      data: {
        sharedByMe: byMe.map((r) => ({
          id: r.id,
          targetType: r.fileId ? 'file' : 'folder',
          fileId: r.fileId,
          folderId: r.folderId,
          targetName: r.fileName ?? r.folderName ?? 'Deleted item',
          granteeName: r.granteeName,
          granteeEmail: r.granteeEmail,
          role: r.role,
          allowDownload: r.allowDownload,
          allowDelete: r.allowDelete,
          createdAt: r.createdAt,
        })),
        sharedWithMe: withMe
          .filter((r) => (r.fileId ? r.fileStatus === 'active' : !r.folderDeletedAt))
          .map((r) => ({
            id: r.id,
            targetType: r.fileId ? 'file' : 'folder',
            fileId: r.fileId,
            folderId: r.folderId,
            targetName: r.fileName ?? r.folderName ?? 'Item',
            fileMimeType: r.fileMimeType,
            fileSizeBytes: r.fileSizeBytes,
            ownerName: r.ownerName,
            ownerEmail: r.ownerEmail,
            role: r.role,
            allowDownload: r.role === 'editor' ? true : r.allowDownload,
            allowDelete: r.role === 'editor' ? r.allowDelete : false,
            createdAt: r.createdAt,
          })),
      },
    });
  });

  app.post('/api/permissions', requireSession, async (c) => {
    const schema = z
      .object({
        email: z.string().trim().email(),
        fileId: z.string().uuid().optional(),
        folderId: z.string().uuid().optional(),
        role: z.enum(['viewer', 'editor']).default('viewer'),
        allowDownload: z.boolean().default(true),
        allowDelete: z.boolean().default(false),
      })
      .refine((v) => Boolean(v.fileId) !== Boolean(v.folderId), {
        message: 'Provide either fileId or folderId',
      });

    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid invitation' },
        },
        400,
      );
    }

    const db = getDb();
    const authUser = c.get('authUser')!;
    const userId = authUser.id;
    const email = parsed.data.email.toLowerCase();

    if (email === authUser.email.toLowerCase()) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'You already own this item' } }, 400);
    }

    const [grantee] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!grantee) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'No AkaiDrive user registered with that email' } },
        404,
      );
    }

    if (parsed.data.fileId) {
      const [file] = await db
        .select({ id: files.id, status: files.status })
        .from(files)
        .where(and(eq(files.id, parsed.data.fileId), eq(files.userId, userId)))
        .limit(1);
      if (!file || file.status !== 'active') {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Active file not found' } }, 404);
      }
    } else if (parsed.data.folderId) {
      const [folder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, parsed.data.folderId),
            eq(folders.userId, userId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!folder) {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Folder not found' } }, 404);
      }
    }

    const [existingPerm] = await db
      .select()
      .from(permissions)
      .where(
        and(
          eq(permissions.granteeUserId, grantee.id),
          parsed.data.fileId
            ? eq(permissions.fileId, parsed.data.fileId)
            : eq(permissions.folderId, parsed.data.folderId!),
        ),
      )
      .limit(1);

    let saved;
    if (existingPerm) {
      [saved] = await db
        .update(permissions)
        .set({
          role: parsed.data.role,
          allowDownload: parsed.data.role === 'editor' ? true : parsed.data.allowDownload,
          allowDelete: parsed.data.role === 'editor' ? parsed.data.allowDelete : false,
        })
        .where(eq(permissions.id, existingPerm.id))
        .returning();
    } else {
      [saved] = await db
        .insert(permissions)
        .values({
          fileId: parsed.data.fileId ?? null,
          folderId: parsed.data.folderId ?? null,
          granteeUserId: grantee.id,
          invitedById: userId,
          role: parsed.data.role,
          allowDownload: parsed.data.role === 'editor' ? true : parsed.data.allowDownload,
          allowDelete: parsed.data.role === 'editor' ? parsed.data.allowDelete : false,
        })
        .returning();
    }

    await recordActivity({
      userId,
      action: 'share.invited',
      resourceType: 'permission',
      resourceId: saved.id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { granteeEmail: email, role: saved.role },
    });

    return c.json({ success: true, data: saved }, 201);
  });

  app.patch('/api/permissions/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid permission ID' } }, 400);
    }

    const schema = z.object({
      role: z.enum(['viewer', 'editor']).optional(),
      allowDownload: z.boolean().optional(),
      allowDelete: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid permission update' } }, 400);
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(permissions)
      .where(and(eq(permissions.id, id), eq(permissions.invitedById, c.get('authUser')!.id)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Permission not found' } }, 404);
    }

    const nextRole = parsed.data.role ?? existing.role;
    const [updated] = await db
      .update(permissions)
      .set({
        role: nextRole,
        allowDownload:
          nextRole === 'editor' ? true : (parsed.data.allowDownload ?? existing.allowDownload),
        allowDelete:
          nextRole === 'editor' ? (parsed.data.allowDelete ?? existing.allowDelete) : false,
      })
      .where(eq(permissions.id, id))
      .returning();

    return c.json({ success: true, data: updated });
  });

  app.delete('/api/permissions/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid permission ID' } }, 400);
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [existing] = await db.select().from(permissions).where(eq(permissions.id, id)).limit(1);
    if (!existing || (existing.invitedById !== userId && existing.granteeUserId !== userId)) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Permission not found' } }, 404);
    }

    await db.delete(permissions).where(eq(permissions.id, id));
    return c.json({ success: true, data: { revoked: true } });
  });

  app.get('/api/shared/browse', requireSession, async (c) => {
    const folderId = c.req.query('folderId');
    if (!isValidUuid(folderId)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid folderId is required' } }, 400);
    }

    const db = getDb();
    const resolved = await getUserAccessForFolder(c.get('authUser')!.id, folderId, db);
    if (!resolved) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this folder' } },
        403,
      );
    }

    const [childFolders, childFiles] = await Promise.all([
      db
        .select({ id: folders.id, name: folders.name, parentId: folders.parentId })
        .from(folders)
        .where(and(eq(folders.parentId, folderId), isNull(folders.deletedAt)))
        .orderBy(asc(folders.name)),
      db
        .select({
          id: files.id,
          name: files.name,
          mimeType: files.mimeType,
          extension: files.extension,
          sizeBytes: files.sizeBytes,
          createdAt: files.createdAt,
          updatedAt: files.updatedAt,
        })
        .from(files)
        .where(and(eq(files.folderId, folderId), eq(files.status, 'active')))
        .orderBy(asc(files.name)),
    ]);

    return c.json({
      success: true,
      data: {
        folder: { id: resolved.folder.id, name: resolved.folder.name, parentId: resolved.folder.parentId },
        access: resolved.access,
        folders: childFolders,
        files: childFiles,
      },
    });
  });
}
