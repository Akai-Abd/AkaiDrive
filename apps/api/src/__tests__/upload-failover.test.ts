import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const mockState = vi.hoisted(() => ({
  selectQueue: [] as Array<unknown[]>,
  uploadUpdates: [] as Array<Record<string, unknown>>,
  accountUpdates: [] as Array<Record<string, unknown>>,
  insertedUploads: [] as Array<Record<string, unknown>>,
  initUploadError: null as Error | null,
  uploadChunkError: null as Error | null,
  uploadChunkResult: null as Record<string, unknown> | null,
  insertError: null as Error | null,
  abortUploadCalls: 0,
  getQuotaCalls: 0,
  quotaResponse: {
    isKnown: true,
    totalBytes: 15_000,
    usedBytes: 15_000,
    availableBytes: 0,
    source: 'provider' as const,
  },
}));

vi.mock('../db/index.js', () => {
  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      from: vi.fn(() => chain),
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn(() => chain),
      groupBy: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(async () => rows),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  const db = {
    select: vi.fn(() => makeChain(mockState.selectQueue.shift() ?? [])),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        if (mockState.insertError) {
          const err = mockState.insertError;
          return {
            returning: vi.fn(async () => {
              throw err;
            }),
            onConflictDoNothing: vi.fn(() => ({
              returning: vi.fn(async () => {
                throw err;
              }),
            })),
            onConflictDoUpdate: vi.fn(async () => {
              throw err;
            }),
            then: (_resolve: (v: unknown[]) => void, reject?: (e: unknown) => void) =>
              Promise.reject(err).then(_resolve, reject),
          };
        }
        const created = {
          id: '33333333-3333-4333-8333-333333333333',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
          ...vals,
        };
        mockState.insertedUploads.push(created);
        return {
          returning: vi.fn(async () => [created]),
          onConflictDoNothing: vi.fn(() => ({
            returning: vi.fn(async () => [created]),
          })),
          onConflictDoUpdate: vi.fn(async () => [created]),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([created]).then(resolve),
        };
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(() => {
          if ('quotaAvailableBytes' in vals) {
            mockState.accountUpdates.push(vals);
          } else {
            mockState.uploadUpdates.push(vals);
          }
          const updated = {
            id: '33333333-3333-4333-8333-333333333333',
            userId: '11111111-1111-4111-8111-111111111111',
            storageAccountId: '22222222-2222-4222-8222-222222222221',
            providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc',
            providerKey: null,
            expectedSizeBytes: 1000,
            uploadedBytes: 0,
            partsJson: [],
            status: 'processing',
            fileName: 'report.pdf',
            mimeType: 'application/pdf',
            ...vals,
          };
          return {
            returning: vi.fn(async () => [updated]),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve([updated]).then(resolve),
          };
        }),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(async () => undefined),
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
  createProviderAdapter: async () => ({
    initUpload: vi.fn(async () => {
      if (mockState.initUploadError) throw mockState.initUploadError;
      return { providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=new' };
    }),
    uploadChunk: vi.fn(async () => {
      if (mockState.uploadChunkError) throw mockState.uploadChunkError;
      return mockState.uploadChunkResult ?? {};
    }),
    completeUpload: vi.fn(),
    abortUpload: vi.fn(async () => {
      mockState.abortUploadCalls += 1;
    }),
    getQuota: vi.fn(async () => {
      mockState.getQuotaCalls += 1;
      return mockState.quotaResponse;
    }),
  }),
}));

import { buildApp } from '../app.js';
import { reserveDestinationAndCreateUpload, RoutingError } from '../services/routing.js';
import {
  cancelUpload,
  getFailoverReason,
  initiateUpload,
  isFailoverEligibleError,
  processUploadChunk,
} from '../services/uploads.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACC_A_ID = '22222222-2222-4222-8222-222222222221';
const ACC_B_ID = '22222222-2222-4222-8222-222222222222';
const UPLOAD_ID = '33333333-3333-4333-8333-333333333333';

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
};

function makeAccount(id: string, displayName: string, quotaAvailableBytes: number) {
  return {
    id,
    userId: USER_ID,
    provider: 'google_drive' as const,
    displayName,
    isEnabled: true,
    status: 'connected' as const,
    priority: 100,
    quotaAvailableBytes,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
}

describe('Upload provider failover', () => {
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
    mockState.selectQueue = [];
    mockState.uploadUpdates = [];
    mockState.accountUpdates = [];
    mockState.insertedUploads = [];
    mockState.initUploadError = null;
    mockState.uploadChunkError = null;
    mockState.uploadChunkResult = null;
    mockState.insertError = null;
    mockState.abortUploadCalls = 0;
    mockState.getQuotaCalls = 0;
  });

  it('should exclude failed account IDs when selecting fallback destination', async () => {
    mockState.selectQueue = [
      [makeAccount(ACC_A_ID, 'Drive A', 10_000), makeAccount(ACC_B_ID, 'Drive B', 6_000)],
      [],
      [],
      [], // routingRules
      [{ totalReserved: 1_000 }],
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
      excludeAccountIds: [ACC_A_ID],
    });

    expect(res.account.id).toBe(ACC_B_ID);
  });

  it('should throw PROVIDER_UNAVAILABLE when all accounts are excluded', async () => {
    mockState.selectQueue = [[makeAccount(ACC_A_ID, 'Drive A', 10_000)], [], [], []];

    await expect(
      reserveDestinationAndCreateUpload({
        userId: USER_ID,
        folderId: null,
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        expectedSizeBytes: 1_000,
        policy: 'most_available',
        minFreeReserveBytes: 0,
        excludeAccountIds: [ACC_A_ID],
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });

  it('should classify storageQuotaExceeded, 401/invalid_grant, and 503 as failover eligible', () => {
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (403): storageQuotaExceeded'))).toBe(
      true,
    );
    expect(isFailoverEligibleError(new Error('Drive initUpload failed (401): invalid_grant'))).toBe(true);
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (503): Service Unavailable'))).toBe(
      true,
    );
    expect(isFailoverEligibleError(new Error('FILE_TOO_LARGE'))).toBe(false);
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (400): Bad Request'))).toBe(false);
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (403): forbidden'))).toBe(false);
  });

  it('should NOT emit PROVIDER_FAILOVER_ELIGIBLE when upload used manual storageAccountId (Review Focus #2)', async () => {
    mockState.initUploadError = new Error('Drive initUpload failed (403): storageQuotaExceeded');
    mockState.selectQueue = [
      [makeAccount(ACC_A_ID, 'Drive A', 10_000), makeAccount(ACC_B_ID, 'Drive B', 6_000)],
      [],
      [],
      [{ totalReserved: 1_000 }],
    ];

    let caught: unknown;
    try {
      await initiateUpload({
        userId: USER_ID,
        folderId: null,
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        expectedSizeBytes: 1_000,
        routingPolicy: 'most_available',
        minFreeReserveBytes: 0,
        manualAccountId: ACC_A_ID,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RoutingError);
    expect((caught as RoutingError).code).toBe('PROVIDER_UNAVAILABLE');
    expect(mockState.uploadUpdates).toContainEqual(
      expect.objectContaining({ status: 'failed', reservedBytes: 0 }),
    );
  });

  it('should emit PROVIDER_FAILOVER_ELIGIBLE, release reservation, and refresh quota on auto-routed init quota error', async () => {
    mockState.initUploadError = new Error('Drive initUpload failed (403): storageQuotaExceeded');
    mockState.selectQueue = [
      [makeAccount(ACC_A_ID, 'Drive A', 10_000), makeAccount(ACC_B_ID, 'Drive B', 6_000)],
      [],
      [],
      [], // routingRules
      [{ totalReserved: 1_000 }],
    ];

    let caught: unknown;
    try {
      await initiateUpload({
        userId: USER_ID,
        folderId: null,
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        expectedSizeBytes: 1_000,
        routingPolicy: 'most_available',
        minFreeReserveBytes: 0,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RoutingError);
    expect((caught as RoutingError).code).toBe('PROVIDER_FAILOVER_ELIGIBLE');
    expect((caught as RoutingError & { details?: Record<string, unknown> }).details).toEqual({
      failedAccountId: ACC_A_ID,
      reason: 'quota',
    });
    expect(mockState.uploadUpdates).toContainEqual(
      expect.objectContaining({ status: 'failed', reservedBytes: 0, errorCode: 'PROVIDER_FAILOVER_ELIGIBLE' }),
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(mockState.getQuotaCalls).toBe(1);
    expect(mockState.accountUpdates).toContainEqual(
      expect.objectContaining({ quotaAvailableBytes: 0, quotaUsedBytes: 15_000, quotaTotalBytes: 15_000 }),
    );
  });

  it('should expose PROVIDER_FAILOVER_ELIGIBLE details on POST /api/uploads/init and honor excludeAccountIds', async () => {
    const app = buildApp();
    mockState.initUploadError = new Error('Drive initUpload failed (401): invalid_grant');
    mockState.selectQueue = [
      [AUTH_ROW],
      [makeAccount(ACC_A_ID, 'Drive A', 10_000), makeAccount(ACC_B_ID, 'Drive B', 6_000)],
      [],
      [],
      [], // routingRules
      [{ totalReserved: 1_000 }],
    ];

    const res = await app.request('/api/uploads/init', {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1_000,
        excludeAccountIds: [ACC_A_ID],
      }),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      success: false,
      error: {
        code: 'PROVIDER_FAILOVER_ELIGIBLE',
        details: {
          failedAccountId: ACC_B_ID,
          reason: 'auth_expired',
        },
      },
    });
  });

  it('should return PROVIDER_FAILOVER_ELIGIBLE on PUT /api/uploads/:id/chunk only when x-allow-failover: 1', async () => {
    const app = buildApp();
    const uploadRow = {
      id: UPLOAD_ID,
      userId: USER_ID,
      folderId: null,
      storageAccountId: ACC_A_ID,
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 1_000,
      uploadedBytes: 0,
      reservedBytes: 1_000,
      providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc',
      providerKey: null,
      partsJson: [],
      status: 'queued',
      fileId: null,
      expiresAt: new Date(Date.now() + 3600_000),
    };
    const accountA = makeAccount(ACC_A_ID, 'Drive A', 10_000);

    // Case 1: x-allow-failover: 1 with storageQuotaExceeded
    mockState.uploadChunkError = new Error('Drive uploadChunk failed (403): storageQuotaExceeded');
    mockState.selectQueue = [[AUTH_ROW], [uploadRow], [accountA]];
    const res1 = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'content-type': 'application/octet-stream',
        'x-chunk-start': '0',
        'x-chunk-final': '1',
        'x-allow-failover': '1',
        'content-length': '100',
      },
      body: new Uint8Array(100),
    });

    expect(res1.status).toBe(503);
    expect(await res1.json()).toMatchObject({
      success: false,
      error: {
        code: 'PROVIDER_FAILOVER_ELIGIBLE',
        details: {
          failedAccountId: ACC_A_ID,
          reason: 'quota',
        },
      },
    });
    expect(mockState.abortUploadCalls).toBe(1);
    expect(mockState.uploadUpdates).toContainEqual(
      expect.objectContaining({ status: 'failed', reservedBytes: 0 }),
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(mockState.getQuotaCalls).toBe(1);

    // Case 2: without x-allow-failover header (manual pin) -> must NOT emit PROVIDER_FAILOVER_ELIGIBLE
    mockState.uploadUpdates = [];
    mockState.abortUploadCalls = 0;
    mockState.selectQueue = [[AUTH_ROW], [uploadRow], [accountA]];
    const res2 = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'content-type': 'application/octet-stream',
        'x-chunk-start': '0',
        'x-chunk-final': '1',
        'content-length': '100',
      },
      body: new Uint8Array(100),
    });

    const body2 = (await res2.json()) as { error: { code: string } };
    expect(body2.error.code).not.toBe('PROVIDER_FAILOVER_ELIGIBLE');
  });

  it('should emit PROVIDER_FAILOVER_ELIGIBLE on chunk 503 with x-allow-failover: 1 without aborting session', async () => {
    const app = buildApp();
    const uploadRow = {
      id: UPLOAD_ID,
      userId: USER_ID,
      folderId: null,
      storageAccountId: ACC_A_ID,
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 256 * 1024 + 100,
      uploadedBytes: 0,
      reservedBytes: 256 * 1024 + 100,
      providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc',
      providerKey: null,
      partsJson: [],
      status: 'queued',
      fileId: null,
      expiresAt: new Date(Date.now() + 3600_000),
    };
    const accountA = makeAccount(ACC_A_ID, 'Drive A', 10_000);

    mockState.uploadChunkError = new Error('Drive uploadChunk failed (503): Service Unavailable');
    mockState.selectQueue = [[AUTH_ROW], [uploadRow], [accountA]];
    const res = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'content-type': 'application/octet-stream',
        'x-chunk-start': '0',
        'x-chunk-final': '0',
        'x-allow-failover': '1',
        'content-length': String(256 * 1024),
      },
      body: new Uint8Array(256 * 1024),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      success: false,
      error: {
        code: 'PROVIDER_FAILOVER_ELIGIBLE',
        details: {
          failedAccountId: ACC_A_ID,
          reason: 'provider_error',
        },
      },
    });
    expect(mockState.abortUploadCalls).toBe(0);
  });

  it('should reject loose 401 substrings and per-minute quotaExceeded while matching real errors', () => {
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (400): offset 401 bytes invalid'))).toBe(
      false,
    );
    expect(getFailoverReason(new Error('Drive uploadChunk failed (400): offset 401 bytes invalid'))).toBe(
      null,
    );
    expect(isFailoverEligibleError(new Error('Drive initUpload failed (403): quotaExceeded'))).toBe(false);
    expect(getFailoverReason(new Error('Drive initUpload failed (403): quotaExceeded'))).toBe(null);

    expect(getFailoverReason(new Error('Drive uploadChunk failed (403): storageQuotaExceeded'))).toBe(
      'quota',
    );
    expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (403): storageQuotaExceeded'))).toBe(
      true,
    );
    expect(getFailoverReason(new Error('Drive initUpload failed (401): Unauthorized'))).toBe('auth_expired');
    expect(isFailoverEligibleError(new Error('Drive initUpload failed (401): Unauthorized'))).toBe(true);
  });

  it('should not abort or overwrite status when cancelUpload is called on an already-failed upload', async () => {
    mockState.selectQueue = [
      [
        {
          id: UPLOAD_ID,
          userId: USER_ID,
          storageAccountId: ACC_A_ID,
          providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc',
          providerKey: null,
          status: 'failed',
        },
      ],
    ];

    await cancelUpload(UPLOAD_ID, USER_ID);

    expect(mockState.abortUploadCalls).toBe(0);
    expect(mockState.uploadUpdates).toHaveLength(0);
  });

  it('should ignore excludeAccountIds when manualAccountId is specified', async () => {
    mockState.selectQueue = [
      [makeAccount(ACC_A_ID, 'Drive A', 10_000), makeAccount(ACC_B_ID, 'Drive B', 6_000)],
      [],
      [],
      [{ totalReserved: 1_000 }],
    ];

    const res = await reserveDestinationAndCreateUpload({
      userId: USER_ID,
      folderId: null,
      fileName: 'pinned.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 1_000,
      policy: 'most_available',
      minFreeReserveBytes: 0,
      manualAccountId: ACC_A_ID,
      excludeAccountIds: [ACC_A_ID],
    });

    expect(res.account.id).toBe(ACC_A_ID);
  });

  it('should leave upload in RECONCILIATION_PENDING when error occurs after completedMeta is set', async () => {
    const uploadRow = {
      id: UPLOAD_ID,
      userId: USER_ID,
      folderId: null,
      storageAccountId: ACC_A_ID,
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      expectedSizeBytes: 100,
      uploadedBytes: 0,
      reservedBytes: 100,
      providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc',
      providerKey: null,
      partsJson: [],
      status: 'queued',
      fileId: null,
      expiresAt: new Date(Date.now() + 3600_000),
    };
    const accountA = makeAccount(ACC_A_ID, 'Drive A', 10_000);

    mockState.uploadChunkResult = {
      completedProviderFile: {
        providerFileId: 'drive-file-99',
        name: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 100,
      },
    };
    mockState.insertError = new Error('D1 transient failure');
    mockState.selectQueue = [
      [uploadRow], // existing upload
      [accountA], // storage account
      [uploadRow], // finalizeUploadRecord: current upload
      [], // finalizeUploadRecord: existingByProvider
    ];

    await expect(
      processUploadChunk({
        uploadId: UPLOAD_ID,
        userId: USER_ID,
        startByte: 0,
        chunk: new Uint8Array(100),
        chunkLength: 100,
        isFinal: true,
        allowFailover: true,
      }),
    ).rejects.toThrow('D1 transient failure');

    expect(mockState.abortUploadCalls).toBe(0);
    expect(mockState.uploadUpdates).toContainEqual(
      expect.objectContaining({ status: 'processing', errorCode: 'RECONCILIATION_PENDING' }),
    );
  });
});
