import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SQL } from 'drizzle-orm';
import { resetEnvCacheForTest } from '../config/env.js';

interface MockFileRow {
  id: string;
  userId: string;
  folderId: string | null;
  storageAccountId: string;
  name: string;
  sizeBytes: number;
  checksum: string | null;
  status: 'active' | 'trashed' | 'missing' | 'conflict';
  createdAt: Date;
}

interface MockAccountRow {
  id: string;
  displayName: string;
}

const dialect = new SQLiteSyncDialect();

const mockState = vi.hoisted(() => ({
  sessionUser: {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Alice',
    email: 'alice@example.com',
    role: 'user' as const,
    driveAccessStatus: 'approved' as const,
    driveAccessEmail: null as string | null,
    driveAccessRequestedAt: null as Date | null,
    driveAccessReviewedAt: null as Date | null,
    routingPolicy: 'most_available' as const,
    minFreeReserveBytes: 0,
    emailVerifiedAt: new Date(),
  } as Record<string, unknown> | null,
  files: [] as MockFileRow[],
  accounts: [] as MockAccountRow[],
  queries: [] as Array<{
    sql: string;
    params: unknown[];
    hasGroupBy: boolean;
    hasHaving: boolean;
    hasInnerJoin: boolean;
    limitArg: number | undefined;
  }>,
}));

function matchesWhere(row: MockFileRow, whereSql: string, params: unknown[]): boolean {
  const accountName = mockState.accounts.find((a) => a.id === row.storageAccountId)?.displayName;
  if (!accountName) return false;

  // Bind column comparisons emitted by Drizzle SQLiteSyncDialect in order.
  // Use regex extraction on each top-level AND clause.
  const unwrapped = whereSql.trim().replace(/^\((.*)\)$/s, '$1');
  const clauses = unwrapped.split(/\s+and\s+/i);
  let paramIdx = 0;

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    const inMatch = clause.match(/checksum"\s+in\s*\(([^)]*)\)/i);
    if (inMatch) {
      const count = inMatch[1].split(',').filter((p) => p.trim() === '?').length;
      const values = params.slice(paramIdx, paramIdx + count);
      paramIdx += count;
      if (!row.checksum || !values.includes(row.checksum)) return false;
      continue;
    }
    if (/checksum"\s+is\s+not\s+null/i.test(clause)) {
      if (row.checksum === null) return false;
      continue;
    }
    if (/checksum"\s*<>\s*\?/i.test(clause) || /checksum"\s*!=\s*\?/i.test(clause)) {
      const val = params[paramIdx++];
      if (row.checksum === val) return false;
      continue;
    }
    if (/user_id"\s*=\s*\?/i.test(clause)) {
      if (row.userId !== params[paramIdx++]) return false;
      continue;
    }
    if (/status"\s*=\s*\?/i.test(clause)) {
      if (row.status !== params[paramIdx++]) return false;
      continue;
    }
    if (/checksum"\s*=\s*\?/i.test(clause)) {
      if (row.checksum !== params[paramIdx++]) return false;
      continue;
    }
    if (/size_bytes"\s*=\s*\?/i.test(clause)) {
      if (row.sizeBytes !== params[paramIdx++]) return false;
      continue;
    }
    if (/lower\([^)]*name"\)\s*=\s*\?/i.test(clause)) {
      const target = String(params[paramIdx++]);
      if (row.name.toLowerCase() !== target) return false;
      continue;
    }
    if (/name"\s*=\s*\?/i.test(clause)) {
      if (row.name !== params[paramIdx++]) return false;
      continue;
    }
    throw new Error(`Unsupported SQL predicate in test mock: ${clause}`);
  }
  return true;
}

function createMockDb() {
  const db = {
    select: vi.fn((shape: Record<string, unknown>) => {
      let whereSql = '';
      let params: unknown[] = [];
      let hasGroupBy = false;
      let hasHaving = false;
      let hasInnerJoin = false;
      let limitArg: number | undefined;

      const execute = () => {
        mockState.queries.push({
          sql: whereSql,
          params: [...params],
          hasGroupBy,
          hasHaving,
          hasInnerJoin,
          limitArg,
        });

        const filtered = mockState.files.filter((row) =>
          whereSql ? matchesWhere(row, whereSql, params) : true,
        );

        if (hasGroupBy) {
          const buckets = new Map<string, { checksum: string | null; sizeBytes: number; count: number }>();
          for (const row of filtered) {
            const key = `${row.checksum}\0${row.sizeBytes}`;
            const bucket = buckets.get(key) ?? { checksum: row.checksum, sizeBytes: row.sizeBytes, count: 0 };
            bucket.count += 1;
            buckets.set(key, bucket);
          }
          const groups = Array.from(buckets.values())
            .filter((b) => (hasHaving ? b.count > 1 : true))
            .map((b) => ({ checksum: b.checksum, sizeBytes: b.sizeBytes }));
          return typeof limitArg === 'number' ? groups.slice(0, limitArg) : groups;
        }

        const joined = filtered.map((row) => ({
          id: row.id,
          name: row.name,
          folderId: row.folderId,
          storageAccountId: row.storageAccountId,
          storageAccountName:
            mockState.accounts.find((a) => a.id === row.storageAccountId)?.displayName ?? 'Unknown',
          checksum: row.checksum,
          sizeBytes: row.sizeBytes,
          createdAt: row.createdAt,
        }));

        // Return keys matching requested select shape
        const projected = joined.map((item) => {
          const out: Record<string, unknown> = {};
          for (const key of Object.keys(shape)) {
            if (key in item) {
              out[key] = item[key as keyof typeof item];
            }
          }
          return out;
        });

        return typeof limitArg === 'number' ? projected.slice(0, limitArg) : projected;
      };

      const chain: Record<string, unknown> = {
        from: vi.fn(() => chain),
        innerJoin: vi.fn(() => {
          hasInnerJoin = true;
          return chain;
        }),
        where: vi.fn((expr: SQL) => {
          const compiled = dialect.sqlToQuery(expr);
          whereSql = compiled.sql;
          params = compiled.params;
          return chain;
        }),
        groupBy: vi.fn(() => {
          hasGroupBy = true;
          return chain;
        }),
        having: vi.fn(() => {
          hasHaving = true;
          return chain;
        }),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(async (n: number) => {
          limitArg = n;
          return execute();
        }),
        then: (resolve: (v: unknown[]) => void, reject?: (e: unknown) => void) =>
          Promise.resolve().then(execute).then(resolve, reject),
      };
      return chain;
    }),
  };

  return db;
}

vi.mock('../db/index.js', () => ({
  getDb: () => createMockDb(),
}));

vi.mock('../middleware/auth.js', () => ({
  requireSession: vi.fn(async (c, next) => {
    if (!mockState.sessionUser) {
      return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    }
    c.set('authUser', mockState.sessionUser);
    await next();
  }),
}));

import type { Database } from '../db/index.js';
import { registerFileRoutes } from '../routes/files.js';
import { checkPotentialDuplicates, findDuplicateGroups } from '../services/duplicates.js';
import type { HonoAppEnv } from '../types/hono.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '99999999-9999-4999-8999-999999999999';
const ACC_A = '22222222-2222-4222-8222-222222222221';
const ACC_B = '22222222-2222-4222-8222-222222222222';

function makeFile(overrides: Partial<MockFileRow> & { id: string }): MockFileRow {
  return {
    userId: ALICE_ID,
    folderId: null,
    storageAccountId: ACC_A,
    name: 'doc.pdf',
    sizeBytes: 1000,
    checksum: 'md5-abc',
    status: 'active',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Duplicate detection', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-that-is-at-least-32-chars';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'https://akaidrive.example';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    mockState.sessionUser = {
      id: ALICE_ID,
      name: 'Alice',
      email: 'alice@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };
    mockState.accounts = [
      { id: ACC_A, displayName: 'Drive A' },
      { id: ACC_B, displayName: 'Drive B' },
    ];
    mockState.files = [];
    mockState.queries = [];
  });

  it('should group active files sharing userId, non-null checksum, and sizeBytes and compute reclaimableBytes', async () => {
    mockState.files = [
      makeFile({
        id: 'f-newest',
        name: 'copy-2.pdf',
        storageAccountId: ACC_B,
        createdAt: new Date('2026-01-03T00:00:00Z'),
      }),
      makeFile({
        id: 'f-oldest',
        name: 'original.pdf',
        storageAccountId: ACC_A,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      }),
      makeFile({
        id: 'f-middle',
        name: 'copy-1.pdf',
        storageAccountId: ACC_B,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      }),
      makeFile({ id: 'f-trashed', status: 'trashed', name: 'trashed.pdf' }),
      makeFile({ id: 'f-missing', status: 'missing', name: 'missing.pdf' }),
      makeFile({ id: 'f-null-chk', checksum: null, name: 'no-checksum-1.pdf' }),
      makeFile({ id: 'f-null-chk-2', checksum: null, name: 'no-checksum-2.pdf' }),
      makeFile({ id: 'f-empty-chk-1', checksum: '', name: 'empty-checksum-1.pdf' }),
      makeFile({ id: 'f-empty-chk-2', checksum: '', name: 'empty-checksum-2.pdf' }),
      makeFile({ id: 'f-other-user', userId: BOB_ID, name: 'bob-copy.pdf' }),
      makeFile({ id: 'f-diff-size', sizeBytes: 2048, name: 'diff-size.pdf' }),
    ];

    const db = createMockDb() as unknown as Database;
    const result = await findDuplicateGroups(ALICE_ID, db);

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      checksum: 'md5-abc',
      sizeBytes: 1000,
      reclaimableBytes: 2000,
    });
    expect(result.groups[0].files.map((f) => f.id)).toEqual(['f-oldest', 'f-middle', 'f-newest']);
    expect(result.groups[0].files[1].storageAccountName).toBe('Drive B');
    expect(result.totalReclaimableBytes).toBe(2000);
    expect(result.duplicateFilesCount).toBe(2);
  });

  it('should sort multiple groups by reclaimableBytes descending and skip follow-up fetch when none exist', async () => {
    const db = createMockDb() as unknown as Database;
    const empty = await findDuplicateGroups(ALICE_ID, db);
    expect(empty).toEqual({ groups: [], totalReclaimableBytes: 0, duplicateFilesCount: 0 });
    expect(mockState.queries).toHaveLength(1);

    mockState.queries = [];
    mockState.files = [
      makeFile({ id: 's-1', checksum: 'small', sizeBytes: 500 }),
      makeFile({ id: 's-2', checksum: 'small', sizeBytes: 500 }),
      makeFile({ id: 'l-1', checksum: 'large', sizeBytes: 5000 }),
      makeFile({ id: 'l-2', checksum: 'large', sizeBytes: 5000 }),
    ];

    const result = await findDuplicateGroups(ALICE_ID, db);
    expect(result.groups.map((g) => g.checksum)).toEqual(['large', 'small']);
    expect(result.totalReclaimableBytes).toBe(5500);
    expect(result.duplicateFilesCount).toBe(2);
  });

  it('should chunk checksum lookups to stay under D1 parameter limits', async () => {
    for (let i = 0; i < 65; i += 1) {
      const chk = `md5-${String(i).padStart(3, '0')}`;
      mockState.files.push(
        makeFile({ id: `a-${i}`, checksum: chk, sizeBytes: 100 }),
        makeFile({ id: `b-${i}`, checksum: chk, sizeBytes: 100 }),
      );
    }

    const db = createMockDb() as unknown as Database;
    const result = await findDuplicateGroups(ALICE_ID, db);
    expect(result.groups).toHaveLength(65);
    expect(result.duplicateFilesCount).toBe(65);
    expect(result.totalReclaimableBytes).toBe(6500);

    // 1 aggregate GROUP BY query + 2 chunked detail queries (50 + 15)
    expect(mockState.queries).toHaveLength(3);
    expect(mockState.queries[1].params.length).toBeLessThanOrEqual(60);
    expect(mockState.queries[2].params.length).toBeLessThanOrEqual(60);
  });

  it('should match pre-upload candidates by checksum first, then name+size fallback with user isolation', async () => {
    mockState.files = [
      makeFile({
        id: 'alice-chk',
        name: 'renamed.pdf',
        checksum: 'md5-match',
        sizeBytes: 1024,
        storageAccountId: ACC_A,
      }),
      makeFile({
        id: 'alice-name',
        name: 'Report.PDF',
        checksum: 'md5-different',
        sizeBytes: 1024,
        storageAccountId: ACC_B,
      }),
      makeFile({
        id: 'alice-trashed',
        name: 'Report.PDF',
        checksum: 'md5-trashed',
        sizeBytes: 1024,
        status: 'trashed',
      }),
      makeFile({
        id: 'bob-chk',
        userId: BOB_ID,
        name: 'Report.PDF',
        checksum: 'md5-match',
        sizeBytes: 1024,
      }),
    ];

    const db = createMockDb() as unknown as Database;

    const checksumMatches = await checkPotentialDuplicates(
      ALICE_ID,
      { checksum: 'md5-match', name: 'Report.PDF', sizeBytes: 1024 },
      db,
    );
    expect(checksumMatches).toEqual([
      {
        id: 'alice-chk',
        name: 'renamed.pdf',
        storageAccountId: ACC_A,
        storageAccountName: 'Drive A',
        sizeBytes: 1024,
        matchType: 'checksum',
      },
    ]);

    const nameMatches = await checkPotentialDuplicates(
      ALICE_ID,
      { checksum: 'md5-no-hit', name: 'report.pdf', sizeBytes: 1024 },
      db,
    );
    expect(nameMatches).toEqual([
      {
        id: 'alice-name',
        name: 'Report.PDF',
        storageAccountId: ACC_B,
        storageAccountName: 'Drive B',
        sizeBytes: 1024,
        matchType: 'name_size',
      },
    ]);

    const noMatches = await checkPotentialDuplicates(
      ALICE_ID,
      { checksum: 'md5-trashed', name: 'missing.pdf', sizeBytes: 1024 },
      db,
    );
    expect(noMatches).toEqual([]);
  });

  describe('HTTP routes', () => {
    function buildApp() {
      const app = new Hono<HonoAppEnv>();
      registerFileRoutes(app);
      return app;
    }

    it('should serve GET /api/files/duplicates and POST /api/files/check-duplicate before :id routes', async () => {
      mockState.files = [
        makeFile({ id: 'dup-1', name: 'alpha.bin', checksum: 'md5-dup', sizeBytes: 512, storageAccountId: ACC_A }),
        makeFile({ id: 'dup-2', name: 'alpha-copy.bin', checksum: 'md5-dup', sizeBytes: 512, storageAccountId: ACC_B }),
      ];
      const app = buildApp();

      const dupRes = await app.request('/api/files/duplicates');
      expect(dupRes.status).toBe(200);
      const dupJson = (await dupRes.json()) as {
        success: boolean;
        data: { groups: unknown[]; totalReclaimableBytes: number; duplicateFilesCount: number };
      };
      expect(dupJson.success).toBe(true);
      expect(dupJson.data.groups).toHaveLength(1);
      expect(dupJson.data.totalReclaimableBytes).toBe(512);
      expect(dupJson.data.duplicateFilesCount).toBe(1);

      const checkRes = await app.request('/api/files/check-duplicate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checksum: 'md5-dup', sizeBytes: 512 }),
      });
      expect(checkRes.status).toBe(200);
      const checkJson = (await checkRes.json()) as {
        success: boolean;
        data: { matches: Array<{ id: string; matchType: string }> };
      };
      expect(checkJson.success).toBe(true);
      expect(checkJson.data.matches).toHaveLength(2);
      expect(checkJson.data.matches[0].matchType).toBe('checksum');
    });

    it('should reject invalid check-duplicate payloads and unauthenticated requests', async () => {
      const app = buildApp();

      const badRes = await app.request('/api/files/check-duplicate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checksum: 'md5-dup', sizeBytes: -5 }),
      });
      expect(badRes.status).toBe(400);

      mockState.sessionUser = null;
      const unauthDup = await app.request('/api/files/duplicates');
      expect(unauthDup.status).toBe(401);

      const unauthCheck = await app.request('/api/files/check-duplicate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'a.txt', sizeBytes: 10 }),
      });
      expect(unauthCheck.status).toBe(401);
    });
  });
});
