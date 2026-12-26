import { getPreviewKind, isInlinePreviewable } from '@akaidrive/shared';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const mockState = vi.hoisted(() => ({
  selectQueue: [] as Array<unknown[]>,
  updateResults: [] as Array<unknown[]>,
  updates: [] as Array<{ table: unknown; values: Record<string, unknown>; where: unknown }>,
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  insertThrow: null as Error | null,
  adapter: {
    initUpload: vi.fn(),
    uploadChunk: vi.fn(),
    completeUpload: vi.fn(),
    abortUpload: vi.fn(),
    findUploadFile: vi.fn(),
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
      limit: vi.fn(async () => rows),
      then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  };

  const db = {
    select: vi.fn(() => makeChain(mockState.selectQueue.shift() ?? [])),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: Record<string, unknown>) => ({
        returning: vi.fn(async () => {
          if (mockState.insertThrow) throw mockState.insertThrow;
          mockState.inserts.push({ table, values });
          return [{ id: '11111111-1111-4111-8111-111111111199', ...values }];
        }),
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => {
            if (mockState.insertThrow) throw mockState.insertThrow;
            mockState.inserts.push({ table, values });
            return [{ id: '11111111-1111-4111-8111-111111111199', ...values }];
          }),
        })),
      })),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: Record<string, unknown>) => ({
        where: vi.fn((where: unknown) => {
          mockState.updates.push({ table, values, where });
          const rows = mockState.updateResults.length > 0 ? mockState.updateResults.shift()! : [];
          return {
            returning: vi.fn(async () => rows),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve(rows).then(resolve),
          };
        }),
      })),
    })),
    batch: vi.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
  };

  return {
    getDb: () => db,
    ensureOldestAdmin: vi.fn(async () => undefined),
  };
});

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: async () => mockState.adapter,
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('../lib/mailer.js', () => ({
  sendMail: vi.fn(async () => true),
  notifyAdmins: vi.fn(),
}));

import { buildApp } from '../app.js';
import {
  files,
  folders,
  migrationJobs,
  passwordResetTokens,
  permissions,
  sessions,
  shares,
  uploads,
} from '../db/schema.js';
import { decryptSecret, sha256Hex } from '../lib/crypto.js';
import {
  cancelUpload,
  cleanupExpiredUploads,
  processUploadChunk,
  reconcileStaleUploads,
} from '../services/uploads.js';
import { GoogleDriveAdapter } from '../providers/google-drive.js';
import { validateWebhookUrl } from '../services/webhooks.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const FOLDER_ID = '22222222-2222-4222-8222-222222222222';
const SHARE_ID = '33333333-3333-4333-8333-333333333333';
const UPLOAD_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const RAW_TOKEN = 'akd_sh_hardening_test_token_123456';
const SESSION_HEADERS = {
  cookie: 'akd_session=test-session-token',
  origin: 'https://cloudex.eu.cc',
  'content-type': 'application/json',
};
const AUTH_ROW = {
  userId: USER_ID,
  name: 'Owner',
  email: 'owner@example.com',
  role: 'user',
  driveAccessStatus: 'approved',
  driveAccessEmail: 'owner@example.com',
  driveAccessRequestedAt: null,
  driveAccessReviewedAt: new Date(),
  routingPolicy: 'most_available',
  minFreeReserveBytes: 0,
  emailVerifiedAt: new Date(),
};

describe('Security, upload, race, and index hardening', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'https://cloudex.eu.cc';
    process.env.API_URL = 'https://cloudex.eu.cc';
    process.env.ALLOW_REGISTRATION = 'true';
    process.env.MAX_UPLOAD_SIZE = '0';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    mockState.selectQueue = [];
    mockState.updateResults = [];
    mockState.updates = [];
    mockState.inserts = [];
    mockState.insertThrow = null;
    Object.values(mockState.adapter).forEach((fn) => fn.mockReset());
  });

  it('should block documentation, benchmarking, 6to4, and Teredo SSRF addresses in validateWebhookUrl', () => {
    for (const bad of [
      'https://192.0.2.1/hook',
      'https://198.18.0.1/hook',
      'https://198.51.100.10/hook',
      'https://203.0.113.5/hook',
      'https://[2002:7f00:0001::]/hook',
      'https://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/hook',
    ]) {
      expect(validateWebhookUrl(bad).ok, `expected ${bad} to be blocked`).toBe(false);
    }
  });

  it('should keep allowDownload false when patching an upload drop-zone share', async () => {
    const app = buildApp();
    const existingShare = {
      id: SHARE_ID,
      ownerId: USER_ID,
      folderId: FOLDER_ID,
      fileId: null,
      mode: 'upload',
      allowDownload: false,
      isActive: true,
      expiresAt: null,
      passwordHash: null,
    };
    mockState.selectQueue.push([AUTH_ROW], [existingShare]);
    mockState.updateResults.push([{ ...existingShare, allowDownload: false }]);

    const res = await app.request(`/api/shares/${SHARE_ID}`, {
      method: 'PATCH',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ allowDownload: true }),
    });

    expect(res.status).toBe(200);
    const shareUpdate = mockState.updates.find((u) => u.table === shares);
    expect(shareUpdate?.values.allowDownload).toBe(false);
  });

  it('should reject cancelling a drop-zone upload while status is processing', async () => {
    const app = buildApp();
    const tokenHash = await sha256Hex(RAW_TOKEN);
    mockState.selectQueue.push(
      [
        {
          id: SHARE_ID,
          ownerId: USER_ID,
          folderId: FOLDER_ID,
          tokenHash,
          mode: 'upload',
          isActive: true,
          expiresAt: null,
          passwordHash: null,
        },
      ],
      [{ id: UPLOAD_ID, status: 'processing' }],
    );
    // Conditional UPDATE returns empty because status is 'processing'.
    mockState.updateResults.push([]);

    const res = await app.request(`/api/public/requests/${RAW_TOKEN}/cancel/${UPLOAD_ID}`, {
      method: 'POST',
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UPLOAD_CONFLICT');
    expect(mockState.updates.some((u) => u.table === shares)).toBe(false);
  });

  it('should reject drop-zone init idempotency reuse when sizeBytes or fileName differs', async () => {
    const app = buildApp();
    const tokenHash = await sha256Hex(RAW_TOKEN);
    mockState.selectQueue.push(
      [
        {
          id: SHARE_ID,
          ownerId: USER_ID,
          folderId: FOLDER_ID,
          tokenHash,
          mode: 'upload',
          isActive: true,
          expiresAt: null,
          passwordHash: null,
          maxFileSizeBytes: 10_000,
          maxTotalBytes: 20_000,
          uploadedTotalBytes: 0,
        },
      ],
      [{ id: FOLDER_ID }],
      [
        {
          id: UPLOAD_ID,
          folderId: FOLDER_ID,
          storageAccountId: ACCOUNT_ID,
          status: 'queued',
          fileName: 'original.bin',
          expectedSizeBytes: 100,
          expiresAt: new Date(Date.now() + 60_000),
        },
      ],
    );

    const res = await app.request(`/api/public/requests/${RAW_TOKEN}/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'different.bin',
        sizeBytes: 500,
        idempotencyKey: 'dup-key',
      }),
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('should reject authenticated chunk upload exceeding expectedSizeBytes even when MAX_UPLOAD_SIZE is 0', async () => {
    mockState.selectQueue.push([
      {
        id: UPLOAD_ID,
        userId: USER_ID,
        folderId: null,
        storageAccountId: ACCOUNT_ID,
        fileName: 'tiny.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 100,
        uploadedBytes: 0,
        reservedBytes: 100,
        providerUploadId: 'https://drive.example/session',
        status: 'queued',
        partsJson: [],
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);

    await expect(
      processUploadChunk({
        uploadId: UPLOAD_ID,
        userId: USER_ID,
        startByte: 0,
        chunk: new Uint8Array(200),
        chunkLength: 200,
        isFinal: true,
      }),
    ).rejects.toMatchObject({ statusCode: 413, code: 'FILE_TOO_LARGE' });
  });

  it('should refund drop-zone share budget when cleanupExpiredUploads expires a request upload', async () => {
    mockState.selectQueue.push([
      {
        id: UPLOAD_ID,
        userId: USER_ID,
        folderId: FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        fileName: 'abandoned.bin',
        mimeType: 'application/octet-stream',
        expectedSizeBytes: 5000,
        uploadedBytes: 0,
        reservedBytes: 5000,
        providerUploadId: null,
        providerKey: null,
        idempotencyKey: `req:${SHARE_ID}:key-1`,
        status: 'queued',
        expiresAt: new Date(Date.now() - 60_000),
      },
    ]);
    mockState.updateResults.push([{ id: UPLOAD_ID }]);

    const count = await cleanupExpiredUploads();
    expect(count).toBe(1);
    expect(mockState.updates.some((u) => u.table === shares)).toBe(true);
  });

  it('should refund drop-zone share budget when reconcileStaleUploads expires a partial request upload', async () => {
    mockState.selectQueue.push(
      [
        {
          id: UPLOAD_ID,
          userId: USER_ID,
          folderId: FOLDER_ID,
          storageAccountId: ACCOUNT_ID,
          fileName: 'abandoned-part.bin',
          mimeType: 'application/octet-stream',
          expectedSizeBytes: 8000,
          uploadedBytes: 1024,
          reservedBytes: 8000,
          providerUploadId: 'https://drive.example/s',
          providerKey: null,
          idempotencyKey: `req:${SHARE_ID}:key-2`,
          status: 'uploading',
          expiresAt: new Date(Date.now() - 60_000),
        },
      ],
      [{ id: ACCOUNT_ID, provider: 'google_drive', userId: USER_ID, status: 'disconnected' }],
    );
    mockState.updateResults.push([{ id: UPLOAD_ID }]);

    const count = await reconcileStaleUploads(0);
    expect(count).toBe(1);
    expect(mockState.updates.some((u) => u.table === shares)).toBe(true);
  });

  it('should refuse to cancel an upload in processing status and still succeed if abortUpload throws', async () => {
    mockState.selectQueue.push([
      {
        id: UPLOAD_ID,
        userId: USER_ID,
        storageAccountId: ACCOUNT_ID,
        status: 'processing',
        providerUploadId: 'https://drive.example/s',
      },
    ]);
    mockState.updateResults.push([]);

    await expect(cancelUpload(UPLOAD_ID, USER_ID)).rejects.toThrow(/progress|processing/i);

    // Non-processing upload: DB transition succeeds even if provider abort throws
    mockState.selectQueue.push(
      [
        {
          id: UPLOAD_ID,
          userId: USER_ID,
          storageAccountId: ACCOUNT_ID,
          status: 'queued',
          providerUploadId: 'https://drive.example/s',
          providerKey: null,
        },
      ],
      [{ id: ACCOUNT_ID, provider: 'google_drive', userId: USER_ID, status: 'connected' }],
    );
    mockState.updateResults.push([
      {
        id: UPLOAD_ID,
        storageAccountId: ACCOUNT_ID,
        providerUploadId: 'https://drive.example/s',
        providerKey: null,
      },
    ]);
    mockState.adapter.abortUpload.mockRejectedValue(new Error('Drive network blip'));

    await expect(cancelUpload(UPLOAD_ID, USER_ID)).resolves.toBeUndefined();
  });

  it('should return 409 CONFLICT when concurrent duplicate registration hits a UNIQUE constraint', async () => {
    const app = buildApp();
    mockState.selectQueue.push([], []); // no existing user, email verification setting query
    mockState.insertThrow = new Error('D1_ERROR: UNIQUE constraint failed: users.email');

    const res = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Dup',
        email: 'dup@example.com',
        password: 'password123',
        passwordConfirmation: 'password123',
      }),
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('CONFLICT');
  });

  it('should reject oversized chunk upload when Content-Length is omitted without buffering full body', async () => {
    const app = buildApp();
    mockState.selectQueue.push([AUTH_ROW]);
    // Send body > 64 MiB incrementally via stream without content-length
    let sent = 0;
    const chunk = new Uint8Array(8 * 1024 * 1024);
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 120 * 1024 * 1024) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });

    const req = new Request(`https://cloudex.eu.cc/api/uploads/${UPLOAD_ID}/chunk`, {
      method: 'PUT',
      headers: {
        cookie: 'akd_session=test-session-token',
        origin: 'https://cloudex.eu.cc',
        'x-chunk-start': '0',
        'x-chunk-final': '1',
      },
      body: oversizedStream,
      // @ts-expect-error Node fetch requires duplex for streaming request bodies
      duplex: 'half',
    });
    const res = await app.fetch(req);
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('CHUNK_TOO_LARGE');
    expect(sent).toBeLessThan(120 * 1024 * 1024);
  });

  it('should define P1 performance indexes for cron sweeps, permissions, folders, and migrations', () => {
    const indexNames = (table: Parameters<typeof getTableConfig>[0]) =>
      getTableConfig(table).indexes.map((idx) => idx.config.name);

    expect(indexNames(uploads)).toContain('uploads_status_expires_idx');
    expect(indexNames(files)).toContain('files_status_purge_idx');
    expect(indexNames(files)).toContain('files_folder_status_idx');
    expect(indexNames(folders)).toContain('folders_deleted_at_idx');
    expect(indexNames(sessions)).toContain('sessions_expires_at_idx');
    expect(indexNames(passwordResetTokens)).toContain('password_reset_tokens_expires_at_idx');
    expect(indexNames(permissions)).toContain('permissions_invited_by_idx');
    expect(indexNames(permissions)).toContain('permissions_folder_grantee_idx');
    expect(indexNames(permissions)).toContain('permissions_file_grantee_idx');
    expect(indexNames(migrationJobs)).toContain('migration_jobs_file_status_idx');
  });

  it('should omit sensitive upload session columns from GET /api/uploads', async () => {
    const app = buildApp();
    mockState.selectQueue.push([AUTH_ROW]);
    mockState.selectQueue.push([
      {
        id: UPLOAD_ID,
        userId: USER_ID,
        folderId: FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        fileName: 'movie.mp4',
        mimeType: 'video/mp4',
        expectedSizeBytes: 1000,
        uploadedBytes: 500,
        reservedBytes: 1000,
        status: 'uploading',
        errorCode: null,
        errorMessage: null,
        fileId: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
        // Intentionally present on fake row to verify projection omits these if returned
        providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=secret',
        providerKey: 'secret-key',
        partsJson: [],
        idempotencyKey: 'idem-secret',
      },
    ]);

    const res = await app.request('https://cloudex.eu.cc/api/uploads', {
      headers: { cookie: 'akd_session=test-session-token' },
    });
    expect(res.status).toBe(200);
    // Verify the select() call used an explicit column projection (no providerUploadId/providerKey/partsJson/idempotencyKey)
    const { getDb } = await import('../db/index.js');
    const selectMock = (getDb().select as unknown as ReturnType<typeof vi.fn>);
    const lastCallArgs = selectMock.mock.calls.at(-1);
    const projectedKeys = Object.keys((lastCallArgs?.[0] ?? {}) as Record<string, unknown>);
    expect(projectedKeys.length).toBeGreaterThan(0);
    expect(projectedKeys).not.toContain('providerUploadId');
    expect(projectedKeys).not.toContain('providerKey');
    expect(projectedKeys).not.toContain('partsJson');
    expect(projectedKeys).not.toContain('idempotencyKey');
  });

  it('should classify text/html, text/xml, and application/xhtml+xml as non-inline previewable', () => {
    expect(getPreviewKind('text/html', 'index.html')).toBe('other');
    expect(isInlinePreviewable('text/html', 'index.html')).toBe(false);
    expect(getPreviewKind('text/xml', 'feed.xml')).toBe('other');
    expect(isInlinePreviewable('text/xml', 'feed.xml')).toBe(false);
    expect(getPreviewKind('application/xhtml+xml', 'page.xhtml')).toBe('other');
    expect(getPreviewKind('text/plain', 'notes.txt')).toBe('text');
  });

  it('should reject concurrent password reset token reuse and block extra SSRF ranges', async () => {
    expect(validateWebhookUrl('https://192.88.99.1/hook').ok).toBe(false);
    expect(validateWebhookUrl('https://[2001:db8::1]/hook').ok).toBe(false);
    expect(validateWebhookUrl('https://[100::1]/hook').ok).toBe(false);

    await expect(decryptSecret('v1:aa:bb:cc', 'zz'.repeat(32))).rejects.toThrow(/Invalid hex/i);

    const app = buildApp();
    mockState.selectQueue.push([
      {
        id: '99999999-9999-4999-8999-999999999999',
        userId: USER_ID,
        tokenHash: await sha256Hex('valid-reset-token'),
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);
    // Simulate concurrent request already having claimed the token
    mockState.updateResults.push([]);

    const res = await app.request('https://cloudex.eu.cc/api/auth/reset-password', {
      method: 'POST',
      headers: {
        origin: 'https://cloudex.eu.cc',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ token: 'valid-reset-token', password: 'new-strong-password-123' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('INVALID_TOKEN');
  });

  it('should reject non-HTTPS Google OAuth redirectUri in production and omit provider fields on PATCH /api/files/:id', async () => {
    const app = buildApp();
    // Admin PUT /api/admin/settings/google-oauth with http:// redirectUri in production
    mockState.selectQueue.push([{ ...AUTH_ROW, role: 'admin' }]);
    const oauthRes = await app.request('https://cloudex.eu.cc/api/admin/settings/google-oauth', {
      method: 'PUT',
      headers: SESSION_HEADERS,
      body: JSON.stringify({
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'http://evil.example/api/auth/google/callback',
      }),
    });
    expect(oauthRes.status).toBe(400);
    const oauthBody = (await oauthRes.json()) as { error: { message: string } };
    expect(oauthBody.error.message).toMatch(/HTTPS/i);

    // PATCH /api/files/:id must strip providerFileId, providerEtag, checksum
    const FILE_ID = '66666666-6666-4666-8666-666666666666';
    mockState.selectQueue.push([AUTH_ROW]);
    mockState.selectQueue.push([
      {
        id: FILE_ID,
        userId: USER_ID,
        folderId: null,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drive-secret-id',
        providerEtag: 'etag-secret',
        checksum: 'md5-secret',
        name: 'old.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 12,
        status: 'active',
        conflictDataJson: null,
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockState.updateResults.push([
      {
        id: FILE_ID,
        userId: USER_ID,
        folderId: null,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drive-secret-id',
        providerEtag: 'etag-secret',
        checksum: 'md5-secret',
        name: 'renamed.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 12,
        status: 'active',
        conflictDataJson: null,
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const patchRes = await app.request(`https://cloudex.eu.cc/api/files/${FILE_ID}`, {
      method: 'PATCH',
      headers: SESSION_HEADERS,
      body: JSON.stringify({ name: 'renamed.txt' }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { data: Record<string, unknown> };
    expect(patchBody.data.name).toBe('renamed.txt');
    expect('providerFileId' in patchBody.data).toBe(false);
    expect('providerEtag' in patchBody.data).toBe(false);
    expect('checksum' in patchBody.data).toBe(false);
  });

  it('should retry idempotent Google Drive GET on 429 and refresh once on 401', async () => {
    const originalFetch = globalThis.fetch;
    const prevClientId = process.env.GOOGLE_CLIENT_ID;
    const prevClientSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    resetEnvCacheForTest();
    let calls = 0;
    let lastAuthHeader = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(
          JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      calls += 1;
      lastAuthHeader = new Headers(init?.headers).get('authorization') ?? '';
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '0' } });
      }
      if (calls === 2) {
        return new Response('expired', { status: 401 });
      }
      return new Response(
        JSON.stringify({ storageQuota: { limit: '1000', usage: '250' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const adapter = new GoogleDriveAdapter(
        ACCOUNT_ID,
        { accessToken: 'old-token', refreshToken: 'ref-tok', expiresAt: Date.now() + 300_000 },
        null,
      );
      const quota = await adapter.getQuota();
      expect(quota).toEqual({
        isKnown: true,
        source: 'provider',
        totalBytes: 1000,
        usedBytes: 250,
        availableBytes: 750,
      });
      expect(calls).toBe(3);
      expect(lastAuthHeader).toBe('Bearer fresh-token');
    } finally {
      globalThis.fetch = originalFetch;
      if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevClientId;
      if (prevClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevClientSecret;
      resetEnvCacheForTest();
    }
  });

  it('should attach global security headers, X-Request-Id, and normalized CORS on /api/*', async () => {
    const app = buildApp();
    const res = await app.request('https://cloudex.eu.cc/api/health', {
      headers: { origin: 'https://cloudex.eu.cc' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('access-control-allow-origin')).toBe('https://cloudex.eu.cc');

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    resetEnvCacheForTest();
    try {
      const prodRes = await app.request('https://cloudex.eu.cc/api/health', {
        headers: { origin: 'https://cloudex.eu.cc' },
      });
      expect(prodRes.headers.get('strict-transport-security')).toContain('max-age=');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      resetEnvCacheForTest();
    }
  });
});
