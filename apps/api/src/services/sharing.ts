import { and, eq, isNull } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { files, folders, permissions, shares } from '../db/schema.js';
import { bytesToBase64Url, sha256Hex, timingSafeEqualBytes } from '../lib/crypto.js';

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

  const userPerms = await db
    .select()
    .from(permissions)
    .where(eq(permissions.granteeUserId, userId));

  if (userPerms.length === 0) return null;

  const permByFolderId = new Map(userPerms.filter((p) => p.folderId).map((p) => [p.folderId!, p]));
  const ownerFolders = await db
    .select({ id: folders.id, parentId: folders.parentId, deletedAt: folders.deletedAt })
    .from(folders)
    .where(eq(folders.userId, folder.userId));
  const folderMap = new Map(ownerFolders.map((f) => [f.id, f]));

  // Walk up ancestor IDs in memory (depth-capped to avoid cycles) and match closest folder permission
  const chainIds: string[] = [folder.id];
  let parentId = folder.parentId;
  const seen = new Set<string>(chainIds);
  while (parentId && chainIds.length < 32 && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = folderMap.get(parentId);
    if (!parent || parent.deletedAt) break;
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
