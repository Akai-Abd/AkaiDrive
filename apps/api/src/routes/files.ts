import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from 'drizzle-orm';
import { z } from 'zod';
import { isInlinePreviewable } from '@akaidrive/shared';
import { getDb, type Database } from '../db/index.js';
import { apiKeys, files, folders, storageAccounts } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid, escapeIlike, getFileExtension } from '../lib/validation.js';
import {
  MAX_ZIP_FILES,
  buildZipResponseHeaders,
  createZipStoreStream,
  sanitizeZipPathSegment,
} from '../lib/zip-stream.js';
import { requireSession } from '../middleware/auth.js';
import { createProviderAdapter } from '../providers/factory.js';
import { checkPotentialDuplicates, findDuplicateGroups } from '../services/duplicates.js';
import { isAuthExpiredError } from '../services/google-oauth.js';
import { getRecycleRetentionDays } from '../services/settings.js';
import {
  buildFileStreamResponse,
  chunkIds,
  collectFolderZipPlan,
  getUserAccessForFile,
  getUserAccessForFolder,
  validateAndHydrateZipItems,
} from '../services/sharing.js';
import { resolveConflict } from '../services/sync.js';
import { refundAccountQuotas } from '../services/uploads.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

function likeLower(column: AnyColumn, pattern: string): SQL {
  return sql`lower(${column}) like ${pattern.toLowerCase()} escape '\\'`;
}

async function fetchAccountMap(accountIds: string[], db: Database) {
  const uniqueIds = Array.from(new Set(accountIds));
  const map = new Map<string, typeof storageAccounts.$inferSelect>();
  for (const idBatch of chunkIds(uniqueIds)) {
    const rows = await db.select().from(storageAccounts).where(inArray(storageAccounts.id, idBatch));
    for (const row of rows) {
      map.set(row.id, row);
    }
  }
  return map;
}

function serializeFileRow(row: typeof files.$inferSelect) {
  const { providerFileId: _providerFileId, providerEtag: _providerEtag, checksum: _checksum, ...safe } = row;
  return safe;
}

async function setFilesTrashedOnProvider(
  fileRows: Array<Pick<typeof files.$inferSelect, 'id' | 'storageAccountId' | 'providerFileId'>>,
  trashed: boolean,
  db: Database,
): Promise<{ succeededIds: Set<string>; failedIds: Set<string> }> {
  const succeededIds = new Set<string>();
  const failedIds = new Set<string>();
  if (fileRows.length === 0) return { succeededIds, failedIds };
  const accountMap = await fetchAccountMap(
    fileRows.map((f) => f.storageAccountId),
    db,
  );
  for (let i = 0; i < fileRows.length; i += 5) {
    const batch = fileRows.slice(i, i + 5);
    await Promise.all(
      batch.map(async (f) => {
        const account = accountMap.get(f.storageAccountId);
        if (!account || account.status === 'disconnected') {
          succeededIds.add(f.id);
          return;
        }
        try {
          const adapter = await createProviderAdapter(account);
          await adapter.setTrashed?.(f.providerFileId, trashed);
          succeededIds.add(f.id);
        } catch (err) {
          failedIds.add(f.id);
          console.error(
            `Failed to set trashed=${trashed} on provider for file ${f.id}:`,
            err instanceof Error ? err.message : String(err),
          );
        }
      }),
    );
  }
  return { succeededIds, failedIds };
}

async function restoreSingleFile(
  existing: typeof files.$inferSelect,
  db: Database,
): Promise<{ restored?: typeof files.$inferSelect; error?: { status: number; code: string; message: string } }> {
  const [account] = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.id, existing.storageAccountId))
    .limit(1);

  if (!account || account.status === 'disconnected') {
    return {
      error: {
        status: 409,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Underlying storage account is disconnected',
      },
    };
  }

  const adapter = await createProviderAdapter(account);
  const remoteMeta = await adapter.getMetadata(existing.providerFileId);
  if (!remoteMeta) {
    await db
      .update(files)
      .set({ status: 'missing', updatedAt: new Date() })
      .where(eq(files.id, existing.id));
    return {
      error: {
        status: 409,
        code: 'PROVIDER_OBJECT_MISSING',
        message: 'Underlying provider file no longer exists',
      },
    };
  }
  if (remoteMeta.trashed && adapter.setTrashed) {
    await adapter.setTrashed(existing.providerFileId, false);
  }

  let targetFolderId = existing.originalFolderId ?? existing.folderId;
  if (targetFolderId) {
    const [folder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, targetFolderId), isNull(folders.deletedAt)))
      .limit(1);
    if (!folder) targetFolderId = null;
  }

  const [restored] = await db
    .update(files)
    .set({
      status: 'active',
      folderId: targetFolderId,
      deletedAt: null,
      purgeAfterAt: null,
      updatedAt: new Date(),
    })
    .where(eq(files.id, existing.id))
    .returning();

  return { restored };
}

async function getDescendantFolderIds(userId: string, rootFolderId: string): Promise<string[]> {
  const db = getDb();
  const allFolders = await db
    .select({ id: folders.id, parentId: folders.parentId })
    .from(folders)
    .where(eq(folders.userId, userId));

  const byParent = new Map<string, string[]>();
  for (const f of allFolders) {
    if (!f.parentId) continue;
    const list = byParent.get(f.parentId) || [];
    list.push(f.id);
    byParent.set(f.parentId, list);
  }

  const collected: string[] = [rootFolderId];
  const queue = [rootFolderId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = byParent.get(current) || [];
    for (const child of children) {
      collected.push(child);
      queue.push(child);
    }
  }
  return collected;
}

export function registerFileRoutes(app: AppHono): void {
  app.use('/api/folders/*', requireSession);
  app.use('/api/files/*', requireSession);

  app.get('/api/folders/tree', async (c) => {
    const db = getDb();
    const rows = await db
      .select()
      .from(folders)
      .where(and(eq(folders.userId, c.get('authUser')!.id), isNull(folders.deletedAt)))
      .orderBy(asc(folders.name));
    return c.json({ success: true, data: rows });
  });

  app.post('/api/folders/ensure-path', async (c) => {
    const MAX_ENSURE_PATHS = 200;
    const MAX_ENSURE_DEPTH = 20;
    const MAX_ENSURE_UNIQUE_FOLDERS = 500;
    const controlCharRe = /[\x00-\x1f\x7f]/;
    const windowsDriveRe = /^[a-zA-Z]:/;

    const schema = z.object({
      baseFolderId: z.string().uuid().nullable().optional(),
      paths: z.array(z.string().max(1024)).min(1).max(MAX_ENSURE_PATHS),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid paths payload' },
        },
        400,
      );
    }

    const parsedPaths: Array<{ normalized: string; segments: string[] }> = [];
    const uniquePrefixes = new Set<string>();
    for (const rawPath of parsed.data.paths) {
      if (controlCharRe.test(rawPath)) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'Path contains invalid control characters' } },
          400,
        );
      }
      const normalized = rawPath.replace(/\\/g, '/');
      if (normalized.length === 0 || normalized.startsWith('/') || normalized.endsWith('/')) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'Relative folder paths cannot be empty or absolute' } },
          400,
        );
      }
      if (windowsDriveRe.test(normalized)) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'Folder paths cannot contain drive prefixes' } },
          400,
        );
      }
      const rawSegments = normalized.split('/');
      if (rawSegments.length > MAX_ENSURE_DEPTH) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: `Folder depth exceeds maximum of ${MAX_ENSURE_DEPTH}` } },
          400,
        );
      }
      const segments: string[] = [];
      for (const seg of rawSegments) {
        const trimmed = seg.trim();
        if (
          !trimmed ||
          trimmed === '.' ||
          trimmed === '..' ||
          trimmed.length > 120 ||
          windowsDriveRe.test(trimmed)
        ) {
          return c.json(
            { success: false, error: { code: 'VALIDATION_ERROR', message: `Invalid folder segment: "${seg}"` } },
            400,
          );
        }
        segments.push(trimmed);
      }
      const canonical = segments.join('/');
      parsedPaths.push({ normalized: canonical, segments });
      for (let i = 1; i <= segments.length; i += 1) {
        uniquePrefixes.add(segments.slice(0, i).join('/'));
      }
    }

    if (uniquePrefixes.size > MAX_ENSURE_UNIQUE_FOLDERS) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Too many unique folders in request (max ${MAX_ENSURE_UNIQUE_FOLDERS})`,
          },
        },
        400,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const baseFolderId = parsed.data.baseFolderId ?? null;
    if (baseFolderId) {
      const [baseFolder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.id, baseFolderId), eq(folders.userId, userId), isNull(folders.deletedAt)))
        .limit(1);
      if (!baseFolder) {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Base folder not found' } }, 404);
      }
    }

    const existingFolders = await db
      .select({ id: folders.id, parentId: folders.parentId, name: folders.name })
      .from(folders)
      .where(and(eq(folders.userId, userId), isNull(folders.deletedAt)));

    const childMap = new Map<string, string>();
    for (const row of existingFolders) {
      const key = `${row.parentId ?? '__root__'}\0${row.name}`;
      if (!childMap.has(key)) {
        childMap.set(key, row.id);
      }
    }

    const resolvedPrefixes = new Map<string, string>();
    const pathToFolderId: Record<string, string> = {};

    for (const item of parsedPaths) {
      let parentId: string | null = baseFolderId;
      for (let i = 0; i < item.segments.length; i += 1) {
        const segment = item.segments[i];
        const prefixKey = item.segments.slice(0, i + 1).join('/');
        const cachedId = resolvedPrefixes.get(prefixKey);
        if (cachedId) {
          parentId = cachedId;
          continue;
        }

        const lookupKey = `${parentId ?? '__root__'}\0${segment}`;
        let folderId = childMap.get(lookupKey);
        if (!folderId) {
          const [created] = await db
            .insert(folders)
            .values({
              userId,
              parentId,
              name: segment,
            })
            .returning({ id: folders.id });
          folderId = created.id;
          childMap.set(lookupKey, folderId);
        }
        resolvedPrefixes.set(prefixKey, folderId);
        parentId = folderId;
      }
      if (parentId) {
        pathToFolderId[item.normalized] = parentId;
      }
    }

    return c.json({ success: true, data: { pathToFolderId } });
  });

  app.get(
    '/api/folders/:id/download',
    rateLimit({ bucket: 'zip-download', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folder ID' } }, 400);
    }

    const db = getDb();
    const resolved = await getUserAccessForFolder(c.get('authUser')!.id, id, db);
    if (!resolved) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Folder not found' } }, 404);
    }
    if (!resolved.access.allowDownload) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Download permission disabled for this folder' } },
        403,
      );
    }

    const plan = await collectFolderZipPlan(resolved.folder, db);
    if ('error' in plan) {
      return c.json(
        { success: false, error: { code: plan.error.code, message: plan.error.message } },
        plan.error.status,
      );
    }

    const entries = plan.items.map((item) => ({
      path: item.entryPath,
      modifiedAt: item.file.updatedAt,
      openStream: async () => {
        const adapter = await createProviderAdapter(item.account);
        const result = await adapter.download(item.file.providerFileId, undefined, c.req.raw.signal);
        return result.stream;
      },
    }));

    return new Response(createZipStoreStream(entries), {
      status: 200,
      headers: buildZipResponseHeaders(resolved.folder.name),
    });
  });

  app.post('/api/folders', async (c) => {
    const schema = z.object({
      name: z.string().trim().min(1).max(120),
      parentId: z.string().uuid().nullable().optional(),
      color: z.string().trim().max(32).nullable().optional(),
      icon: z.string().trim().max(32).nullable().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid folder' },
        },
        400,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    let folderOwnerId = userId;
    if (parsed.data.parentId) {
      const parentAccess = await getUserAccessForFolder(userId, parsed.data.parentId, db);
      if (!parentAccess || parentAccess.access.role === 'viewer') {
        return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Parent folder not found' } }, 404);
      }
      folderOwnerId = parentAccess.folder.userId;
    }

    const [created] = await db
      .insert(folders)
      .values({
        userId: folderOwnerId,
        parentId: parsed.data.parentId ?? null,
        name: parsed.data.name,
        color: parsed.data.color ?? null,
        icon: parsed.data.icon ?? null,
      })
      .returning();

    return c.json({ success: true, data: created }, 201);
  });

  app.patch('/api/folders/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folder ID' } }, 400);
    }
    const schema = z.object({
      name: z.string().trim().min(1).max(120).optional(),
      parentId: z.string().uuid().nullable().optional(),
      color: z.string().trim().max(32).nullable().optional(),
      icon: z.string().trim().max(32).nullable().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid folder' },
        },
        400,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [existing] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, id), eq(folders.userId, userId)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Folder not found' } }, 404);
    }

    if (parsed.data.parentId !== undefined && parsed.data.parentId !== null) {
      const [parentFolder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, parsed.data.parentId),
            eq(folders.userId, userId),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!parentFolder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Destination folder not found' } },
          404,
        );
      }
      const descendants = await getDescendantFolderIds(userId, id);
      if (descendants.includes(parsed.data.parentId)) {
        return c.json(
          { success: false, error: { code: 'INVALID_MOVE', message: 'Cannot move a folder into itself or a descendant' } },
          400,
        );
      }
    }

    const [updated] = await db
      .update(folders)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.parentId !== undefined ? { parentId: parsed.data.parentId } : {}),
        ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
        ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
        updatedAt: new Date(),
      })
      .where(eq(folders.id, id))
      .returning();

    return c.json({ success: true, data: updated });
  });

  app.delete('/api/folders/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folder ID' } }, 400);
    }
    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [folder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, id), eq(folders.userId, userId)))
      .limit(1);

    if (!folder) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Folder not found' } }, 404);
    }

    const folderIds = await getDescendantFolderIds(userId, id);
    const activeInFolders: Array<typeof files.$inferSelect> = [];
    for (const folderBatch of chunkIds(folderIds)) {
      const batchRows = await db
        .select()
        .from(files)
        .where(and(inArray(files.folderId, folderBatch), eq(files.userId, userId), eq(files.status, 'active')));
      activeInFolders.push(...batchRows);
    }
    const { succeededIds: trashedIds } = await setFilesTrashedOnProvider(activeInFolders, true, db);

    const retentionDays = await getRecycleRetentionDays(db);
    const now = new Date();
    const purgeAfterAt = new Date(now.getTime() + retentionDays * 86_400_000);

    const batchUpdates: Array<Parameters<typeof db.batch>[0][number]> = [];
    for (const folderBatch of chunkIds(folderIds)) {
      batchUpdates.push(
        // Clear scoped_folder_id (0002 omitted ON DELETE SET NULL) and revoke pinned keys so deletion never escalates scope.
        db
          .update(apiKeys)
          .set({
            scopedFolderId: null,
            revokedAt: sql`coalesce(${apiKeys.revokedAt}, ${now.getTime()})`,
          })
          .where(inArray(apiKeys.scopedFolderId, folderBatch)),
        db
          .update(folders)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(folders.userId, userId), inArray(folders.id, folderBatch))),
        // Detach collaborators' files to their root so deleting the folder never trashes or hides another user's Drive file.
        db
          .update(files)
          .set({ folderId: null, updatedAt: now })
          .where(and(inArray(files.folderId, folderBatch), ne(files.userId, userId))),
      );
    }
    const filesToTrashInDb = activeInFolders.filter((f) => trashedIds.has(f.id)).map((f) => f.id);
    for (const fileBatch of chunkIds(filesToTrashInDb)) {
      batchUpdates.push(
        db
          .update(files)
          .set({
            status: 'trashed',
            deletedAt: now,
            purgeAfterAt,
            originalFolderId: sql`coalesce(${files.originalFolderId}, ${files.folderId})`,
            updatedAt: now,
          })
          .where(inArray(files.id, fileBatch)),
      );
    }
    for (let i = 0; i < batchUpdates.length; i += 40) {
      const slice = batchUpdates.slice(i, i + 40);
      await db.batch(slice as [typeof slice[0], ...typeof slice]);
    }

    return c.json({ success: true, data: { deletedFolderIds: folderIds } });
  });

  app.get('/api/files', async (c) => {
    const q = c.req.query();
    const userId = c.get('authUser')!.id;
    const db = getDb();

    const validStatuses = new Set(['active', 'trashed', 'missing', 'conflict']);
    const status = (q.status || 'active') as 'active' | 'trashed' | 'missing' | 'conflict';
    if (!validStatuses.has(status)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file status filter' } }, 400);
    }
    if (q.folderId && !isValidUuid(q.folderId)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid folderId' } }, 400);
    }
    if (q.storageAccountId && !isValidUuid(q.storageAccountId)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid storageAccountId' } }, 400);
    }

    const page = Math.max(1, Number.parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(q.pageSize || '50', 10) || 50));

    const conditions: SQL[] = [eq(files.status, status)];

    const isSearchActive = Boolean(
      q.q || q.extension || q.type || q.storageAccountId || q.minSize || q.maxSize || q.dateFrom || q.dateTo,
    );

    let sharedFolderOwnerId: string | null = null;
    if (q.folderId && status === 'active' && !isSearchActive) {
      const folderAccess = await getUserAccessForFolder(userId, q.folderId, db);
      if (folderAccess) {
        sharedFolderOwnerId = folderAccess.folder.userId;
        conditions.push(eq(files.folderId, q.folderId));
      } else {
        conditions.push(eq(files.userId, userId), eq(files.folderId, q.folderId));
      }
    } else {
      conditions.push(eq(files.userId, userId));
      if (!isSearchActive && status === 'active') {
        conditions.push(isNull(files.folderId));
      } else if (q.folderId) {
        conditions.push(eq(files.folderId, q.folderId));
      }
    }

    if (q.q) {
      conditions.push(likeLower(files.name, `%${escapeIlike(q.q.trim())}%`));
    }
    if (q.extension) {
      conditions.push(eq(files.extension, q.extension.trim().replace(/^\./, '').toLowerCase()));
    }
    if (q.storageAccountId) {
      conditions.push(eq(files.storageAccountId, q.storageAccountId));
    }
    if (q.type === 'image') {
      conditions.push(likeLower(files.mimeType, 'image/%'));
    } else if (q.type === 'video') {
      conditions.push(likeLower(files.mimeType, 'video/%'));
    } else if (q.type === 'pdf') {
      conditions.push(eq(files.mimeType, 'application/pdf'));
    } else if (q.type === 'text') {
      conditions.push(or(likeLower(files.mimeType, 'text/%'), eq(files.extension, 'csv'))!);
    }
    if (q.minSize) {
      const min = Number.parseInt(q.minSize, 10);
      if (Number.isFinite(min)) conditions.push(gte(files.sizeBytes, min));
    }
    if (q.maxSize) {
      const max = Number.parseInt(q.maxSize, 10);
      if (Number.isFinite(max)) conditions.push(lte(files.sizeBytes, max));
    }
    if (q.dateFrom) {
      const d = new Date(q.dateFrom);
      if (!Number.isNaN(d.getTime())) conditions.push(gte(files.createdAt, d));
    }
    if (q.dateTo) {
      const d = new Date(q.dateTo);
      if (!Number.isNaN(d.getTime())) conditions.push(lte(files.createdAt, d));
    }

    const sortDir = q.order === 'asc' ? asc : desc;
    const sortCol =
      q.sort === 'name'
        ? files.name
        : q.sort === 'size'
          ? files.sizeBytes
          : q.sort === 'updatedAt'
            ? files.updatedAt
            : q.sort === 'mimeType'
              ? files.mimeType
              : files.createdAt;

    const whereExpr = and(...conditions);

    const [items, countRow, childFolders] = await Promise.all([
      db
        .select({
          id: files.id,
          folderId: files.folderId,
          storageAccountId: files.storageAccountId,
          storageAccountName: storageAccounts.displayName,
          provider: storageAccounts.provider,
          name: files.name,
          mimeType: files.mimeType,
          extension: files.extension,
          sizeBytes: files.sizeBytes,
          status: files.status,
          conflictDataJson: files.conflictDataJson,
          deletedAt: files.deletedAt,
          purgeAfterAt: files.purgeAfterAt,
          createdAt: files.createdAt,
          updatedAt: files.updatedAt,
        })
        .from(files)
        .innerJoin(storageAccounts, eq(files.storageAccountId, storageAccounts.id))
        .where(whereExpr)
        .orderBy(sortDir(sortCol))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db
        .select({ count: sql<number>`count(*)` })
        .from(files)
        .where(whereExpr),
      status === 'active' && !isSearchActive
        ? db
            .select()
            .from(folders)
            .where(
              and(
                eq(folders.userId, sharedFolderOwnerId ?? userId),
                isNull(folders.deletedAt),
                q.folderId ? eq(folders.parentId, q.folderId) : isNull(folders.parentId),
              ),
            )
            .orderBy(asc(folders.name))
        : Promise.resolve([]),
    ]);

    return c.json({
      success: true,
      data: {
        folders: childFolders,
        files: items,
        pagination: {
          page,
          pageSize,
          total: Number(countRow[0]?.count ?? 0),
        },
      },
    });
  });

  app.get(
    '/api/files/duplicates',
    rateLimit({ bucket: 'duplicates-scan', maxRequests: 30, windowSeconds: 60 }),
    async (c) => {
      const result = await findDuplicateGroups(c.get('authUser')!.id, getDb());
      return c.json({ success: true, data: result });
    },
  );

  app.post(
    '/api/files/check-duplicate',
    rateLimit({ bucket: 'duplicates-check', maxRequests: 60, windowSeconds: 60 }),
    async (c) => {
    const schema = z.object({
      checksum: z.string().trim().max(128).nullable().optional(),
      name: z.string().trim().max(255).nullable().optional(),
      sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid duplicate check input',
          },
        },
        400,
      );
    }

    const matches = await checkPotentialDuplicates(c.get('authUser')!.id, parsed.data, getDb());
    return c.json({ success: true, data: { matches } });
  });

  app.post(
    '/api/files/download-zip',
    rateLimit({ bucket: 'zip-download', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
    const schema = z.object({
      fileIds: z.array(z.string().uuid()).min(1).max(1000),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid fileIds list' },
        },
        400,
      );
    }

    const uniqueIds = Array.from(new Set(parsed.data.fileIds));
    if (uniqueIds.length > MAX_ZIP_FILES) {
      return c.json(
        {
          success: false,
          error: {
            code: 'ZIP_LIMIT_EXCEEDED',
            message: `Archive exceeds maximum of ${MAX_ZIP_FILES} files`,
          },
        },
        413,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const fileRows: Array<typeof files.$inferSelect> = [];
    for (const idBatch of chunkIds(uniqueIds)) {
      const batchRows = await db.select().from(files).where(inArray(files.id, idBatch));
      fileRows.push(...batchRows);
    }

    const accessibleEntries: Array<{ entryPath: string; file: typeof files.$inferSelect }> = [];
    let deniedDownloadCount = 0;
    for (const file of fileRows) {
      if (file.status !== 'active') continue;
      if (file.userId === userId) {
        accessibleEntries.push({ entryPath: sanitizeZipPathSegment(file.name, 'file'), file });
        continue;
      }
      const resolved = await getUserAccessForFile(userId, file.id, db);
      if (!resolved) continue;
      if (!resolved.access.allowDownload) {
        deniedDownloadCount += 1;
        continue;
      }
      accessibleEntries.push({ entryPath: sanitizeZipPathSegment(file.name, 'file'), file: resolved.file });
    }

    if (accessibleEntries.length === 0) {
      if (deniedDownloadCount > 0) {
        return c.json(
          { success: false, error: { code: 'FORBIDDEN', message: 'Download permission disabled for selected files' } },
          403,
        );
      }
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No downloadable files found' } }, 404);
    }

    const plan = await validateAndHydrateZipItems(accessibleEntries, db);
    if ('error' in plan) {
      return c.json(
        { success: false, error: { code: plan.error.code, message: plan.error.message } },
        plan.error.status,
      );
    }

    const entries = plan.items.map((item) => ({
      path: item.entryPath,
      modifiedAt: item.file.updatedAt,
      openStream: async () => {
        const adapter = await createProviderAdapter(item.account);
        const result = await adapter.download(item.file.providerFileId, undefined, c.req.raw.signal);
        return result.stream;
      },
    }));

    return new Response(createZipStoreStream(entries), {
      status: 200,
      headers: buildZipResponseHeaders('akaidrive-files'),
    });
  });

  app.patch('/api/files/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const schema = z.object({
      name: z.string().trim().min(1).max(255).optional(),
      folderId: z.string().uuid().nullable().optional(),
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
    const userId = c.get('authUser')!.id;
    const resolved = await getUserAccessForFile(userId, id, db);

    if (!resolved || resolved.access.role === 'viewer') {
      return c.json(
        {
          success: false,
          error: {
            code: resolved ? 'FORBIDDEN' : 'NOT_FOUND',
            message: resolved ? 'Editor permission required to modify this file' : 'File not found',
          },
        },
        resolved ? 403 : 404,
      );
    }
    const existing = resolved.file;

    if (parsed.data.folderId !== undefined && parsed.data.folderId !== existing.folderId) {
      if (parsed.data.folderId === null) {
        if (resolved.access.role !== 'owner') {
          return c.json(
            { success: false, error: { code: 'FORBIDDEN', message: 'Only the file owner can move a file to root' } },
            403,
          );
        }
      } else {
        const folderAccess = await getUserAccessForFolder(userId, parsed.data.folderId, db);
        if (!folderAccess || folderAccess.access.role === 'viewer') {
          return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Destination folder not found' } }, 404);
        }
        if (folderAccess.folder.userId !== existing.userId) {
          return c.json(
            { success: false, error: { code: 'FORBIDDEN', message: 'Cannot move a file into another user\'s folder' } },
            403,
          );
        }
      }
    }

    const nextName = parsed.data.name ?? existing.name;
    const nextExt = getFileExtension(nextName);

    if (parsed.data.name && parsed.data.name !== existing.name) {
      const [account] = await db
        .select()
        .from(storageAccounts)
        .where(eq(storageAccounts.id, existing.storageAccountId))
        .limit(1);
      if (account && account.status !== 'disconnected') {
        const adapter = await createProviderAdapter(account);
        await adapter.rename(existing.providerFileId, nextName);
      }
    }

    const [updated] = await db
      .update(files)
      .set({
        name: nextName,
        extension: nextExt,
        ...(parsed.data.folderId !== undefined ? { folderId: parsed.data.folderId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(files.id, id))
      .returning();

    const ip = getClientIp(c);
    if (parsed.data.name && parsed.data.name !== existing.name) {
      await recordActivity({
        userId,
        action: 'file.renamed',
        resourceType: 'file',
        resourceId: id,
        status: 'success',
        ip,
        metadata: { oldName: existing.name, newName: nextName },
      });
    }
    if (parsed.data.folderId !== undefined && parsed.data.folderId !== existing.folderId) {
      await recordActivity({
        userId,
        action: 'file.moved',
        resourceType: 'file',
        resourceId: id,
        status: 'success',
        ip,
        metadata: { folderId: parsed.data.folderId },
      });
    }

    return c.json({ success: true, data: updated ? serializeFileRow(updated) : null });
  });

  app.post('/api/files/bulk', async (c) => {
    const schema = z.object({
      action: z.enum(['move', 'delete', 'restore', 'permanent_delete']),
      fileIds: z.array(z.string().uuid()).min(1).max(200),
      folderId: z.string().uuid().nullable().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid bulk request' },
        },
        400,
      );
    }

    const db = getDb();
    const userId = c.get('authUser')!.id;
    const owned: Array<typeof files.$inferSelect> = [];
    for (const idBatch of chunkIds(parsed.data.fileIds)) {
      const batchRows = await db
        .select()
        .from(files)
        .where(and(eq(files.userId, userId), inArray(files.id, idBatch)));
      owned.push(...batchRows);
    }

    if (owned.length === 0) {
      return c.json({ success: true, data: { affected: 0 } });
    }

    const ownedIds = owned.map((f) => f.id);
    const now = new Date();

    if (parsed.data.action === 'move') {
      if (parsed.data.folderId) {
        const [targetFolder] = await db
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
        if (!targetFolder) {
          return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Destination folder not found' } }, 404);
        }
      }
      const moveStmts = chunkIds(ownedIds).map((idBatch) =>
        db
          .update(files)
          .set({ folderId: parsed.data.folderId ?? null, updatedAt: now })
          .where(inArray(files.id, idBatch)),
      );
      if (moveStmts.length > 0) {
        await db.batch(moveStmts as [typeof moveStmts[0], ...typeof moveStmts]);
      }
      return c.json({ success: true, data: { affected: ownedIds.length } });
    }

    if (parsed.data.action === 'delete') {
      const { succeededIds, failedIds } = await setFilesTrashedOnProvider(owned, true, db);
      const retentionDays = await getRecycleRetentionDays(db);
      const purgeAfterAt = new Date(now.getTime() + retentionDays * 86_400_000);
      const trashIds = ownedIds.filter((id) => succeededIds.has(id));
      const trashStmts = chunkIds(trashIds).map((idBatch) =>
        db
          .update(files)
          .set({
            status: 'trashed',
            deletedAt: now,
            purgeAfterAt,
            originalFolderId: sql`coalesce(${files.originalFolderId}, ${files.folderId})`,
            updatedAt: now,
          })
          .where(inArray(files.id, idBatch)),
      );
      if (trashStmts.length > 0) {
        await db.batch(trashStmts as [typeof trashStmts[0], ...typeof trashStmts]);
      }
      if (trashIds.length === 0 && failedIds.size > 0) {
        return c.json(
          { success: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'Failed to trash files on storage provider' } },
          502,
        );
      }
      return c.json({ success: true, data: { affected: trashIds.length, failed: failedIds.size } });
    }

    if (parsed.data.action === 'restore') {
      let restoredCount = 0;
      for (const file of owned) {
        const res = await restoreSingleFile(file, db);
        if (res.restored) restoredCount += 1;
      }
      return c.json({ success: true, data: { affected: restoredCount } });
    }

    const accountMap = await fetchAccountMap(
      owned.map((f) => f.storageAccountId),
      db,
    );

    const deletedFiles: typeof owned = [];
    const refundCandidates: typeof owned = [];
    for (let i = 0; i < owned.length; i += 5) {
      await Promise.all(
        owned.slice(i, i + 5).map(async (file) => {
          const account = accountMap.get(file.storageAccountId);
          if (file.status !== 'missing' && account && account.status !== 'disconnected') {
            try {
              const adapter = await createProviderAdapter(account);
              await adapter.delete(file.providerFileId);
              refundCandidates.push(file);
              deletedFiles.push(file);
            } catch (err) {
              if (isAuthExpiredError(err)) {
                deletedFiles.push(file);
              }
              // Otherwise keep D1 record so transient Drive errors do not orphan remote files
            }
          } else {
            deletedFiles.push(file);
            if (file.status !== 'missing') refundCandidates.push(file);
          }
        }),
      );
    }
    if (deletedFiles.length > 0) {
      const deletedIds = deletedFiles.map((f) => f.id);
      const actuallyDeletedIds = new Set<string>();
      for (const idBatch of chunkIds(deletedIds)) {
        const rows = await db
          .delete(files)
          .where(inArray(files.id, idBatch))
          .returning({ id: files.id });
        for (const row of rows) actuallyDeletedIds.add(row.id);
      }
      const verifiedRefunds = refundCandidates.filter((f) => actuallyDeletedIds.has(f.id));
      if (verifiedRefunds.length > 0) {
        await refundAccountQuotas(db, verifiedRefunds);
      }
      await recordActivity({
        userId,
        action: 'file.permanent_deleted',
        resourceType: 'file',
        status: 'success',
        ip: getClientIp(c),
        metadata: { count: actuallyDeletedIds.size },
      });
    }
    if (deletedFiles.length === 0 && owned.length > 0) {
      return c.json(
        { success: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'Failed to delete files from storage provider' } },
        502,
      );
    }
    return c.json({ success: true, data: { affected: deletedFiles.length, failed: owned.length - deletedFiles.length } });
  });

  app.delete('/api/files/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const db = getDb();
    const userId = c.get('authUser')!.id;
    const resolved = await getUserAccessForFile(userId, id, db);

    if (!resolved || !resolved.access.allowDelete) {
      return c.json(
        {
          success: false,
          error: {
            code: resolved ? 'FORBIDDEN' : 'NOT_FOUND',
            message: resolved ? 'Delete permission required' : 'File not found',
          },
        },
        resolved ? 403 : 404,
      );
    }
    const existing = resolved.file;
    await setFilesTrashedOnProvider([existing], true, db);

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
      .returning();

    await recordActivity({
      userId,
      action: 'file.deleted',
      resourceType: 'file',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { name: existing.name },
    });

    return c.json({ success: true, data: updated ? serializeFileRow(updated) : null });
  });

  app.post('/api/files/:id/restore', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [existing] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.userId, userId)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }

    const result = await restoreSingleFile(existing, db);
    if (result.error) {
      return c.json(
        { success: false, error: { code: result.error.code, message: result.error.message } },
        result.error.status as 409,
      );
    }
    const restored = result.restored!;

    await recordActivity({
      userId,
      action: 'file.restored',
      resourceType: 'file',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { name: existing.name },
    });

    return c.json({ success: true, data: serializeFileRow(restored) });
  });

  app.delete('/api/files/:id/permanent', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const db = getDb();
    const userId = c.get('authUser')!.id;
    const [existing] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.userId, userId)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }

    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, existing.storageAccountId))
      .limit(1);

    if (existing.status !== 'missing' && account && account.status !== 'disconnected') {
      try {
        const adapter = await createProviderAdapter(account);
        await adapter.delete(existing.providerFileId);
      } catch (err) {
        if (!isAuthExpiredError(err)) {
          return c.json(
            {
              success: false,
              error: {
                code: 'PROVIDER_UNAVAILABLE',
                message: err instanceof Error ? err.message : 'Failed to delete file from Google Drive',
              },
            },
            502,
          );
        }
      }
    }

    const deletedRows = await db
      .delete(files)
      .where(eq(files.id, id))
      .returning({ id: files.id });
    if (deletedRows.length > 0 && existing.status !== 'missing') {
      await refundAccountQuotas(db, [existing]);
    }

    await recordActivity({
      userId,
      action: 'file.permanent_deleted',
      resourceType: 'file',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { name: existing.name },
    });

    return c.json({ success: true, data: { deleted: true } });
  });

  app.post('/api/files/:id/resolve-conflict', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const schema = z.object({
      resolution: z.enum(['keep_akaidrive', 'keep_provider', 'save_both']),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid resolution choice' } }, 400);
    }

    try {
      const updated = await resolveConflict(id, c.get('authUser')!.id, parsed.data.resolution);
      return c.json({ success: true, data: updated ? serializeFileRow(updated) : null });
    } catch (err) {
      return c.json(
        { success: false, error: { code: 'CONFLICT_ERROR', message: err instanceof Error ? err.message : 'Failed' } },
        400,
      );
    }
  });

  app.get('/api/files/:id/content', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid file ID' } }, 400);
    }
    const download = c.req.query('download');
    const db = getDb();

    const resolved = await getUserAccessForFile(c.get('authUser')!.id, id, db);
    if (!resolved) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'File not found' } }, 404);
    }
    const file = resolved.file;
    const wantsDownload = download === '1' || download === 'true';
    if (!resolved.access.allowDownload && (wantsDownload || !isInlinePreviewable(file.mimeType, file.name))) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Download permission disabled for this shared item' } },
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

    return buildFileStreamResponse(file, result, {
      wantsDownload,
      cacheControl: wantsDownload || !isInlinePreviewable(file.mimeType, file.name) ? undefined : 'private, max-age=60',
    });
  });
}
