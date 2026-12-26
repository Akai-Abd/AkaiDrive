import { and, asc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { files, storageAccounts } from '../db/schema.js';

// Stay well below D1's 100 bound-parameter limit per statement.
const CHECKSUM_BATCH_SIZE = 50;
const POTENTIAL_MATCH_LIMIT = 20;

export interface DuplicateGroup {
  checksum: string;
  sizeBytes: number;
  reclaimableBytes: number;
  files: Array<{
    id: string;
    name: string;
    folderId: string | null;
    storageAccountId: string;
    storageAccountName: string;
    createdAt: Date;
  }>;
}

export interface DuplicateScanResult {
  groups: DuplicateGroup[];
  totalReclaimableBytes: number;
  duplicateFilesCount: number;
}

export interface PotentialDuplicateMatch {
  id: string;
  name: string;
  storageAccountId: string;
  storageAccountName: string;
  sizeBytes: number;
  matchType: 'checksum' | 'name_size';
}

function groupKey(checksum: string, sizeBytes: number): string {
  return `${checksum}\0${sizeBytes}`;
}

export async function findDuplicateGroups(
  userId: string,
  db: Database = getDb(),
): Promise<DuplicateScanResult> {
  const dupKeys = await db
    .select({
      checksum: files.checksum,
      sizeBytes: files.sizeBytes,
    })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.status, 'active'),
        isNotNull(files.checksum),
        ne(files.checksum, ''),
      ),
    )
    .groupBy(files.checksum, files.sizeBytes)
    .having(sql`count(*) > 1`);

  if (dupKeys.length === 0) {
    return { groups: [], totalReclaimableBytes: 0, duplicateFilesCount: 0 };
  }

  const validKeySet = new Set<string>();
  const checksumSet = new Set<string>();
  for (const row of dupKeys) {
    if (!row.checksum) continue;
    validKeySet.add(groupKey(row.checksum, row.sizeBytes));
    checksumSet.add(row.checksum);
  }

  if (checksumSet.size === 0) {
    return { groups: [], totalReclaimableBytes: 0, duplicateFilesCount: 0 };
  }

  const uniqueChecksums = Array.from(checksumSet);
  const buckets = new Map<string, DuplicateGroup>();

  for (let i = 0; i < uniqueChecksums.length; i += CHECKSUM_BATCH_SIZE) {
    const chunk = uniqueChecksums.slice(i, i + CHECKSUM_BATCH_SIZE);
    const rows = await db
      .select({
        id: files.id,
        name: files.name,
        folderId: files.folderId,
        storageAccountId: files.storageAccountId,
        storageAccountName: storageAccounts.displayName,
        checksum: files.checksum,
        sizeBytes: files.sizeBytes,
        createdAt: files.createdAt,
      })
      .from(files)
      .innerJoin(storageAccounts, eq(files.storageAccountId, storageAccounts.id))
      .where(
        and(
          eq(files.userId, userId),
          eq(files.status, 'active'),
          inArray(files.checksum, chunk),
        ),
      )
      .orderBy(asc(files.createdAt), asc(files.id));

    for (const row of rows) {
      if (!row.checksum) continue;
      const key = groupKey(row.checksum, row.sizeBytes);
      if (!validKeySet.has(key)) continue;
      let group = buckets.get(key);
      if (!group) {
        group = {
          checksum: row.checksum,
          sizeBytes: row.sizeBytes,
          reclaimableBytes: 0,
          files: [],
        };
        buckets.set(key, group);
      }
      group.files.push({
        id: row.id,
        name: row.name,
        folderId: row.folderId,
        storageAccountId: row.storageAccountId,
        storageAccountName: row.storageAccountName,
        createdAt: row.createdAt,
      });
    }
  }

  const groups: DuplicateGroup[] = [];
  let totalReclaimableBytes = 0;
  let duplicateFilesCount = 0;

  for (const group of buckets.values()) {
    if (group.files.length < 2) continue;
    // Keep oldest copy first so callers can safely default to retaining files[0].
    group.files.sort((a, b) => {
      const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    const redundantCount = group.files.length - 1;
    group.reclaimableBytes = redundantCount * group.sizeBytes;
    totalReclaimableBytes += group.reclaimableBytes;
    duplicateFilesCount += redundantCount;
    groups.push(group);
  }

  groups.sort((a, b) => {
    if (b.reclaimableBytes !== a.reclaimableBytes) return b.reclaimableBytes - a.reclaimableBytes;
    if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
    return a.checksum.localeCompare(b.checksum);
  });

  return { groups, totalReclaimableBytes, duplicateFilesCount };
}

export async function checkPotentialDuplicates(
  userId: string,
  input: { checksum?: string | null; name?: string | null; sizeBytes: number },
  db: Database = getDb(),
): Promise<PotentialDuplicateMatch[]> {
  const checksum = input.checksum?.trim() || null;
  const name = input.name?.trim() || null;

  if (checksum) {
    const checksumRows = await db
      .select({
        id: files.id,
        name: files.name,
        storageAccountId: files.storageAccountId,
        storageAccountName: storageAccounts.displayName,
        sizeBytes: files.sizeBytes,
      })
      .from(files)
      .innerJoin(storageAccounts, eq(files.storageAccountId, storageAccounts.id))
      .where(
        and(
          eq(files.userId, userId),
          eq(files.status, 'active'),
          eq(files.checksum, checksum),
          eq(files.sizeBytes, input.sizeBytes),
        ),
      )
      .limit(POTENTIAL_MATCH_LIMIT);

    if (checksumRows.length > 0) {
      return checksumRows.map((row) => ({ ...row, matchType: 'checksum' as const }));
    }
  }

  if (name) {
    const nameRows = await db
      .select({
        id: files.id,
        name: files.name,
        storageAccountId: files.storageAccountId,
        storageAccountName: storageAccounts.displayName,
        sizeBytes: files.sizeBytes,
      })
      .from(files)
      .innerJoin(storageAccounts, eq(files.storageAccountId, storageAccounts.id))
      .where(
        and(
          eq(files.userId, userId),
          eq(files.status, 'active'),
          sql`lower(${files.name}) = ${name.toLowerCase()}`,
          eq(files.sizeBytes, input.sizeBytes),
        ),
      )
      .limit(POTENTIAL_MATCH_LIMIT);

    if (nameRows.length > 0) {
      return nameRows.map((row) => ({ ...row, matchType: 'name_size' as const }));
    }
  }

  return [];
}
