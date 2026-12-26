import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const testState = vi.hoisted(() => ({
  selectQueue: [] as Array<unknown[]>,
  updates: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<Record<string, unknown>>,
  deletes: [] as Array<unknown>,
  claimReturnsEmpty: false,
  batchShouldThrow: false,
  onConflictDoNothingCalls: 0,
  adapter: {
    initUpload: vi.fn(),
    uploadChunk: vi.fn(),
    completeUpload: vi.fn(),
    abortUpload: vi.fn(),
    download: vi.fn(),
    delete: vi.fn(),
    rename: vi.fn(),
    copy: vi.fn(),
    getMetadata: vi.fn(),
    getQuota: vi.fn(),
    listChanges: vi.fn(),
    testConnection: vi.fn(),
  },
}));

vi.mock('../db/index.js', () => {
  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      from: vi.fn(() => chain),
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      groupBy: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      offset: vi.fn(() => chain),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  const db = {
    select: vi.fn(() => makeChain(testState.selectQueue.shift() ?? [])),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        const row = {
          id: `id-${testState.inserts.length + 1}`,
          status: 'active',
          ...vals,
        };
        testState.inserts.push(row);
        return {
          returning: vi.fn(async () => [row]),
          onConflictDoUpdate: vi.fn(async () => [row]),
          onConflictDoNothing: vi.fn(() => {
            testState.onConflictDoNothingCalls += 1;
            return {
              returning: vi.fn(async () => [row]),
              then: (resolve: (v: unknown[]) => void) => Promise.resolve([row]).then(resolve),
            };
          }),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([row]).then(resolve),
        };
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => {
        testState.updates.push(vals);
        return {
          where: vi.fn(() => ({
            returning: vi.fn(async () =>
              testState.claimReturnsEmpty
                ? []
                : [
                    {
                      id: 'id-1',
                      userId: '11111111-1111-4111-8111-111111111111',
                      folderId: null,
                      storageAccountId: '11111111-1111-4111-8111-111111111112',
                      fileName: 'hello.txt',
                      mimeType: 'text/plain',
                      expectedSizeBytes: 5,
                      uploadedBytes: 0,
                      reservedBytes: 5,
                      providerUploadId: 'https://drive.example/session',
                      ...vals,
                    },
                  ],
            ),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
          })),
        };
      }),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => {
        testState.deletes.push(true);
        return {
          returning: vi.fn(async () => []),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
        };
      }),
    })),
    batch: vi.fn(async (queries: Promise<unknown>[]) => {
      if (testState.batchShouldThrow) {
        throw new Error('D1 batch failed');
      }
      return Promise.all(queries);
    }),
  };

  return {
    getDb: () => db,
    ensureOldestAdmin: vi.fn(async () => undefined),
  };
});

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: async () => testState.adapter,
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

import { buildApp } from '../app.js';
import { files, storageAccounts } from '../db/schema.js';
import { checkCsrfOrigin } from '../middleware/auth.js';
import { reserveDestinationAndCreateUpload } from '../services/routing.js';
import { syncStorageAccount, resolveConflict } from '../services/sync.js';
import { refundAccountQuotas } from '../services/uploads.js';
import type { AppContext } from '../types/hono.js';

describe('Audit fixes verification', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'https://cloudex.eu.cc';
    process.env.API_URL = 'https://cloudex.eu.cc';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    testState.selectQueue = [];
    testState.updates = [];
    testState.inserts = [];
    testState.deletes = [];
    testState.claimReturnsEmpty = false;
    testState.batchShouldThrow = false;
    testState.onConflictDoNothingCalls = 0;
    Object.values(testState.adapter).forEach((fn) => fn.mockReset());
  });

  it('should allow localhost request origin in checkCsrfOrigin when request URL is localhost', () => {
    const ctx = {
      req: {
        method: 'POST',
        url: 'http://localhost:5173/api/folders',
        header: (name: string) =>
          name.toLowerCase() === 'origin' ? 'http://localhost:5173' : undefined,
      },
    } as unknown as AppContext;
    expect(checkCsrfOrigin(ctx)).toBe(true);

    const crossSiteCtx = {
      req: {
        method: 'POST',
        url: 'http://localhost:5173/api/folders',
        header: (name: string) =>
          name.toLowerCase() === 'origin' ? 'https://evil.example' : undefined,
      },
    } as unknown as AppContext;
    expect(checkCsrfOrigin(crossSiteCtx)).toBe(false);
  });

  it('should retry destination selection if concurrent upload oversubscribes chosen Drive', async () => {
    const now = new Date();
    const accA = {
      id: 'acc-a',
      provider: 'google_drive',
      displayName: 'Drive A',
      isEnabled: true,
      status: 'connected',
      priority: 10,
      quotaAvailableBytes: 1000,
      createdAt: now,
    };
    const accB = {
      id: 'acc-b',
      provider: 'google_drive',
      displayName: 'Drive B',
      isEnabled: true,
      status: 'connected',
      priority: 20,
      quotaAvailableBytes: 900,
      createdAt: now,
    };

    testState.selectQueue = [
      [accA, accB], // storageAccounts
      [], // reservedBytes initial sum
      [], // migrationJobs reservedBytes
      [], // routingState
      [], // routingRules
      [{ totalReserved: 1600 }], // post-insert check on acc-a -> oversubscribed!
      [{ totalReserved: 600 }], // post-insert check on acc-b -> fits!
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: 'user-1',
      folderId: null,
      fileName: 'big.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 600,
      policy: 'most_available',
      minFreeReserveBytes: 0,
    });

    expect(res.account.id).toBe('acc-b');
    expect(testState.deletes).toHaveLength(1);
  });

  it('should batch Drive sync inserts and mark local/remote conflicts', async () => {
    const lastSync = new Date('2026-01-01T00:00:00Z');
    testState.selectQueue = [
      [
        {
          id: 'acc-1',
          userId: 'user-1',
          provider: 'google_drive',
          isEnabled: true,
          status: 'connected',
          syncCursor: 'cursor-1',
          lastSyncedAt: lastSync,
        },
      ],
      [], // getRecycleRetentionDays
      [
        {
          id: 'file-existing',
          storageAccountId: 'acc-1',
          providerFileId: 'drive-existing',
          name: 'local-edit.txt',
          sizeBytes: 100,
          checksum: 'aaa',
          status: 'active',
          updatedAt: new Date('2026-01-02T00:00:00Z'), // modified after lastSync
        },
      ],
    ];

    testState.adapter.listChanges.mockResolvedValue({
      nextCursor: 'cursor-2',
      changes: [
        {
          providerFileId: 'drive-new',
          removed: false,
          file: {
            providerFileId: 'drive-new',
            name: 'added-on-drive.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
          },
        },
        {
          providerFileId: 'drive-existing',
          removed: false,
          file: {
            providerFileId: 'drive-existing',
            name: 'remote-edit.txt',
            mimeType: 'text/plain',
            sizeBytes: 150,
            checksum: 'bbb',
          },
        },
      ],
    });
    testState.adapter.getQuota.mockResolvedValue({
      isKnown: true,
      totalBytes: 10_000,
      usedBytes: 2_000,
      availableBytes: 8_000,
      source: 'provider',
    });

    const job = await syncStorageAccount('acc-1', 'user-1');

    expect(job.status).toBe('completed');
    expect(job.changesCount).toBe(2);
    expect(testState.inserts.some((r) => r.providerFileId === 'drive-new')).toBe(true);
    expect(testState.updates.some((u) => u.status === 'conflict')).toBe(true);
  });

  it('should support API-key multipart uploads via POST /api/v1/uploads', async () => {
    const app = buildApp();
    const acc = {
      id: '11111111-1111-4111-8111-111111111112',
      provider: 'google_drive',
      displayName: 'Drive A',
      isEnabled: true,
      status: 'connected',
      priority: 10,
      quotaAvailableBytes: 100_000,
      createdAt: new Date(),
    };

    testState.selectQueue = [
      [
        {
          apiKeyId: 'key-1',
          userId: '11111111-1111-4111-8111-111111111111',
          name: 'Dev',
          email: 'dev@example.com',
          role: 'user',
          driveAccessStatus: 'approved',
          driveAccessEmail: null,
          driveAccessRequestedAt: null,
          driveAccessReviewedAt: null,
          routingPolicy: 'most_available',
          minFreeReserveBytes: 0,
          emailVerifiedAt: new Date(),
        },
      ], // requireApiKey
      [acc], // routing storageAccounts
      [], // routing reservedBytes
      [], // migrationJobs reservedBytes
      [], // routingState
      [], // routingRules
      [{ totalReserved: 5 }], // routing post-insert check
      [
        {
          id: 'id-1',
          userId: '11111111-1111-4111-8111-111111111111',
          folderId: null,
          storageAccountId: acc.id,
          fileName: 'hello.txt',
          mimeType: 'text/plain',
          expectedSizeBytes: 5,
          uploadedBytes: 0,
          reservedBytes: 5,
          providerUploadId: 'https://drive.example/session',
          status: 'queued',
        },
      ], // processUploadStream existing upload
      [acc], // processUploadStream account
      [{ id: 'id-1', fileId: null }], // finalizeUploadRecord current
      [], // finalizeUploadRecord existingByProvider
    ];

    testState.adapter.initUpload.mockResolvedValue({
      providerUploadId: 'https://drive.example/session',
    });
    testState.adapter.uploadChunk.mockResolvedValue({
      completedProviderFile: {
        providerFileId: 'drive-file-99',
        name: 'hello.txt',
        mimeType: 'text/plain',
        sizeBytes: 5,
      },
    });

    const form = new FormData();
    form.append('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }));

    const res = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads', {
        method: 'POST',
        headers: { Authorization: 'Bearer akd_live_testsecret123456' },
        body: form,
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { success: boolean; data: { name: string; size: number } };
    expect(body.success).toBe(true);
    expect(body.data.name).toBe('hello.txt');
    expect(body.data.size).toBe(5);
  });

  it('should expose shared-folder collaborator uploads in GET /api/files and allow missing-file permanent delete', async () => {
    const app = buildApp();
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const sharedFolderId = '22222222-2222-4222-8222-222222222222';
    const fileId = '33333333-3333-4333-8333-333333333333';
    const accountId = '44444444-4444-4444-8444-444444444444';

    const sessionRow = {
      userId: ownerId,
      name: 'Owner',
      email: 'owner@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };

    testState.selectQueue = [
      [sessionRow], // requireSession
      [{ id: sharedFolderId, userId: ownerId, parentId: null, deletedAt: null }], // getUserAccessForFolder
      [
        {
          id: fileId,
          folderId: sharedFolderId,
          storageAccountId: accountId,
          storageAccountName: 'Collab Drive',
          provider: 'google_drive',
          name: 'from-editor.pdf',
          mimeType: 'application/pdf',
          extension: 'pdf',
          sizeBytes: 500,
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ], // files list
      [{ count: 1 }], // count
      [], // child folders
    ];

    const listRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/files?folderId=${sharedFolderId}`, {
        headers: { cookie: 'akd_session=tok' },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: { files: Array<{ name: string }> } };
    expect(listBody.data.files).toHaveLength(1);
    expect(listBody.data.files[0].name).toBe('from-editor.pdf');

    testState.selectQueue = [
      [sessionRow], // requireSession
      [
        {
          id: fileId,
          userId: ownerId,
          storageAccountId: accountId,
          providerFileId: 'drive-missing',
          name: 'gone.pdf',
          sizeBytes: 1200,
          status: 'missing',
        },
      ], // existing file
      [{ id: accountId, status: 'auth_expired' }], // storageAccount
    ];

    const delRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/files/${fileId}/permanent`, {
        method: 'DELETE',
        headers: {
          cookie: 'akd_session=tok',
          origin: 'https://cloudex.eu.cc',
        },
      }),
    );
    expect(delRes.status).toBe(200);
    expect(testState.adapter.delete).not.toHaveBeenCalled();

    // Verify refundAccountQuotas batches quota restoration when non-missing files are purged
    await refundAccountQuotas(
      (await import('../db/index.js')).getDb(),
      [{ storageAccountId: accountId, sizeBytes: 1200 }],
    );
    expect(testState.updates.length).toBeGreaterThan(0);
    expect(files).toBeDefined();
    expect(storageAccounts).toBeDefined();
  });

  it('should copy the remote file on Drive when resolving a conflict with save_both', async () => {
    const fileId = '33333333-3333-4333-8333-333333333333';
    const userId = '11111111-1111-4111-8111-111111111111';
    const accountId = '44444444-4444-4444-8444-444444444444';

    testState.adapter.copy.mockResolvedValue({
      providerFileId: 'drive-copy-id',
      name: 'notes (provider copy).txt',
      mimeType: 'text/plain',
      sizeBytes: 120,
      checksum: 'md5-copy',
      modifiedAt: new Date(),
    });

    testState.selectQueue = [
      [
        {
          id: fileId,
          userId,
          folderId: null,
          storageAccountId: accountId,
          providerFileId: 'drive-orig-id',
          name: 'notes.txt',
          mimeType: 'text/plain',
          extension: 'txt',
          sizeBytes: 100,
          checksum: 'md5-orig',
          status: 'conflict',
          conflictDataJson: {
            providerName: 'notes.txt',
            providerSizeBytes: 120,
            providerChecksum: 'md5-copy',
          },
        },
      ],
      [{ id: accountId, provider: 'google_drive', status: 'connected' }],
    ];

    await resolveConflict(fileId, userId, 'save_both');
    expect(testState.adapter.copy).toHaveBeenCalledWith('drive-orig-id', 'notes (provider copy).txt');
    expect(testState.inserts).toHaveLength(1);
    expect(testState.inserts[0].providerFileId).toBe('drive-copy-id');
    expect(testState.updates.some((u) => 'quotaUsedBytes' in u)).toBe(true);
  });

  it('should reject concurrent save_both when conflict row was already claimed', async () => {
    testState.claimReturnsEmpty = true;
    testState.selectQueue = [
      [
        {
          id: '33333333-3333-4333-8333-333333333333',
          userId: '11111111-1111-4111-8111-111111111111',
          storageAccountId: '44444444-4444-4444-8444-444444444444',
          providerFileId: 'drive-orig-id',
          name: 'notes.txt',
          status: 'conflict',
          conflictDataJson: { providerName: 'notes.txt' },
        },
      ],
      [{ id: '44444444-4444-4444-8444-444444444444', provider: 'google_drive', status: 'connected' }],
    ];

    await expect(
      resolveConflict('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'save_both'),
    ).rejects.toThrow(/already being resolved/i);
    expect(testState.adapter.copy).not.toHaveBeenCalled();
  });

  it('should roll back conflict status and delete copied Drive file if save_both batch fails', async () => {
    testState.batchShouldThrow = true;
    testState.adapter.copy.mockResolvedValue({
      providerFileId: 'drive-orphan-copy',
      name: 'notes (provider copy).txt',
      mimeType: 'text/plain',
      sizeBytes: 120,
      modifiedAt: new Date(),
    });
    testState.adapter.delete.mockResolvedValue(undefined);
    testState.selectQueue = [
      [
        {
          id: '33333333-3333-4333-8333-333333333333',
          userId: '11111111-1111-4111-8111-111111111111',
          storageAccountId: '44444444-4444-4444-8444-444444444444',
          providerFileId: 'drive-orig-id',
          name: 'notes.txt',
          mimeType: 'text/plain',
          sizeBytes: 100,
          status: 'conflict',
          conflictDataJson: { providerName: 'notes.txt', providerSizeBytes: 120 },
        },
      ],
      [{ id: '44444444-4444-4444-8444-444444444444', provider: 'google_drive', status: 'connected' }],
    ];

    await expect(
      resolveConflict('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'save_both'),
    ).rejects.toThrow('D1 batch failed');
    expect(testState.adapter.delete).toHaveBeenCalledWith('drive-orphan-copy');
    expect(testState.updates.some((u) => u.status === 'conflict')).toBe(true);
  });

  it('should block moving a file to a folder owned by a different user or null by non-owner', async () => {
    const app = buildApp();
    const aliceId = '11111111-1111-4111-8111-111111111111';
    const bobId = '22222222-2222-4222-8222-222222222222';
    const fileId = '33333333-3333-4333-8333-333333333333';
    const bobFolderId = '44444444-4444-4444-8444-444444444444';
    const aliceFolderId = '55555555-5555-4555-8555-555555555555';

    const bobSession = {
      userId: bobId,
      name: 'Bob',
      email: 'bob@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };

    testState.selectQueue = [
      [bobSession], // requireSession
      [{ id: fileId, userId: aliceId, folderId: aliceFolderId, name: 'secret.txt', status: 'active' }], // getUserAccessForFile: file
      [{ id: 'perm-1', fileId, folderId: null, granteeUserId: bobId, role: 'editor', allowDownload: true, allowDelete: false }], // direct editor perm
      [{ id: bobFolderId, userId: bobId, parentId: null, deletedAt: null }], // getUserAccessForFolder: Bob's own folder
    ];

    const moveRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/files/${fileId}`, {
        method: 'PATCH',
        headers: {
          cookie: 'akd_session=tok',
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ folderId: bobFolderId }),
      }),
    );
    expect(moveRes.status).toBe(403);

    testState.selectQueue = [
      [bobSession],
      [{ id: fileId, userId: aliceId, folderId: aliceFolderId, name: 'secret.txt', status: 'active' }],
      [{ id: 'perm-1', fileId, folderId: null, granteeUserId: bobId, role: 'editor', allowDownload: true, allowDelete: false }],
    ];

    const rootRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/files/${fileId}`, {
        method: 'PATCH',
        headers: {
          cookie: 'akd_session=tok',
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ folderId: null }),
      }),
    );
    expect(rootRes.status).toBe(403);
  });

  it('should reject moving a folder into a missing or unowned parentId', async () => {
    const app = buildApp();
    const userId = '11111111-1111-4111-8111-111111111111';
    const folderId = '22222222-2222-4222-8222-222222222222';
    const foreignParentId = '99999999-9999-4999-8999-999999999999';

    testState.selectQueue = [
      [
        {
          userId,
          name: 'Owner',
          email: 'owner@example.com',
          role: 'user',
          driveAccessStatus: 'approved',
          driveAccessEmail: null,
          driveAccessRequestedAt: null,
          driveAccessReviewedAt: null,
          routingPolicy: 'most_available',
          minFreeReserveBytes: 0,
          emailVerifiedAt: new Date(),
        },
      ],
      [{ id: folderId, userId, parentId: null, name: 'Mine', deletedAt: null }], // existing folder
      [], // parent lookup misses
    ];

    const res = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/folders/${folderId}`, {
        method: 'PATCH',
        headers: {
          cookie: 'akd_session=tok',
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ parentId: foreignParentId }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it('should reject starting a sync when account is already syncing or disconnected', async () => {
    testState.selectQueue = [
      [
        {
          id: 'acc-1',
          userId: 'user-1',
          provider: 'google_drive',
          isEnabled: true,
          status: 'syncing',
          syncCursor: 'cursor-1',
        },
      ],
    ];
    await expect(syncStorageAccount('acc-1', 'user-1')).rejects.toThrow(/already in progress|disconnected/i);

    testState.selectQueue = [
      [
        {
          id: 'acc-1',
          userId: 'user-1',
          provider: 'google_drive',
          isEnabled: false,
          status: 'disconnected',
          syncCursor: null,
        },
      ],
    ];
    await expect(syncStorageAccount('acc-1', 'user-1')).rejects.toThrow(/already in progress|disconnected/i);
  });

  it('should reclaim a stale syncing lock and use onConflictDoNothing for synced inserts', async () => {
    const staleDate = new Date(Date.now() - 15 * 60 * 1000);
    testState.adapter.listChanges.mockResolvedValue({
      nextCursor: 'cursor-2',
      changes: [
        {
          providerFileId: 'drive-new-1',
          removed: false,
          file: {
            providerFileId: 'drive-new-1',
            name: 'fresh.txt',
            mimeType: 'text/plain',
            sizeBytes: 50,
            trashed: false,
          },
        },
      ],
    });
    testState.adapter.getQuota.mockResolvedValue({
      isKnown: true,
      totalBytes: 1000,
      usedBytes: 50,
      availableBytes: 950,
      source: 'provider',
    });
    testState.selectQueue = [
      [
        {
          id: 'acc-1',
          userId: 'user-1',
          provider: 'google_drive',
          isEnabled: true,
          status: 'syncing',
          syncCursor: 'cursor-1',
          lastSyncedAt: staleDate,
          updatedAt: staleDate,
        },
      ],
      [], // recycle_retention_days setting
      [], // existing files
    ];

    const job = await syncStorageAccount('acc-1', 'user-1');
    expect(job.status).toBe('completed');
    expect(testState.onConflictDoNothingCalls).toBe(1);
  });

  it('should only advance round_robin cursor after oversubscription check passes', async () => {
    const now = new Date();
    const accA = {
      id: 'acc-a',
      provider: 'google_drive',
      displayName: 'Drive A',
      isEnabled: true,
      status: 'connected',
      priority: 10,
      quotaAvailableBytes: 1000,
      createdAt: new Date(now.getTime() - 1000),
    };
    const accB = {
      id: 'acc-b',
      provider: 'google_drive',
      displayName: 'Drive B',
      isEnabled: true,
      status: 'connected',
      priority: 20,
      quotaAvailableBytes: 1000,
      createdAt: now,
    };

    testState.selectQueue = [
      [accA, accB], // storageAccounts
      [], // reservedBytes initial sum
      [], // migrationJobs reservedBytes
      [], // routingState (none -> picks acc-a first)
      [], // routingRules
      [{ totalReserved: 1500 }], // acc-a oversubscribed!
      [{ totalReserved: 600 }], // acc-b fits!
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: 'user-1',
      folderId: null,
      fileName: 'rr.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 600,
      policy: 'round_robin',
      minFreeReserveBytes: 0,
    });

    expect(res.account.id).toBe('acc-b');
    const cursorUpdates = testState.inserts.filter((row) => 'lastRoundRobinAccountId' in row);
    expect(cursorUpdates).toHaveLength(1);
    expect(cursorUpdates[0].lastRoundRobinAccountId).toBe('acc-b');
  });

  it('should detach collaborator files instead of trashing them when owner deletes a folder', async () => {
    const app = buildApp();
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const folderId = '22222222-2222-4222-8222-222222222222';

    testState.selectQueue = [
      [
        {
          userId: ownerId,
          name: 'Owner',
          email: 'owner@example.com',
          role: 'user',
          driveAccessStatus: 'approved',
          driveAccessEmail: null,
          driveAccessRequestedAt: null,
          driveAccessReviewedAt: null,
          routingPolicy: 'most_available',
          minFreeReserveBytes: 0,
          emailVerifiedAt: new Date(),
        },
      ],
      [{ id: folderId, userId: ownerId, parentId: null, name: 'Shared', deletedAt: null }], // target folder
      [{ id: folderId, parentId: null }], // getDescendantFolderIds
      [], // activeInFolders (filtered to owner only -> excludes collaborator file)
      [], // recycle_retention_days setting
    ];

    const res = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/folders/${folderId}`, {
        method: 'DELETE',
        headers: {
          cookie: 'akd_session=tok',
          origin: 'https://cloudex.eu.cc',
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(testState.updates.some((u) => 'folderId' in u && u.folderId === null)).toBe(true);
  });
});
