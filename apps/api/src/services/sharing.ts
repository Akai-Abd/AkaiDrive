import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { isInlinePreviewable, resolvePreviewMime } from '@akaidrive/shared';
import { getEnv } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { files, folders, permissions, shares, storageAccounts } from '../db/schema.js';
import { bytesToBase64Url, sha256Hex, timingSafeEqualBytes } from '../lib/crypto.js';
import {
  MAX_ZIP_FILES,
  MAX_ZIP_TOTAL_BYTES,
  sanitizeZipPathSegment,
} from '../lib/zip-stream.js';
import type { DownloadResult } from '../providers/types.js';

const UNSAFE_INLINE_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
]);

function normalizeMime(raw: string | undefined): string {
  return (raw ?? '').split(';')[0].trim().toLowerCase();
}

function isUnsafeInlineMime(mime: string): boolean {
  return UNSAFE_INLINE_MIMES.has(mime) || mime.endsWith('+xml');
}

export function buildFileStreamResponse(
  file: { name: string; mimeType: string },
  result: DownloadResult,
  options: { wantsDownload: boolean; cacheControl?: string },
): Response {
  const inlineOk = isInlinePreviewable(file.mimeType, file.name);
  const forceDownload = options.wantsDownload || !inlineOk;
  const safeName = file.name.replace(/["\\\r\n]/g, '_');
  const resolvedMime = resolvePreviewMime(file.mimeType, file.name);
  const upstreamMime = normalizeMime(result.contentType);
  const candidateMime =
    upstreamMime && upstreamMime !== 'application/octet-stream'
      ? result.contentType!
      : resolvedMime;
  const candidateBase = normalizeMime(candidateMime);
  const contentType =
    !forceDownload && (isUnsafeInlineMime(candidateBase) || isUnsafeInlineMime(resolvedMime))
      ? 'text/plain; charset=utf-8'
      : candidateMime;

  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set(
    'Content-Disposition',
    `${forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  if (!forceDownload && candidateBase !== 'application/pdf') {
    headers.set('Content-Security-Policy', 'sandbox');
  }
  headers.set('Accept-Ranges', 'bytes');
  if (options.cacheControl) {
    headers.set('Cache-Control', options.cacheControl);
  }
  if (result.contentLength !== undefined) {
    headers.set('Content-Length', String(result.contentLength));
  }
  if (result.contentRange) {
    headers.set('Content-Range', result.contentRange);
  }

  return new Response(result.stream, { status: result.status, headers });
}

const encoder = new TextEncoder();

export interface EffectiveAccess {
  role: 'owner' | 'editor' | 'viewer';
  allowDownload: boolean;
  allowDelete: boolean;
}

async function hmacSignBase64Url(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function signShareUnlockCookie(
  shareId: string,
  passwordHash: string,
): Promise<string> {
  const exp = Date.now() + 2 * 60 * 60 * 1000;
  const payload = `${shareId}.${exp}.${passwordHash}`;
  const sig = await hmacSignBase64Url(payload, getEnv().SESSION_SECRET);
  return `${exp}.${sig}`;
}

export async function verifyShareUnlockCookie(
  cookieValue: string | undefined,
  shareId: string,
  passwordHash: string,
): Promise<boolean> {
  if (!cookieValue) return false;
  const [expStr, sig] = cookieValue.split('.');
  const exp = Number(expStr);
  if (!expStr || !sig || !Number.isFinite(exp) || exp < Date.now()) return false;

  const payload = `${shareId}.${expStr}.${passwordHash}`;
  const expectedSig = await hmacSignBase64Url(payload, getEnv().SESSION_SECRET);
  return timingSafeEqualBytes(encoder.encode(sig), encoder.encode(expectedSig));
}

/**
 * Walks up the folder chain to find the strongest permission granted to `userId`.
 */
export async function getUserAccessForFolder(
  userId: string,
  folderId: string,
  db: Database = getDb(),
): Promise<{ folder: typeof folders.$inferSelect; access: EffectiveAccess } | null> {
  const [folder] = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, folderId), isNull(folders.deletedAt)))
    .limit(1);

  if (!folder) return null;
  if (folder.userId === userId) {
    return { folder, access: { role: 'owner', allowDownload: true, allowDelete: true } };
  }

  // shortcut: loads active owner folders + user folder permissions once; switch to a SQLite WITH RECURSIVE CTE if accounts exceed ~10k folders.
  const userPerms = await db
    .select({
      folderId: permissions.folderId,
      role: permissions.role,
      allowDownload: permissions.allowDownload,
      allowDelete: permissions.allowDelete,
    })
    .from(permissions)
    .where(and(eq(permissions.granteeUserId, userId), isNotNull(permissions.folderId)));

  if (userPerms.length === 0) return null;

  const permByFolderId = new Map(userPerms.filter((p) => p.folderId).map((p) => [p.folderId!, p]));
  const ownerFolders = await db
    .select({ id: folders.id, parentId: folders.parentId })
    .from(folders)
    .where(and(eq(folders.userId, folder.userId), isNull(folders.deletedAt)));
  const folderMap = new Map(ownerFolders.map((f) => [f.id, f]));

  // Walk up ancestor IDs in memory (depth-capped to avoid cycles) and match closest folder permission
  const chainIds: string[] = [folder.id];
  let parentId = folder.parentId;
  const seen = new Set<string>(chainIds);
  while (parentId && chainIds.length < 32 && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = folderMap.get(parentId);
    if (!parent) break;
    chainIds.push(parent.id);
    parentId = parent.parentId;
  }

  for (const id of chainIds) {
    const match = permByFolderId.get(id);
    if (match) {
      return {
        folder,
        access: {
          role: match.role,
          allowDownload: match.role === 'editor' ? true : match.allowDownload,
          allowDelete: match.role === 'editor' ? match.allowDelete : false,
        },
      };
    }
  }

  return null;
}

export async function getUserAccessForFile(
  userId: string,
  fileId: string,
  db: Database = getDb(),
): Promise<{ file: typeof files.$inferSelect; access: EffectiveAccess } | null> {
  const [file] = await db.select().from(files).where(eq(files.id, fileId)).limit(1);
  if (!file) return null;
  if (file.userId === userId) {
    return { file, access: { role: 'owner', allowDownload: true, allowDelete: true } };
  }

  if (file.status !== 'active') return null;

  const [direct] = await db
    .select()
    .from(permissions)
    .where(and(eq(permissions.granteeUserId, userId), eq(permissions.fileId, file.id)))
    .limit(1);

  if (direct) {
    return {
      file,
      access: {
        role: direct.role,
        allowDownload: direct.role === 'editor' ? true : direct.allowDownload,
        allowDelete: direct.role === 'editor' ? direct.allowDelete : false,
      },
    };
  }

  if (file.folderId) {
    const folderAccess = await getUserAccessForFolder(userId, file.folderId, db);
    if (folderAccess) {
      return { file, access: folderAccess.access };
    }
  }

  return null;
}

export async function isFolderDescendantOf(
  targetFolderId: string,
  rootFolderId: string,
  db: Database = getDb(),
): Promise<boolean> {
  if (targetFolderId === rootFolderId) return true;
  let cursor: string | null = targetFolderId;
  const seen = new Set<string>();
  while (cursor && seen.size < 32 && !seen.has(cursor)) {
    seen.add(cursor);
    const [row] = await db
      .select({ id: folders.id, parentId: folders.parentId, deletedAt: folders.deletedAt })
      .from(folders)
      .where(eq(folders.id, cursor))
      .limit(1);
    if (!row || row.deletedAt) return false;
    if (row.parentId === rootFolderId) return true;
    cursor = row.parentId;
  }
  return false;
}

export async function findActiveShareByRawToken(rawToken: string, db: Database = getDb()) {
  const tokenHash = await sha256Hex(rawToken);
  const [share] = await db.select().from(shares).where(eq(shares.tokenHash, tokenHash)).limit(1);
  if (!share || !share.isActive) return null;
  if (share.expiresAt && share.expiresAt <= new Date()) return null;
  return share;
}

export async function touchShareAccess(shareId: string, db: Database = getDb()): Promise<void> {
  await db.update(shares).set({ lastAccessedAt: new Date() }).where(eq(shares.id, shareId));
}

export async function consumeShareDownload(
  shareId: string,
  enforceLimit: boolean,
  db: Database = getDb(),
): Promise<boolean> {
  const now = new Date();
  const whereClause = enforceLimit
    ? and(
        eq(shares.id, shareId),
        eq(shares.isActive, true),
        or(isNull(shares.maxDownloads), lt(shares.accessCount, shares.maxDownloads)),
      )
    : and(eq(shares.id, shareId), eq(shares.isActive, true));
  const [updated] = await db
    .update(shares)
    .set({
      accessCount: sql`${shares.accessCount} + 1`,
      lastAccessedAt: now,
    })
    .where(whereClause)
    .returning({ id: shares.id });
  return Boolean(updated);
}

export async function refundShareDownload(shareId: string, db: Database = getDb()): Promise<void> {
  await db
    .update(shares)
    .set({
      accessCount: sql`max(0, ${shares.accessCount} - 1)`,
    })
    .where(eq(shares.id, shareId));
}

export async function reserveShareUploadBudget(
  shareId: string,
  bytes: number,
  db: Database = getDb(),
): Promise<boolean> {
  const now = new Date();
  const [reserved] = await db
    .update(shares)
    .set({
      uploadedTotalBytes: sql`${shares.uploadedTotalBytes} + ${bytes}`,
      lastAccessedAt: now,
    })
    .where(
      and(
        eq(shares.id, shareId),
        eq(shares.isActive, true),
        eq(shares.mode, 'upload'),
        or(
          isNull(shares.maxTotalBytes),
          sql`${shares.uploadedTotalBytes} + ${bytes} <= ${shares.maxTotalBytes}`,
        ),
      ),
    )
    .returning({ id: shares.id });
  return Boolean(reserved);
}

export async function refundShareUploadBudget(
  shareId: string,
  bytes: number,
  db: Database = getDb(),
): Promise<void> {
  if (bytes <= 0) return;
  await db
    .update(shares)
    .set({
      uploadedTotalBytes: sql`max(0, ${shares.uploadedTotalBytes} - ${bytes})`,
    })
    .where(eq(shares.id, shareId));
}

export const D1_IN_CHUNK_SIZE = 50;

export function chunkIds<T>(ids: T[], size = D1_IN_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

export interface ZipPlanItem {
  entryPath: string;
  file: typeof files.$inferSelect;
  account: typeof storageAccounts.$inferSelect;
}

export interface ZipPlanError {
  status: 409 | 413;
  code: 'PROVIDER_UNAVAILABLE' | 'ZIP_LIMIT_EXCEEDED';
  message: string;
}

export async function validateAndHydrateZipItems(
  entries: Array<{ entryPath: string; file: typeof files.$inferSelect }>,
  db: Database = getDb(),
): Promise<{ items: ZipPlanItem[]; totalBytes: number } | { error: ZipPlanError }> {
  if (entries.length > MAX_ZIP_FILES) {
    return {
      error: {
        status: 413,
        code: 'ZIP_LIMIT_EXCEEDED',
        message: `Archive exceeds maximum of ${MAX_ZIP_FILES} files`,
      },
    };
  }

  let totalBytes = 0;
  for (const entry of entries) {
    totalBytes += Math.max(0, entry.file.sizeBytes);
    if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
      return {
        error: {
          status: 413,
          code: 'ZIP_LIMIT_EXCEEDED',
          message: `Archive exceeds maximum size of ${Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MiB`,
        },
      };
    }
  }

  const accountIds = Array.from(new Set(entries.map((e) => e.file.storageAccountId)));
  const accountMap = new Map<string, typeof storageAccounts.$inferSelect>();
  for (const idBatch of chunkIds(accountIds)) {
    const accountRows = await db
      .select()
      .from(storageAccounts)
      .where(inArray(storageAccounts.id, idBatch));
    for (const account of accountRows) {
      accountMap.set(account.id, account);
    }
  }

  const items: ZipPlanItem[] = [];
  for (const entry of entries) {
    const account = accountMap.get(entry.file.storageAccountId);
    if (!account || account.status === 'disconnected') {
      return {
        error: {
          status: 409,
          code: 'PROVIDER_UNAVAILABLE',
          message: `Storage account for "${entry.file.name}" is unavailable`,
        },
      };
    }
    items.push({ entryPath: entry.entryPath, file: entry.file, account });
  }

  return { items, totalBytes };
}

export async function collectFolderZipPlan(
  rootFolder: Pick<typeof folders.$inferSelect, 'id' | 'userId'>,
  db: Database = getDb(),
): Promise<{ items: ZipPlanItem[]; totalBytes: number } | { error: ZipPlanError }> {
  const ownerFolders = await db
    .select({ id: folders.id, parentId: folders.parentId, name: folders.name })
    .from(folders)
    .where(and(eq(folders.userId, rootFolder.userId), isNull(folders.deletedAt)));

  const childrenByParent = new Map<string, Array<{ id: string; name: string }>>();
  for (const folder of ownerFolders) {
    if (!folder.parentId) continue;
    const list = childrenByParent.get(folder.parentId) ?? [];
    list.push({ id: folder.id, name: folder.name });
    childrenByParent.set(folder.parentId, list);
  }

  const pathByFolderId = new Map<string, string>();
  pathByFolderId.set(rootFolder.id, '');
  const queue: string[] = [rootFolder.id];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const currentPrefix = pathByFolderId.get(currentId) ?? '';
    const children = childrenByParent.get(currentId) ?? [];
    for (const child of children) {
      if (pathByFolderId.has(child.id)) continue;
      const safeName = sanitizeZipPathSegment(child.name, 'folder');
      pathByFolderId.set(child.id, currentPrefix ? `${currentPrefix}/${safeName}` : safeName);
      queue.push(child.id);
    }
  }

  const folderIds = Array.from(pathByFolderId.keys());
  const folderFiles: Array<typeof files.$inferSelect> = [];
  for (const idBatch of chunkIds(folderIds)) {
    const batchRows = await db
      .select()
      .from(files)
      .where(and(inArray(files.folderId, idBatch), eq(files.status, 'active')));
    folderFiles.push(...batchRows);
    if (folderFiles.length > MAX_ZIP_FILES) {
      break;
    }
  }

  const entries = folderFiles.map((file) => {
    const dir = file.folderId ? (pathByFolderId.get(file.folderId) ?? '') : '';
    const safeFileName = sanitizeZipPathSegment(file.name, 'file');
    return {
      entryPath: dir ? `${dir}/${safeFileName}` : safeFileName,
      file,
    };
  });

  return validateAndHydrateZipItems(entries, db);
}
