import { type SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const sqliteDialect = new SQLiteSyncDialect();

const mockState = vi.hoisted(() => ({
  staleUploads: [] as Array<Record<string, unknown>>,
  accountRow: { id: 'acc-1', provider: 'google_drive', userId: 'user-1' } as Record<string, unknown> | null,
  existingFileId: null as string | null,
  existingByProvider: null as Record<string, unknown> | null,
  refetchedByProvider: null as Record<string, unknown> | null,
  insertedFiles: [] as Array<Record<string, unknown>>,
  uploadUpdates: [] as Array<Record<string, unknown>>,
  accountQuotaUpdates: [] as Array<Record<string, unknown>>,
  lastChanges: 0,
  onConflictDoNothingCalled: false,
  simulateInsertConflict: false,
  dedupResult: null as { upload: Record<string, unknown>; account: Record<string, unknown>; deduplicated: boolean } | null,
  adapter: {
    initUpload: vi.fn(),
    abortUpload: vi.fn(),
    findUploadFile: vi.fn(),
  },
}));

vi.mock('../db/index.js', () => {
  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      limit: vi.fn(async () => rows),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  let selectIdx = 0;
  const db = {
    select: vi.fn(() => {
      const idx = selectIdx++;
      if (idx === 0) return makeChain(mockState.staleUploads);
      if (idx === 1) return makeChain(mockState.accountRow ? [mockState.accountRow] : []);
      if (idx === 2) {
        if (mockState.refetchedByProvider) return makeChain([mockState.refetchedByProvider]);
        return makeChain(
          mockState.existingFileId
            ? [{ id: 'up-1', fileId: mockState.existingFileId }]
            : [{ id: 'up-1', fileId: null }],
        );
      }
      if (idx === 3) return makeChain(mockState.existingByProvider ? [mockState.existingByProvider] : []);
      return makeChain(mockState.refetchedByProvider ? [mockState.refetchedByProvider] : []);
    }),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        const execInsert = () => {
          if (mockState.simulateInsertConflict) {
            mockState.lastChanges = 0;
            return [];
          }
          const row = { id: 'file-1', ...vals };
          mockState.insertedFiles.push(row);
          mockState.lastChanges = 1;
          return [row];
        };
        return {
          returning: vi.fn(async () => execInsert()),
          onConflictDoNothing: vi.fn(() => {
            mockState.onConflictDoNothingCalled = true;
            return {
              returning: vi.fn(async () => execInsert()),
            };
          }),
        };
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn((whereClause?: SQL) => {
          const runUpdate = () => {
            if ('quotaUsedBytes' in vals) {
              const sqlText = whereClause ? sqliteDialect.sqlToQuery(whereClause).sql : '';
              const requiresChanges = sqlText.includes('changes() > 0');
              if (!requiresChanges || mockState.lastChanges > 0) {
                mockState.accountQuotaUpdates.push(vals);
              }
            } else {
              mockState.uploadUpdates.push(vals);
            }
            return [{ id: 'up-1' }];
          };
          return {
            returning: vi.fn(async () => runUpdate()),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve().then(runUpdate).then(resolve),
          };
        }),
      })),
    })),
    batch: vi.fn(async (queries: Promise<unknown>[]) => {
      const results: unknown[] = [];
      for (const q of queries) {
        results.push(await q);
      }
      return results;
    }),
  };

  return {
    getDb: () => {
      selectIdx = 0;
      return db;
    },
  };
});

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: async () => mockState.adapter,
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('../services/routing.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/routing.js')>();
  return {
    ...actual,
    reserveDestinationAndCreateUpload: vi.fn(async () => mockState.dedupResult),
  };
});

import { getDb } from '../db/index.js';
import { checkCsrfOrigin } from '../middleware/auth.js';
import { finalizeUploadRecord, initiateUpload, reconcileStaleUploads } from '../services/uploads.js';
import type { AppContext } from '../types/hono.js';

function fakeContext(method: string, headers: Record<string, string>): AppContext {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    req: {
      method,
      header: (name: string) => normalized[name.toLowerCase()],
    },
  } as unknown as AppContext;
}

describe('CSRF origin validation', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    resetEnvCacheForTest();
  });

  it('should allow safe methods and valid same-origin headers', () => {
    expect(checkCsrfOrigin(fakeContext('GET', {}))).toBe(true);
    expect(checkCsrfOrigin(fakeContext('POST', { origin: 'http://localhost:5173' }))).toBe(true);
    expect(checkCsrfOrigin(fakeContext('DELETE', { referer: 'http://localhost:5173/files' }))).toBe(
      true,
    );
    expect(checkCsrfOrigin(fakeContext('POST', { 'sec-fetch-site': 'same-origin' }))).toBe(true);
  });

  it('should reject missing origin/referer, cross-site, or untrusted origins', () => {
    expect(checkCsrfOrigin(fakeContext('POST', {}))).toBe(false);
    expect(
      checkCsrfOrigin(fakeContext('POST', { authorization: 'Bearer fake_token' })),
    ).toBe(false);
    expect(
      checkCsrfOrigin(
        fakeContext('POST', { origin: 'http://localhost:5173', 'sec-fetch-site': 'cross-site' }),
      ),
    ).toBe(false);
    expect(checkCsrfOrigin(fakeContext('PATCH', { origin: 'https://evil.example' }))).toBe(false);
    expect(checkCsrfOrigin(fakeContext('PUT', { referer: 'https://evil.example/page' }))).toBe(
      false,
    );
  });
});

describe('Upload idempotency and reconciliation', () => {
  beforeEach(() => {
    mockState.staleUploads = [];
    mockState.accountRow = { id: 'acc-1', provider: 'google_drive', userId: 'user-1' };
    mockState.existingFileId = null;
    mockState.existingByProvider = null;
    mockState.refetchedByProvider = null;
    mockState.insertedFiles = [];
    mockState.uploadUpdates = [];
    mockState.accountQuotaUpdates = [];
    mockState.lastChanges = 0;
    mockState.onConflictDoNothingCalled = false;
    mockState.simulateInsertConflict = false;
    mockState.adapter.initUpload.mockReset();
    mockState.adapter.abortUpload.mockReset();
    mockState.adapter.findUploadFile.mockReset();
  });

  it('should skip provider init when idempotency key matches an existing upload', async () => {
    mockState.dedupResult = {
      upload: {
        id: 'up-existing',
        userId: 'user-1',
        storageAccountId: 'acc-1',
        providerUploadId: 'https://drive.example/session',
        status: 'queued',
      },
      account: { id: 'acc-1', provider: 'google_drive' },
      deduplicated: true,
    };

    const res = await initiateUpload({
      userId: 'user-1',
      folderId: null,
      fileName: 'doc.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 1234,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      idempotencyKey: 'idem-123',
    });

    expect(res.upload.id).toBe('up-existing');
    expect(mockState.adapter.initUpload).not.toHaveBeenCalled();
  });

  it('should reject duplicate idempotency key while first init is still preparing', async () => {
    mockState.dedupResult = {
      upload: {
        id: 'up-preparing',
        userId: 'user-1',
        storageAccountId: 'acc-1',
        providerUploadId: null,
        status: 'preparing',
      },
      account: { id: 'acc-1', provider: 'google_drive' },
      deduplicated: true,
    };

    await expect(
      initiateUpload({
        userId: 'user-1',
        folderId: null,
        fileName: 'doc.pdf',
        mimeType: 'application/pdf',
        expectedSizeBytes: 1234,
        routingPolicy: 'most_available',
        minFreeReserveBytes: 0,
        idempotencyKey: 'idem-prep',
      }),
    ).rejects.toThrow(/already in progress/i);
    expect(mockState.adapter.initUpload).not.toHaveBeenCalled();
  });

  it('should finalize a processing upload found on Drive during reconciliation', async () => {
    mockState.staleUploads = [
      {
        id: 'up-1',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-1',
        fileName: 'photo.png',
        mimeType: 'image/png',
        expectedSizeBytes: 512,
        uploadedBytes: 512,
        providerUploadId: 'https://drive.example/session',
        status: 'processing',
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];
    mockState.adapter.findUploadFile.mockResolvedValue({
      providerFileId: 'drive-file-1',
      name: 'photo.png',
      mimeType: 'image/png',
      sizeBytes: 512,
    });

    const count = await reconcileStaleUploads(0);
    expect(count).toBe(1);
    expect(mockState.insertedFiles).toHaveLength(1);
    expect(mockState.uploadUpdates[0]).toMatchObject({
      status: 'completed',
      reservedBytes: 0,
    });
    expect(mockState.uploadUpdates[0].fileId).toBeDefined();
    expect(mockState.adapter.abortUpload).not.toHaveBeenCalled();
  });

  it('should abort and expire an uncompleted upload past expiry during reconciliation', async () => {
    mockState.staleUploads = [
      {
        id: 'up-2',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-1',
        fileName: 'partial.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 2048,
        uploadedBytes: 256,
        providerUploadId: 'https://drive.example/session-2',
        status: 'uploading',
        expiresAt: new Date(Date.now() - 60_000),
      },
    ];
    mockState.adapter.findUploadFile.mockResolvedValue(null);

    const count = await reconcileStaleUploads(0);
    expect(count).toBe(1);
    expect(mockState.adapter.abortUpload).toHaveBeenCalledWith(
      'https://drive.example/session-2',
      undefined,
    );
    expect(mockState.uploadUpdates[0]).toMatchObject({
      status: 'failed',
      reservedBytes: 0,
      errorCode: 'EXPIRED',
    });
  });

  it('should fail an expired upload when its account token is permanently expired during reconciliation', async () => {
    mockState.staleUploads = [
      {
        id: 'up-auth-exp',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-1',
        fileName: 'stuck.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 500,
        uploadedBytes: 100,
        reservedBytes: 500,
        providerUploadId: 'https://drive.example/session-exp',
        providerKey: null,
        status: 'uploading',
        expiresAt: new Date(Date.now() - 60_000),
      },
    ];
    const authErr = new Error('Token revoked') as Error & { isAuthExpired?: boolean };
    authErr.isAuthExpired = true;
    mockState.adapter.findUploadFile.mockRejectedValue(authErr);

    const count = await reconcileStaleUploads(0);
    expect(count).toBe(1);
    expect(
      mockState.uploadUpdates.some(
        (u) => u.status === 'failed' && u.reservedBytes === 0 && u.errorCode === 'PROVIDER_UNAVAILABLE',
      ),
    ).toBe(true);
  });

  it('should not deduct quota twice when finalizeUploadRecord finds an existing provider file', async () => {
    mockState.existingByProvider = {
      id: 'existing-file-1',
      storageAccountId: 'acc-1',
      providerFileId: 'drive-existing',
      sizeBytes: 1024,
    };
    const db = getDb();
    await finalizeUploadRecord(
      db,
      {
        id: 'up-1',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-1',
        fileName: 'dup.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 1024,
        uploadedBytes: 1024,
        reservedBytes: 1024,
        providerUploadId: 'session',
        providerKey: null,
        partsJson: [],
        status: 'processing',
        errorCode: null,
        errorMessage: null,
        fileId: null,
        idempotencyKey: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        providerFileId: 'drive-existing',
        name: 'dup.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 1024,
      },
      1024,
    );

    expect(mockState.accountQuotaUpdates).toHaveLength(0);
  });

  it('should handle concurrent file insert conflict via onConflictDoNothing without deducting quota twice', async () => {
    mockState.accountRow = null;
    mockState.simulateInsertConflict = true;
    mockState.refetchedByProvider = {
      id: 'existing-race-file',
      storageAccountId: 'acc-1',
      providerFileId: 'drive-race',
      sizeBytes: 2048,
    };
    const db = getDb();
    const res = await finalizeUploadRecord(
      db,
      {
        id: 'up-1',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-1',
        fileName: 'race.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 2048,
        uploadedBytes: 2048,
        reservedBytes: 2048,
        providerUploadId: 'session',
        providerKey: null,
        partsJson: [],
        status: 'processing',
        errorCode: null,
        errorMessage: null,
        fileId: null,
        idempotencyKey: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        providerFileId: 'drive-race',
        name: 'race.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 2048,
      },
      2048,
    );

    expect(mockState.onConflictDoNothingCalled).toBe(true);
    expect(mockState.accountQuotaUpdates).toHaveLength(0);
    expect(res.id).toBe('existing-race-file');
  });

  it('should skip Google Drive calls when reconciling an upload on a disconnected account', async () => {
    mockState.accountRow = {
      id: 'acc-disc',
      provider: 'google_drive',
      userId: 'user-1',
      status: 'disconnected',
    };
    mockState.staleUploads = [
      {
        id: 'up-disc',
        userId: 'user-1',
        folderId: null,
        storageAccountId: 'acc-disc',
        fileName: 'gone.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 500,
        uploadedBytes: 100,
        reservedBytes: 500,
        providerUploadId: 'https://drive.example/session-disc',
        providerKey: null,
        status: 'uploading',
        expiresAt: new Date(Date.now() - 60_000),
      },
    ];

    const count = await reconcileStaleUploads(0);
    expect(count).toBe(1);
    expect(mockState.adapter.findUploadFile).not.toHaveBeenCalled();
    expect(mockState.uploadUpdates[0]).toMatchObject({
      status: 'failed',
      reservedBytes: 0,
      errorCode: 'PROVIDER_UNAVAILABLE',
    });
  });
});
