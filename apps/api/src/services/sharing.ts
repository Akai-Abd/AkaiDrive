import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { isInlinePreviewable, resolvePreviewMime } from '@akaidrive/shared';
import { getEnv } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { files, folders, permissions, shares } from '../db/schema.js';
import { bytesToBase64Url, sha256Hex, timingSafeEqualBytes } from '../lib/crypto.js';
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
