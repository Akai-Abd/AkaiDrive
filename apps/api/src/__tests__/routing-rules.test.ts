import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const mockState = vi.hoisted(() => ({
  selectQueue: [] as Array<unknown[]>,
  selectTables: [] as unknown[],
  insertValues: [] as Array<Record<string, unknown>>,
  updateValues: [] as Array<Record<string, unknown>>,
  deleteCount: 0,
  deleteReturn: [] as Array<{ id: string }>,
  lastOrderSql: '',
  lastWhereSql: '',
  lastWhereParams: [] as unknown[],
  lastLimitArg: undefined as number | undefined,
}));

vi.mock('../db/index.js', async () => {
  const { SQLiteSyncDialect } = await import('drizzle-orm/sqlite-core');
  const { sql } = await import('drizzle-orm');
  const dialect = new SQLiteSyncDialect();

  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      from: vi.fn((table: unknown) => {
        mockState.selectTables.push(table);
        return chain;
      }),
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn((clause?: unknown) => {
        if (clause) {
          try {
            const compiled = dialect.sqlToQuery(clause as Parameters<typeof dialect.sqlToQuery>[0]);
            mockState.lastWhereSql = compiled.sql;
            mockState.lastWhereParams = compiled.params;
          } catch {
            // ignore non-SQL mocks
          }
        }
        return chain;
      }),
      orderBy: vi.fn((...args: unknown[]) => {
        try {
          mockState.lastOrderSql = args
            .map((arg) => dialect.sqlToQuery(sql`${arg}`).sql)
            .join(', ');
        } catch {
          mockState.lastOrderSql = '';
        }
        return chain;
      }),
      groupBy: vi.fn(() => chain),
      limit: vi.fn(async (n: number) => {
        mockState.lastLimitArg = n;
        return rows;
      }),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  const db = {
    select: vi.fn(() => makeChain(mockState.selectQueue.shift() ?? [])),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        const created = {
          id: '44444444-4444-4444-8444-444444444444',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
          ...vals,
        };
        mockState.insertValues.push(created);
        return {
          returning: vi.fn(async () => [created]),
          onConflictDoUpdate: vi.fn(async () => [created]),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([created]).then(resolve),
        };
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => {
        mockState.updateValues.push(vals);
        const updated = {
          id: '44444444-4444-4444-8444-444444444444',
          updatedAt: new Date('2026-01-02T00:00:00Z'),
          ...vals,
        };
        return {
          where: vi.fn(() => ({
            returning: vi.fn(async () => [updated]),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve([updated]).then(resolve),
          })),
        };
      }),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => {
        mockState.deleteCount += 1;
        return {
          returning: vi.fn(async () => mockState.deleteReturn),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve(mockState.deleteReturn).then(resolve),
        };
      }),
    })),
    batch: vi.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
  };

  return {
    getDb: () => db,
    ensureOldestAdmin: vi.fn(async () => undefined),
  };
});

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: vi.fn(async () => ({
    listChanges: vi.fn(async () => ({ nextCursor: 'c2', changes: [] })),
    getQuota: vi.fn(async () => ({
      isKnown: true,
      totalBytes: 1000,
      usedBytes: 100,
      availableBytes: 900,
      source: 'provider',
    })),
  })),
}));

import { buildApp } from '../app.js';
import { getDb } from '../db/index.js';
import { folders, routingRules, storageAccounts } from '../db/schema.js';
import { reserveDestinationAndCreateUpload } from '../services/routing.js';
import { evaluateRoutingRulesPure } from '../services/routing-rules.js';
import { runScheduledSyncs } from '../services/sync.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACC_A_ID = '22222222-2222-4222-8222-222222222221';
const ACC_B_ID = '22222222-2222-4222-8222-222222222222';
const FOLDER_ROOT_ID = '33333333-3333-4333-8333-333333333331';
const FOLDER_CHILD_ID = '33333333-3333-4333-8333-333333333332';
const RULE_1_ID = '44444444-4444-4444-8444-444444444441';
const RULE_2_ID = '44444444-4444-4444-8444-444444444442';

const AUTH_ROW = {
  userId: USER_ID,
  name: 'Tester',
  email: 'tester@example.com',
  role: 'user',
  driveAccessStatus: 'approved',
  driveAccessEmail: 'tester@gmail.com',
  driveAccessRequestedAt: null,
  driveAccessReviewedAt: new Date(),
  routingPolicy: 'most_available',
  minFreeReserveBytes: 0,
  emailVerifiedAt: new Date(),
};

const SESSION_HEADERS = {
  cookie: 'akd_session=test-session-token',
  origin: 'http://localhost:5173',
  'content-type': 'application/json',
};

type RoutingRuleRow = typeof routingRules.$inferSelect;

function makeRule(overrides: Partial<RoutingRuleRow> = {}): RoutingRuleRow {
  return {
    id: RULE_1_ID,
    userId: USER_ID,
    name: 'Rule',
    priority: 100,
    isEnabled: true,
    matchFolderId: null,
    matchMimePrefix: null,
    matchExtension: null,
    minSizeBytes: null,
    maxSizeBytes: null,
    targetAccountId: ACC_A_ID,
    policyOverride: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeAccount(overrides: Partial<typeof storageAccounts.$inferSelect> = {}) {
  return {
    id: ACC_A_ID,
    userId: USER_ID,
    provider: 'google_drive' as const,
    displayName: 'Drive A',
    providerAccountId: 'g-a',
    accountEmail: 'a@example.com',
    configJson: {},
    credentialsEncrypted: 'enc',
    rootFolderId: null,
    isEnabled: true,
    priority: 100,
    status: 'connected' as const,
    lastError: null,
    quotaTotalBytes: 20_000,
    quotaUsedBytes: 10_000,
    quotaAvailableBytes: 10_000,
    quotaUpdatedAt: new Date('2026-01-01T00:00:00Z'),
    syncCursor: 'c1',
    lastSyncedAt: new Date('2026-01-01T00:00:00Z'),
    lowSpaceAlertPct: 90,
    lastAlertedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Conditional routing rules & scheduled sync', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    process.env.MAX_UPLOAD_SIZE = '0';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.selectQueue = [];
    mockState.selectTables = [];
    mockState.insertValues = [];
    mockState.updateValues = [];
    mockState.deleteCount = 0;
    mockState.deleteReturn = [];
    mockState.lastOrderSql = '';
    mockState.lastWhereSql = '';
    mockState.lastWhereParams = [];
    mockState.lastLimitArg = undefined;
  });

  it('should match first enabled rule by priority ASC across MIME prefix, extension, folder, and size bounds', () => {
    const disabledHighPriority = makeRule({
      id: 'disabled-rule',
      priority: 1,
      isEnabled: false,
      matchMimePrefix: 'video/',
      targetAccountId: ACC_B_ID,
    });
    const lowPriority = makeRule({
      id: 'low-priority',
      priority: 50,
      matchMimePrefix: 'video/',
      targetAccountId: ACC_B_ID,
      policyOverride: 'round_robin',
    });
    const exactMatch = makeRule({
      id: RULE_1_ID,
      priority: 10,
      matchFolderId: FOLDER_ROOT_ID,
      matchMimePrefix: 'VIDEO/',
      matchExtension: '.MP4',
      minSizeBytes: 1_000,
      maxSizeBytes: 5_000,
      targetAccountId: ACC_A_ID,
      policyOverride: 'priority',
    });

    // Pass unsorted array; evaluator must sort by priority ASC and skip disabled rule.
    const matched = evaluateRoutingRulesPure(
      [lowPriority, disabledHighPriority, exactMatch],
      {
        folderId: FOLDER_CHILD_ID,
        ancestorFolderIds: [FOLDER_ROOT_ID],
        mimeType: 'video/mp4; codecs="avc1"',
        fileName: 'clip.MP4',
        sizeBytes: 1_000,
      },
    );
    expect(matched).toEqual({
      matchedRuleId: RULE_1_ID,
      targetAccountId: ACC_A_ID,
      policyOverride: 'priority',
    });

    // Size above maxSizeBytes falls through to lowPriority rule
    const fallback = evaluateRoutingRulesPure(
      [lowPriority, disabledHighPriority, exactMatch],
      {
        folderId: FOLDER_CHILD_ID,
        ancestorFolderIds: [FOLDER_ROOT_ID],
        mimeType: 'video/mp4',
        fileName: 'clip.mp4',
        sizeBytes: 5_001,
      },
    );
    expect(fallback).toEqual({
      matchedRuleId: 'low-priority',
      targetAccountId: ACC_B_ID,
      policyOverride: 'round_robin',
    });

    // Non-matching MIME returns empty object
    expect(
      evaluateRoutingRulesPure([lowPriority, exactMatch], {
        folderId: null,
        mimeType: 'image/png',
        fileName: 'photo.png',
        sizeBytes: 1_000,
      }),
    ).toEqual({});
  });

  it('should prefer matched rule targetAccountId and fall back to policyOverride or global policy when unavailable or full', async () => {
    const accA = makeAccount({ id: ACC_A_ID, displayName: 'Drive A', quotaAvailableBytes: 10_000, priority: 20 });
    const accB = makeAccount({ id: ACC_B_ID, displayName: 'Drive B', quotaAvailableBytes: 6_000, priority: 10 });

    // Case 1: matched rule targets Drive B (even though Drive A has more free space)
    mockState.selectQueue = [
      [accA, accB], // storageAccounts
      [], // reservedBytes
      [], // migrationJobs reservedBytes
      [], // routingState
      [makeRule({ id: RULE_1_ID, targetAccountId: ACC_B_ID, policyOverride: null })], // routingRules
      [{ totalReserved: 1_000 }], // post-insert reservation check
    ];
    const picked = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });
    expect(picked.account.id).toBe(ACC_B_ID);

    // Case 2: matched rule targets disabled/full Drive A -> falls back to Drive B using global policy
    mockState.selectQueue = [
      [
        makeAccount({ id: ACC_A_ID, displayName: 'Drive A', isEnabled: false, quotaAvailableBytes: 10_000 }),
        accB,
      ],
      [],
      [], // migrationJobs reservedBytes
      [],
      [makeRule({ id: RULE_1_ID, targetAccountId: ACC_A_ID, policyOverride: null })],
      [{ totalReserved: 1_000 }],
    ];
    const fallbackDisabled = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });
    expect(fallbackDisabled.account.id).toBe(ACC_B_ID);

    // Case 3: matched rule targets full Drive A + policyOverride: 'priority' -> picks lowest priority Drive B
    mockState.selectQueue = [
      [
        makeAccount({ id: ACC_A_ID, displayName: 'Drive A', quotaAvailableBytes: 500, priority: 1 }),
        makeAccount({ id: ACC_B_ID, displayName: 'Drive B', quotaAvailableBytes: 6_000, priority: 5 }),
      ],
      [],
      [], // migrationJobs reservedBytes
      [],
      [makeRule({ id: RULE_1_ID, targetAccountId: ACC_A_ID, policyOverride: 'priority' })],
      [{ totalReserved: 1_000 }],
    ];
    const fallbackFull = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });
    expect(fallbackFull.account.id).toBe(ACC_B_ID);

    // Case 4: manualAccountId bypasses routingRules entirely
    mockState.selectTables = [];
    mockState.selectQueue = [
      [accA, accB],
      [],
      [], // migrationJobs reservedBytes
      [],
      [{ totalReserved: 1_000 }],
    ];
    const manual = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
      manualAccountId: ACC_A_ID,
    });
    expect(manual.account.id).toBe(ACC_A_ID);
    expect(mockState.selectTables).not.toContain(routingRules);
  });

  it('should walk ancestor folders when evaluating folder-scoped routing rules', async () => {
    const accA = makeAccount({ id: ACC_A_ID, displayName: 'Drive A', quotaAvailableBytes: 10_000 });
    const accB = makeAccount({ id: ACC_B_ID, displayName: 'Drive B', quotaAvailableBytes: 5_000 });

    mockState.selectTables = [];
    mockState.selectQueue = [
      [accA, accB], // storageAccounts
      [], // reservedBytes
      [], // migrationJobs reservedBytes
      [], // routingState
      [makeRule({ id: RULE_1_ID, matchFolderId: FOLDER_ROOT_ID, targetAccountId: ACC_B_ID })], // routingRules
      [
        { id: FOLDER_ROOT_ID, parentId: null },
        { id: FOLDER_CHILD_ID, parentId: FOLDER_ROOT_ID },
      ], // active folders
      [{ totalReserved: 1_000 }], // post-insert check
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: FOLDER_CHILD_ID,
      fileName: 'nested.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });

    expect(res.account.id).toBe(ACC_B_ID);
    expect(mockState.selectTables).toContain(folders);
  });

  it('should fall back gracefully on post-insert oversubscription of preferred targetAccountId', async () => {
    const accA = makeAccount({ id: ACC_A_ID, displayName: 'Drive A', quotaAvailableBytes: 1_000 });
    const accB = makeAccount({ id: ACC_B_ID, displayName: 'Drive B', quotaAvailableBytes: 5_000 });

    mockState.selectQueue = [
      [accA, accB], // storageAccounts
      [], // reservedBytes
      [], // migrationJobs reservedBytes
      [], // routingState
      [makeRule({ id: RULE_1_ID, targetAccountId: ACC_A_ID, policyOverride: null })], // routingRules
      [{ totalReserved: 1_500 }], // accA oversubscribed!
      [{ totalReserved: 800 }], // accB fits!
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'race.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 800,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });

    expect(res.account.id).toBe(ACC_B_ID);
    expect(mockState.deleteCount).toBe(1);
  });

  it('should skip syncing/disconnected/auth_expired accounts in runScheduledSyncs and use SQLite NULLS FIRST ordering', async () => {
    const db = getDb();

    // Case 1: query compiles with SQLite NULLS FIRST pattern and connected/enabled filters
    mockState.selectQueue = [[]];
    const emptyRes = await runScheduledSyncs(undefined, undefined, db);
    expect(emptyRes).toEqual({ synced: 0, skipped: 0, failed: 0 });
    expect(mockState.lastLimitArg).toBe(1);
    expect(mockState.lastOrderSql).toContain('IS NOT NULL');
    expect(mockState.lastWhereSql).toContain('"storage_accounts"."is_enabled" = ?');
    expect(mockState.lastWhereSql).toContain('"storage_accounts"."status" = ?');
    expect(mockState.lastWhereParams).toContain('connected');

    // Case 2: defensive skip if mock/non-filtered rows include syncing/disconnected/auth_expired/disabled
    mockState.selectQueue = [
      [
        makeAccount({ id: 'acc-syncing', status: 'syncing' }),
        makeAccount({ id: 'acc-disconnected', status: 'disconnected' }),
        makeAccount({ id: 'acc-expired', status: 'auth_expired' }),
        makeAccount({ id: 'acc-disabled', status: 'disabled', isEnabled: false }),
      ],
    ];
    const skippedRes = await runScheduledSyncs(5, 60 * 60 * 1000, db);
    expect(skippedRes).toEqual({ synced: 0, skipped: 4, failed: 0 });

    // Case 3: connected account syncs cleanly and increments synced count
    mockState.selectQueue = [
      [makeAccount({ id: ACC_A_ID, status: 'connected', isEnabled: true, lastSyncedAt: null })],
      [makeAccount({ id: ACC_A_ID, status: 'connected', isEnabled: true, lastSyncedAt: null })], // syncStorageAccount lookup
      [], // getRecycleRetentionDays
      [], // existing files
    ];
    const syncedRes = await runScheduledSyncs(1, 60 * 60 * 1000, db);
    expect(syncedRes).toEqual({ synced: 1, skipped: 0, failed: 0 });
  });

  it('should enforce auth, ownership, normalization, and validation on /api/routing-rules CRUD', async () => {
    const app = buildApp();

    // Unauthenticated rejected
    const unauthRes = await app.request('/api/routing-rules');
    expect(unauthRes.status).toBe(401);

    // GET returns user's rules
    const existingRule = makeRule({ id: RULE_1_ID, name: 'Videos' });
    mockState.selectQueue = [[AUTH_ROW], [existingRule]];
    const listRes = await app.request('/api/routing-rules', { headers: SESSION_HEADERS });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { success: boolean; data: RoutingRuleRow[] };
    expect(listBody.data).toHaveLength(1);

    // POST rejects missing both targetAccountId and policyOverride
    mockState.selectQueue = [[AUTH_ROW]];
    const missingTargetRes = await app.request('/api/routing-rules', {
      method: 'POST',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ name: 'Bad Rule' }),
    });
    expect(missingTargetRes.status).toBe(400);

    // POST rejects minSizeBytes > maxSizeBytes
    mockState.selectQueue = [[AUTH_ROW]];
    const badRangeRes = await app.request('/api/routing-rules', {
      method: 'POST',
      headers: SESSION_HEADERS,
      body: JSON.stringify({
        name: 'Bad Range',
        minSizeBytes: 500,
        maxSizeBytes: 100,
        policyOverride: 'priority',
      }),
    });
    expect(badRangeRes.status).toBe(400);

    // POST rejects non-existent or foreign matchFolderId with 404
    mockState.selectQueue = [[AUTH_ROW], []];
    const badFolderRes = await app.request('/api/routing-rules', {
      method: 'POST',
      headers: SESSION_HEADERS,
      body: JSON.stringify({
        name: 'Bad Folder',
        matchFolderId: FOLDER_ROOT_ID,
        policyOverride: 'priority',
      }),
    });
    expect(badFolderRes.status).toBe(404);

    // POST rejects non-existent or foreign targetAccountId with 404
    mockState.selectQueue = [[AUTH_ROW], []];
    const badAccountRes = await app.request('/api/routing-rules', {
      method: 'POST',
      headers: SESSION_HEADERS,
      body: JSON.stringify({
        name: 'Bad Account',
        targetAccountId: ACC_A_ID,
      }),
    });
    expect(badAccountRes.status).toBe(404);

    // POST normalizes matchExtension and matchMimePrefix and returns 201
    mockState.selectQueue = [
      [AUTH_ROW],
      [{ id: FOLDER_ROOT_ID }], // folder check
      [{ id: ACC_A_ID }], // account check
    ];
    const createRes = await app.request('/api/routing-rules', {
      method: 'POST',
      headers: SESSION_HEADERS,
      body: JSON.stringify({
        name: '  Videos Rule  ',
        priority: 10,
        matchFolderId: FOLDER_ROOT_ID,
        matchMimePrefix: '  VIDEO/  ',
        matchExtension: '..MP4',
        minSizeBytes: 100,
        maxSizeBytes: 1000,
        targetAccountId: ACC_A_ID,
      }),
    });
    expect(createRes.status).toBe(201);
    expect(mockState.insertValues.at(-1)).toMatchObject({
      userId: USER_ID,
      name: 'Videos Rule',
      priority: 10,
      matchFolderId: FOLDER_ROOT_ID,
      matchMimePrefix: 'video/',
      matchExtension: 'mp4',
      minSizeBytes: 100,
      maxSizeBytes: 1000,
      targetAccountId: ACC_A_ID,
      policyOverride: null,
    });

    // PATCH validates merged minSizeBytes <= maxSizeBytes
    mockState.selectQueue = [[AUTH_ROW], [makeRule({ id: RULE_1_ID, minSizeBytes: 100, maxSizeBytes: 1000 })]];
    const patchBadRange = await app.request(`/api/routing-rules/${RULE_1_ID}`, {
      method: 'PATCH',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ minSizeBytes: 2000 }),
    });
    expect(patchBadRange.status).toBe(400);

    // PATCH rejects clearing both targetAccountId and policyOverride
    mockState.selectQueue = [[AUTH_ROW], [makeRule({ id: RULE_1_ID, targetAccountId: ACC_A_ID, policyOverride: null })]];
    const patchNoAction = await app.request(`/api/routing-rules/${RULE_1_ID}`, {
      method: 'PATCH',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ targetAccountId: null }),
    });
    expect(patchNoAction.status).toBe(400);

    // PATCH updates valid fields
    mockState.selectQueue = [[AUTH_ROW], [makeRule({ id: RULE_2_ID, targetAccountId: ACC_A_ID })]];
    const patchOk = await app.request(`/api/routing-rules/${RULE_2_ID}`, {
      method: 'PATCH',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ isEnabled: false, matchExtension: '.MOV' }),
    });
    expect(patchOk.status).toBe(200);
    expect(mockState.updateValues.at(-1)).toMatchObject({
      isEnabled: false,
      matchExtension: 'mov',
    });

    // DELETE 404 when rule not found, 200 when deleted
    mockState.deleteReturn = [];
    mockState.selectQueue = [[AUTH_ROW]];
    const del404 = await app.request(`/api/routing-rules/${RULE_1_ID}`, {
      method: 'DELETE',
      headers: SESSION_HEADERS,
    });
    expect(del404.status).toBe(404);

    mockState.deleteReturn = [{ id: RULE_1_ID }];
    mockState.selectQueue = [[AUTH_ROW]];
    const delOk = await app.request(`/api/routing-rules/${RULE_1_ID}`, {
      method: 'DELETE',
      headers: SESSION_HEADERS,
    });
    expect(delOk.status).toBe(200);
  });
});
