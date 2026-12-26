import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const mockState = vi.hoisted(() => ({
  uploadRow: null as Record<string, unknown> | null,
  accountRow: null as Record<string, unknown> | null,
  fileRow: null as Record<string, unknown> | null,
  selectQueue: [] as Array<unknown[]>,
  uploadChunkCalls: [] as Array<{
    startByte: number;
    length: number;
    isFinal: boolean;
    totalBytes: number | null;
  }>,
  abortCalls: 0,
  failChunkWith503: false,
  simulateChunkClaimConflict: false,
}));

vi.mock('../db/index.js', () => {
  const sessionRow = {
    userId: '11111111-1111-4111-8111-111111111111',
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

  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      from: vi.fn(() => chain),
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(async () => rows),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  const db = {
    select: vi.fn(() => {
      if (mockState.selectQueue.length > 0) {
        return makeChain(mockState.selectQueue.shift()!);
      }
      return makeChain([sessionRow]);
    }),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(() => {
          if (mockState.simulateChunkClaimConflict) {
            return {
              returning: vi.fn(async () => []),
              then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
            };
          }
          if (mockState.uploadRow && ('uploadedBytes' in vals || 'status' in vals)) {
            mockState.uploadRow = { ...mockState.uploadRow, ...vals };
          }
          const rows = mockState.uploadRow ? [mockState.uploadRow] : [];
          return {
            returning: vi.fn(async () => rows),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
          };
        }),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        const created = {
          id: '44444444-4444-4444-8444-444444444444',
          ...vals,
        };
        mockState.fileRow = created;
        return {
          returning: vi.fn(async () => [created]),
          onConflictDoNothing: vi.fn(() => ({
            returning: vi.fn(async () => [created]),
          })),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([created]).then(resolve),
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
  createProviderAdapter: async () => ({
    uploadChunk: vi.fn(
      async (input: {
        startByte: number;
        chunk: Uint8Array | ReadableStream<Uint8Array>;
        chunkLength?: number;
        isFinal: boolean;
        totalBytes: number | null;
      }) => {
        let len = input.chunkLength ?? 0;
        if (input.chunk instanceof Uint8Array) {
          len = input.chunk.byteLength;
        } else {
          const buf = await new Response(input.chunk).arrayBuffer();
          len = buf.byteLength;
        }
        if (mockState.failChunkWith503) {
          throw new Error('Drive uploadChunk failed (503): Service Unavailable');
        }
        mockState.uploadChunkCalls.push({
          startByte: input.startByte,
          length: len,
          isFinal: input.isFinal,
          totalBytes: input.totalBytes,
        });
        if (input.isFinal) {
          return {
            completedProviderFile: {
              providerFileId: 'drive-file-1',
              name: 'big.bin',
              mimeType: 'application/octet-stream',
              sizeBytes: input.startByte + len,
            },
          };
        }
        return {};
      },
    ),
    completeUpload: vi.fn(),
    abortUpload: vi.fn(async () => {
      mockState.abortCalls += 1;
    }),
  }),
}));

import { buildApp } from '../app.js';

const UPLOAD_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_HEADERS = {
  cookie: 'akd_session=test-session-token',
  origin: 'http://localhost:5173',
  'content-type': 'application/octet-stream',
};
const AUTH_ROW = {
  userId: '11111111-1111-4111-8111-111111111111',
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

describe('PUT /api/uploads/:id/chunk', () => {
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
    mockState.uploadChunkCalls = [];
    mockState.abortCalls = 0;
    mockState.failChunkWith503 = false;
    mockState.simulateChunkClaimConflict = false;
    mockState.fileRow = null;
    mockState.accountRow = {
      id: '22222222-2222-4222-8222-222222222222',
      userId: '11111111-1111-4111-8111-111111111111',
      provider: 'google_drive',
      displayName: 'Drive 1',
      status: 'connected',
    };
    mockState.uploadRow = {
      id: UPLOAD_ID,
      userId: '11111111-1111-4111-8111-111111111111',
      folderId: null,
      storageAccountId: mockState.accountRow.id,
      fileName: 'big.bin',
      mimeType: 'application/octet-stream',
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
    mockState.selectQueue = [];
  });

  it('should upload 256 KiB aligned intermediate chunk then finalize on last chunk', async () => {
    const app = buildApp();

    mockState.selectQueue.push([AUTH_ROW], [mockState.uploadRow!], [mockState.accountRow!]);
    const res1 = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': '0',
        'x-chunk-final': '0',
        'content-length': String(256 * 1024),
      },
      body: new Uint8Array(256 * 1024).fill(1),
    });
    expect(res1.status).toBe(200);
    expect(await res1.json()).toMatchObject({
      success: true,
      data: { uploadId: UPLOAD_ID, uploadedBytes: 256 * 1024, completed: false },
    });

    mockState.selectQueue.push(
      [AUTH_ROW],
      [mockState.uploadRow!],
      [mockState.accountRow!],
      [mockState.uploadRow!],
      [],
    );
    const res2 = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': String(256 * 1024),
        'x-chunk-final': '1',
        'content-length': '100',
      },
      body: new Uint8Array(100).fill(2),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toMatchObject({
      success: true,
      data: {
        uploadId: UPLOAD_ID,
        uploadedBytes: 256 * 1024 + 100,
        completed: true,
        file: { name: 'big.bin', sizeBytes: 256 * 1024 + 100 },
      },
    });

    expect(mockState.uploadChunkCalls).toEqual([
      { startByte: 0, length: 256 * 1024, isFinal: false, totalBytes: 256 * 1024 + 100 },
      { startByte: 256 * 1024, length: 100, isFinal: true, totalBytes: 256 * 1024 + 100 },
    ]);
  });

  it('should reject wrong chunk offset with 409 without aborting provider session', async () => {
    const app = buildApp();
    mockState.selectQueue.push([AUTH_ROW], [mockState.uploadRow!]);
    const res = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': '1024',
        'x-chunk-final': '0',
        'content-length': String(256 * 1024),
      },
      body: new Uint8Array(256 * 1024),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_CHUNK_OFFSET');
    expect(mockState.abortCalls).toBe(0);
  });

  it('should preserve provider session and return 503 on transient chunk errors', async () => {
    const app = buildApp();
    mockState.failChunkWith503 = true;
    mockState.selectQueue.push([AUTH_ROW], [mockState.uploadRow!], [mockState.accountRow!]);
    const res = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': '0',
        'x-chunk-final': '0',
        'content-length': String(256 * 1024),
      },
      body: new Uint8Array(256 * 1024).fill(1),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(mockState.abortCalls).toBe(0);
  });

  it('should reject unaligned non-final chunk with 400', async () => {
    const app = buildApp();
    mockState.selectQueue.push([AUTH_ROW], [mockState.uploadRow!]);
    const res = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': '0',
        'x-chunk-final': '0',
        'content-length': '1000',
      },
      body: new Uint8Array(1000),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_CHUNK_SIZE');
  });

  it('should reject overlapping chunk upload on an uploading session with 409', async () => {
    const app = buildApp();
    mockState.simulateChunkClaimConflict = true;
    mockState.uploadRow = {
      ...mockState.uploadRow!,
      status: 'uploading',
      uploadedBytes: 256 * 1024,
      expectedSizeBytes: 512 * 1024 + 100,
    };
    mockState.selectQueue.push([AUTH_ROW], [mockState.uploadRow!], [mockState.accountRow!]);
    const res = await app.request(`/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        ...SESSION_HEADERS,
        'x-chunk-start': String(256 * 1024),
        'x-chunk-final': '0',
        'content-length': String(256 * 1024),
      },
      body: new Uint8Array(256 * 1024),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UPLOAD_CONFLICT');
    expect(mockState.uploadChunkCalls).toHaveLength(0);
  });
});
