import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { isInlinePreviewable, resolvePreviewMime } from '@akaidrive/shared';
import { getEnv, scheduleBackground } from '../config/env.js';
import { getDb } from '../db/index.js';
import { files, folders, permissions, shares, storageAccounts, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import {
  generateSecureToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../lib/crypto.js';
import { isValidUuid } from '../lib/validation.js';
import { rateLimit } from '../lib/rate-limit.js';
import { requireSession } from '../middleware/auth.js';
import { createProviderAdapter } from '../providers/factory.js';
import {
  findActiveShareByRawToken,
  getUserAccessForFolder,
  isFolderDescendantOf,
  signShareUnlockCookie,
  verifyShareUnlockCookie,
} from '../services/sharing.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

function sanitizeDispositionName(name: string): string {
  return name.replace(/["\\\r\n]/g, '_');
}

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
        password: z.string().min(4).max(128).nullable().optional(),
        allowDownload: z.boolean().default(true),
        expiresAt: z.string().datetime().nullable().optional(),
      })
      .refine((v) => Boolean(v.fileId) !== Boolean(v.folderId), {
        message: 'Provide either fileId or folderId',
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
        allowDownload: parsed.data.allowDownload,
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
      password: z.string().min(4).max(128).nullable().optional(),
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
        ...(parsed.data.allowDownload !== undefined ? { allowDownload: parsed.data.allowDownload } : {}),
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

  app.get('/api/public/shares/:token', async (c) => {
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
          allowDownload: share.allowDownload,
        },
      });
    }

    scheduleBackground(
      recordActivity({
        userId: share.ownerId,
        action: 'share.accessed',
        resourceType: 'share',
        resourceId: share.id,
        status: 'success',
        ip: getClientIp(c),
      }),
    );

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
          allowDownload: share.allowDownload,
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
        allowDownload: share.allowDownload,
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

  app.get('/api/public/shares/:token/content', async (c) => {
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
    if (!share.allowDownload && (wantsDownload || !isInlinePreviewable(file.mimeType, file.name))) {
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

    const rangeHeader = c.req.header('range');
    let result;
    try {
      const adapter = await createProviderAdapter(account);
      result = await adapter.download(file.providerFileId, rangeHeader, c.req.raw.signal);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 502;
      return c.json(
        {
          success: false,
          error: {
            code: status === 404 ? 'NOT_FOUND' : 'PROVIDER_UNAVAILABLE',
            message: err instanceof Error ? err.message : 'Failed to fetch shared file',
          },
        },
        status as 404 | 502,
      );
    }

    const inlineOk = isInlinePreviewable(file.mimeType, file.name);
    const forceDownload = wantsDownload || !inlineOk;
    const safeName = sanitizeDispositionName(file.name);
    const resolvedMime = resolvePreviewMime(file.mimeType, file.name);
    const contentType =
      !forceDownload && (resolvedMime === 'text/html' || resolvedMime === 'image/svg+xml')
        ? 'text/plain; charset=utf-8'
        : result.contentType && result.contentType !== 'application/octet-stream'
          ? result.contentType
          : resolvedMime;

    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Accept-Ranges', 'bytes');
    if (!share.allowDownload) {
      headers.set('Cache-Control', 'no-store');
    }
    if (result.contentLength !== undefined) {
      headers.set('Content-Length', String(result.contentLength));
    }
    if (result.contentRange) {
      headers.set('Content-Range', result.contentRange);
    }

    return new Response(result.stream, { status: result.status, headers });
  });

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
