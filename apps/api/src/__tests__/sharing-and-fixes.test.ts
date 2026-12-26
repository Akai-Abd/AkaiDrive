import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

const mockDbState = vi.hoisted(() => ({
  sessionRow: {
    userId: '11111111-1111-4111-8111-111111111111',
    name: 'Tester',
    email: 'tester@example.com',
    role: 'user' as 'admin' | 'user',
    driveAccessStatus: 'none' as 'none' | 'pending' | 'approved' | 'rejected',
    driveAccessEmail: null as string | null,
    driveAccessRequestedAt: null as Date | null,
    driveAccessReviewedAt: null as Date | null,
    routingPolicy: 'most_available' as const,
    minFreeReserveBytes: 0,
    emailVerifiedAt: new Date(),
  } as Record<string, unknown> | null,
  selectQueue: [] as Array<unknown[]>,
  shareRow: null as Record<string, unknown> | null,
  deleteCalls: 0,
  insertCalls: 0,
  updateCalls: 0,
  deletedUsers: [{ id: '22222222-2222-4222-8222-222222222222', email: 'victim@example.com' }] as Array<
    Record<string, unknown>
  >,
  updatedUsers: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'user@example.com',
      name: 'User',
      driveAccessStatus: 'approved',
      driveAccessEmail: 'user.drive@gmail.com',
      driveAccessReviewedAt: new Date(),
    },
  ] as Array<Record<string, unknown>>,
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
    select: vi.fn(() => {
      if (mockDbState.selectQueue.length > 0) {
        return makeChain(mockDbState.selectQueue.shift()!);
      }
      if (mockDbState.shareRow !== null) {
        return makeChain([mockDbState.shareRow]);
      }
      return makeChain(mockDbState.sessionRow ? [mockDbState.sessionRow] : []);
    }),
    update: vi.fn((_table?: unknown) => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(() => {
          mockDbState.updateCalls += 1;
          return {
            returning: vi.fn(async () =>
              mockDbState.updatedUsers.map((u) => ({ ...u, ...vals })),
            ),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
          };
        }),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        mockDbState.insertCalls += 1;
        return {
          returning: vi.fn(async () => [
            {
              id: '55555555-5555-4555-8555-555555555555',
              name: vals.name ?? 'User',
              email: vals.email ?? 'newuser@example.com',
              role: 'user',
              emailVerifiedAt: vals.emailVerifiedAt ?? null,
              routingPolicy: 'most_available',
              minFreeReserveBytes: 0,
            },
          ]),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
        };
      }),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => {
        mockDbState.deleteCalls += 1;
        return {
          returning: vi.fn(async () => mockDbState.deletedUsers),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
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

import { createRequire } from 'node:module';
import type { SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { getPreviewKind, resolvePreviewMime } from '@akaidrive/shared';
import { buildApp } from '../app.js';
import type { Database } from '../db/index.js';
import { encryptSecret, hashPassword } from '../lib/crypto.js';
import { escapeIlike, isValidUuid } from '../lib/validation.js';
import { GoogleDriveAdapter } from '../providers/google-drive.js';
import {
  buildFileStreamResponse,
  getUserAccessForFolder,
  signShareUnlockCookie,
  verifyShareUnlockCookie,
} from '../services/sharing.js';
import type { AppHono } from '../types/hono.js';

async function injectReq(
  app: AppHono,
  opts: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    payload?: unknown;
  },
) {
  const headers = new Headers(opts.headers);
  if (opts.cookies) {
    const cookieStr = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    headers.set('cookie', cookieStr);
  }
  let body: string | undefined;
  if (opts.payload !== undefined) {
    body = JSON.stringify(opts.payload);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  }
  const res = await app.request(opts.url, { method: opts.method, headers, body });
  const setCookies =
    typeof (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : [];
  const text = await res.text();
  return {
    statusCode: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    cookies: setCookies.map((raw) => ({ name: raw.split('=')[0] })),
    json: () => JSON.parse(text),
  };
}

describe('Validation, Drive retry, and Sharing integration', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    mockDbState.sessionRow = {
      userId: '11111111-1111-4111-8111-111111111111',
      name: 'Tester',
      email: 'tester@example.com',
      role: 'user',
      driveAccessStatus: 'none',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };
    mockDbState.selectQueue = [];
    mockDbState.shareRow = null;
    mockDbState.insertCalls = 0;
    mockDbState.updateCalls = 0;
    mockDbState.deletedUsers = [{ id: '22222222-2222-4222-8222-222222222222', email: 'victim@example.com' }];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should validate UUIDs and escape SQL LIKE wildcards', () => {
    expect(isValidUuid('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(escapeIlike('100%_test\\file')).toBe('100\\%\\_test\\\\file');
  });

  it('should verify share unlock cookies and invalidate them if password hash changes', async () => {
    const cookie = await signShareUnlockCookie('share-1', 'pbkdf2:50000:salt:hashA');
    expect(await verifyShareUnlockCookie(cookie, 'share-1', 'pbkdf2:50000:salt:hashA')).toBe(true);
    expect(await verifyShareUnlockCookie(cookie, 'share-1', 'pbkdf2:50000:salt:hashB')).toBe(false);
    expect(await verifyShareUnlockCookie(`${cookie}x`, 'share-1', 'pbkdf2:50000:salt:hashA')).toBe(false);
  });

  it('should support unknown totalBytes in Drive uploadChunk and retry transient 503 errors', async () => {
    let calls = 0;
    const seenRanges: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls += 1;
        const headers = init?.headers as Record<string, string>;
        if (headers['Content-Range']) seenRanges.push(headers['Content-Range']);
        if (calls === 1) {
          return new Response('temp outage', { status: 503 });
        }
        if (calls === 2) {
          return new Response(null, { status: 308 });
        }
        return new Response(
          JSON.stringify({ id: 'drv-1', name: 'x.bin', mimeType: 'application/octet-stream', size: '8' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const adapter = new GoogleDriveAdapter(
      'acc-1',
      { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 300_000 },
      null,
    );

    await adapter.uploadChunk({
      providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=1',
      partNumber: 1,
      startByte: 0,
      totalBytes: null,
      chunk: new Uint8Array(5),
      isFinal: false,
    });

    const finalRes = await adapter.uploadChunk({
      providerUploadId: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=1',
      partNumber: 2,
      startByte: 5,
      totalBytes: null,
      chunk: new Uint8Array(3),
      isFinal: true,
    });

    expect(calls).toBe(3);
    expect(seenRanges).toEqual(['bytes 0-4/*', 'bytes 0-4/*', 'bytes 5-7/8']);
    expect(finalRes.completedProviderFile?.providerFileId).toBe('drv-1');
  });

  it('should reject invalid UUIDs with 400 and reject bulk move to unowned folder with 404', async () => {
    const app = buildApp();
    mockDbState.selectQueue = [[mockDbState.sessionRow!]];
    const badIdRes = await injectReq(app, {
      method: 'GET',
      url: '/api/files/not-a-uuid/content',
      cookies: { akd_session: 'session-token' },
    });
    expect(badIdRes.statusCode).toBe(400);

    mockDbState.selectQueue = [
      [mockDbState.sessionRow!],
      [{ id: '22222222-2222-4222-8222-222222222222' }],
      [],
    ];

    const bulkMoveRes = await injectReq(app, {
      method: 'POST',
      url: '/api/files/bulk',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: {
        action: 'move',
        fileIds: ['22222222-2222-4222-8222-222222222222'],
        folderId: '33333333-3333-4333-8333-333333333333',
      },
    });
    expect(bulkMoveRes.statusCode).toBe(404);
  });

  it('should enforce password lock and download restrictions on public share routes', async () => {
    mockDbState.sessionRow = null;
    const pwHash = await hashPassword('secret1234');
    mockDbState.shareRow = {
      id: '44444444-4444-4444-8444-444444444444',
      ownerId: '11111111-1111-4111-8111-111111111111',
      fileId: '22222222-2222-4222-8222-222222222222',
      folderId: null,
      passwordHash: pwHash,
      allowDownload: false,
      expiresAt: null,
      isActive: true,
    };

    const app = buildApp();

    const lockedRes = await injectReq(app, {
      method: 'GET',
      url: '/api/public/shares/akd_sh_testtoken',
    });
    expect(lockedRes.statusCode).toBe(200);
    expect(lockedRes.json().data.locked).toBe(true);

    const wrongPwRes = await injectReq(app, {
      method: 'POST',
      url: '/api/public/shares/akd_sh_testtoken/unlock',
      payload: { password: 'wrong' },
    });
    expect(wrongPwRes.statusCode).toBe(403);

    const unlockRes = await injectReq(app, {
      method: 'POST',
      url: '/api/public/shares/akd_sh_testtoken/unlock',
      payload: { password: 'secret1234' },
    });
    expect(unlockRes.statusCode).toBe(200);
    expect(unlockRes.cookies.some((c) => c.name === 'akd_share_44444444-4444-4444-8444-444444444444')).toBe(
      true,
    );
  });

  it('should untrash Google Drive files via setTrashed(false) and preserve trashed flag in listChanges', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/changes?')) {
        return new Response(
          JSON.stringify({
            newStartPageToken: 'tok-2',
            changes: [
              {
                fileId: 'drv-binned',
                removed: false,
                file: {
                  id: 'drv-binned',
                  name: 'binned.txt',
                  mimeType: 'text/plain',
                  size: '10',
                  trashed: true,
                  parents: ['root-1'],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ id: 'root-1', trashed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new GoogleDriveAdapter(
      'acc-1',
      { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 300_000 },
      'root-1',
    );

    const { changes } = await adapter.listChanges('tok-1');
    expect(changes).toHaveLength(1);
    expect(changes[0].removed).toBe(false);
    expect(changes[0].file?.trashed).toBe(true);

    await adapter.setTrashed('drv-binned', false);
    const patchCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH');
    expect(patchCall?.[0]).toContain('/files/drv-binned');
    expect(patchCall?.[1]?.body).toBe(JSON.stringify({ trashed: false }));

    await adapter.setTrashed('drv-binned', true);
    const trashCall = fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')[1];
    expect(trashCall?.[0]).toContain('/files/drv-binned');
    expect(trashCall?.[1]?.body).toBe(JSON.stringify({ trashed: true }));
  });

  it('should resolve preview kinds from filename extensions when mimeType is generic', () => {
    expect(getPreviewKind('application/octet-stream', 'clip.mp4')).toBe('video');
    expect(resolvePreviewMime('application/octet-stream', 'clip.mp4')).toBe('video/mp4');
    expect(getPreviewKind('application/octet-stream', 'notes.md')).toBe('text');
    expect(getPreviewKind('application/octet-stream', 'song.mp3')).toBe('audio');
    expect(getPreviewKind('application/pdf', 'doc.pdf')).toBe('pdf');
    expect(
      getPreviewKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'report.docx'),
    ).toBe('other');
  });

  it('should sanitize unsafe inline Content-Type headers and add CSP sandbox', () => {
    const makeStream = () => new ReadableStream<Uint8Array>({ start: (c) => c.close() });

    const xmlRes = buildFileStreamResponse(
      { name: 'payload.xml', mimeType: 'text/xml' },
      { stream: makeStream(), status: 200, contentType: 'text/xml; charset=utf-8' },
      { wantsDownload: false },
    );
    expect(xmlRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(xmlRes.headers.get('content-security-policy')).toBe('sandbox');

    const mismatchRes = buildFileStreamResponse(
      { name: 'notes.txt', mimeType: 'text/plain' },
      { stream: makeStream(), status: 200, contentType: 'text/html; charset=utf-8' },
      { wantsDownload: false },
    );
    expect(mismatchRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(mismatchRes.headers.get('content-security-policy')).toBe('sandbox');

    const pdfRes = buildFileStreamResponse(
      { name: 'doc.pdf', mimeType: 'application/pdf' },
      { stream: makeStream(), status: 200, contentType: 'application/pdf' },
      { wantsDownload: false },
    );
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('content-security-policy')).toBeNull();
  });

  it('should clear activity log and support bulk permanent delete', async () => {
    const app = buildApp();
    mockDbState.selectQueue = [[mockDbState.sessionRow!]];
    const clearRes = await injectReq(app, {
      method: 'DELETE',
      url: '/api/activities',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().data.cleared).toBe(true);

    mockDbState.selectQueue = [
      [mockDbState.sessionRow!],
      [
        {
          id: '22222222-2222-4222-8222-222222222222',
          storageAccountId: '33333333-3333-4333-8333-333333333333',
          providerFileId: 'drv-1',
        },
      ],
      [{ id: '33333333-3333-4333-8333-333333333333', provider: 'google_drive', status: 'disconnected' }],
    ];
    const bulkDelRes = await injectReq(app, {
      method: 'POST',
      url: '/api/files/bulk',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: {
        action: 'permanent_delete',
        fileIds: ['22222222-2222-4222-8222-222222222222'],
      },
    });
    expect(bulkDelRes.statusCode).toBe(200);
    expect(bulkDelRes.json().data.affected).toBe(1);
  });

  it('should require email verification without auto-login when email_verification_required is enabled', async () => {
    mockDbState.sessionRow = null;
    mockDbState.selectQueue = [
      [],
      [{ key: 'email_verification_required', valueEncrypted: 'true', isSecret: false }],
      [
        {
          id: '55555555-5555-4555-8555-555555555555',
          name: 'New User',
          email: 'newuser@example.com',
          role: 'user',
          emailVerifiedAt: null,
          routingPolicy: 'most_available',
          minFreeReserveBytes: 0,
        },
      ],
    ];

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        name: 'New User',
        email: 'newuser@example.com',
        password: 'Password123!',
        passwordConfirmation: 'Password123!',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.verificationRequired).toBe(true);
    expect(res.json().data.user.emailVerified).toBe(false);
    expect(res.cookies.some((c) => c.name === 'akd_session')).toBe(false);
  });

  it('should allow admin to remove another user but block self-removal and non-admins', async () => {
    const app = buildApp();
    const targetId = '22222222-2222-4222-8222-222222222222';

    const forbiddenRes = await injectReq(app, {
      method: 'DELETE',
      url: `/api/admin/users/${targetId}`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    mockDbState.sessionRow = { ...mockDbState.sessionRow!, role: 'admin' };
    const selfRes = await injectReq(app, {
      method: 'DELETE',
      url: `/api/admin/users/${mockDbState.sessionRow.userId}`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
    });
    expect(selfRes.statusCode).toBe(400);

    const okRes = await injectReq(app, {
      method: 'DELETE',
      url: `/api/admin/users/${targetId}`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data).toEqual({ removed: true, id: targetId });

    mockDbState.deletedUsers = [];
    const missingRes = await injectReq(app, {
      method: 'DELETE',
      url: `/api/admin/users/${targetId}`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it('should enforce Drive access request and admin approval before connecting Google Drive', async () => {
    const app = buildApp();
    const targetId = '22222222-2222-4222-8222-222222222222';

    const blockedRes = await injectReq(app, {
      method: 'GET',
      url: '/api/auth/google/start?mode=connect_drive',
      cookies: { akd_session: 'session-token' },
    });
    expect(blockedRes.statusCode).toBe(302);
    expect(blockedRes.headers.location).toContain('/storage?error=');
    expect(blockedRes.headers.location).toContain('Admin%20approval%20is%20required');

    const reqRes = await injectReq(app, {
      method: 'POST',
      url: '/api/storage-accounts/request-access',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: { email: 'MyDrive@Gmail.com' },
    });
    expect(reqRes.statusCode).toBe(200);
    expect(reqRes.json().data.driveAccessStatus).toBe('pending');
    expect(reqRes.json().data.driveAccessEmail).toBe('mydrive@gmail.com');

    const nonAdminApprove = await injectReq(app, {
      method: 'PATCH',
      url: `/api/admin/users/${targetId}/drive-access`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: { status: 'approved' },
    });
    expect(nonAdminApprove.statusCode).toBe(403);

    mockDbState.sessionRow = { ...mockDbState.sessionRow!, role: 'admin' };
    const approveRes = await injectReq(app, {
      method: 'PATCH',
      url: `/api/admin/users/${targetId}/drive-access`,
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: { status: 'approved' },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().data.driveAccessStatus).toBe('approved');

    mockDbState.sessionRow = {
      ...mockDbState.sessionRow!,
      role: 'user',
      driveAccessStatus: 'approved',
    };
    const approvedStart = await injectReq(app, {
      method: 'GET',
      url: '/api/auth/google/start?mode=connect_drive',
      cookies: { akd_session: 'session-token' },
    });
    expect(approvedStart.statusCode).toBe(302);
    expect(approvedStart.headers.location).not.toContain('Admin%20approval%20is%20required');
  });

  it('should require email confirmation on Google registration when email_verification_required is enabled', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [],
      [],
      [{ key: 'email_verification_required', valueEncrypted: 'true', isSecret: false }],
      [
        {
          id: '55555555-5555-4555-8555-555555555555',
          name: 'Google User',
          email: 'googleuser@gmail.com',
          role: 'user',
          emailVerifiedAt: null,
        },
      ],
      [],
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            sub: 'gsub-1',
            email: 'googleuser@gmail.com',
            name: 'Google User',
            email_verified: true,
          }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'n1',
        mode: 'login',
        includeDriveScope: false,
        userId: null,
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'n1' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(
      'http://localhost:5173/login?verifyPending=1&email=googleuser%40gmail.com',
    );
    expect(res.cookies.some((c) => c.name === 'akd_session')).toBe(false);
  });

  it('should refuse silent Google OAuth linking to an existing password account', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [], // googleSubjectId lookup misses
      [
        {
          id: '66666666-6666-4666-8666-666666666666',
          name: 'Victim',
          email: 'victim@gmail.com',
          role: 'user',
          passwordHash: 'pbkdf2:10000:aa:bb',
          googleSubjectId: null,
          emailVerifiedAt: new Date(),
        },
      ], // email lookup hits existing password account
      [{ key: 'email_verification_required', valueEncrypted: 'false', isSecret: false }],
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            sub: 'gsub-victim',
            email: 'victim@gmail.com',
            name: 'Victim',
            email_verified: true,
          }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'nonce-link',
        mode: 'login',
        includeDriveScope: false,
        userId: null,
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'nonce-link' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('error=');
    expect(res.cookies.some((c) => c.name === 'akd_session')).toBe(false);
  });

  it('should revoke other sessions when changing password', async () => {
    const pwHash = await hashPassword('old-password-123');
    mockDbState.deleteCalls = 0;
    mockDbState.selectQueue = [
      [mockDbState.sessionRow!], // requireSession
      [
        {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'tester@example.com',
          passwordHash: pwHash,
        },
      ], // user lookup
    ];

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'POST',
      url: '/api/auth/change-password',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      cookies: { akd_session: 'current-session-token' },
      payload: {
        currentPassword: 'old-password-123',
        newPassword: 'new-password-456',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(mockDbState.deleteCalls).toBe(1);
  });

  it('should reject Google OAuth login when email_verified claim is missing', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [], // googleSubjectId lookup misses
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            sub: 'gsub-missing-verified',
            email: 'unverified@gmail.com',
            name: 'NoFlag',
          }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'nonce-missing-ev',
        mode: 'login',
        includeDriveScope: false,
        userId: null,
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'nonce-missing-ev' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('error=unverified_google_email');
    expect(res.cookies.some((c) => c.name === 'akd_session')).toBe(false);
  });

  it('should resolve inherited folder permissions via recursive CTE with exact precedence and cycle safety', async () => {
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as typeof import('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE folders (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        parent_id TEXT,
        name TEXT NOT NULL,
        color TEXT,
        icon TEXT,
        deleted_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE permissions (
        id TEXT PRIMARY KEY,
        file_id TEXT,
        folder_id TEXT,
        grantee_user_id TEXT NOT NULL,
        invited_by_id TEXT NOT NULL,
        role TEXT NOT NULL,
        allow_download INTEGER NOT NULL DEFAULT 1,
        allow_delete INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    const insertFolder = sqlite.prepare(
      'INSERT INTO folders (id, user_id, parent_id, name, deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insertPerm = sqlite.prepare(
      'INSERT INTO permissions (id, file_id, folder_id, grantee_user_id, invited_by_id, role, allow_download, allow_delete, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
    );

    const owner = 'owner-1';
    const otherOwner = 'owner-2';
    const grantee = 'user-grantee';

    // Hierarchy: root -> mid -> child -> leaf
    insertFolder.run('f-root', owner, null, 'Root', null, now, now);
    insertFolder.run('f-mid', owner, 'f-root', 'Mid', null, now, now);
    insertFolder.run('f-child', owner, 'f-mid', 'Child', null, now, now);
    insertFolder.run('f-leaf', owner, 'f-child', 'Leaf', null, now, now);

    // Deleted ancestor breaks inheritance
    insertFolder.run('f-del-parent', owner, 'f-root', 'DeletedParent', now, now, now);
    insertFolder.run('f-under-del', owner, 'f-del-parent', 'UnderDeleted', null, now, now);

    // Foreign owner ancestor breaks inheritance
    insertFolder.run('f-foreign-parent', otherOwner, null, 'Foreign', null, now, now);
    insertFolder.run('f-under-foreign', owner, 'f-foreign-parent', 'UnderForeign', null, now, now);

    // Cycle: cyc-a <-> cyc-b
    insertFolder.run('f-cyc-a', owner, 'f-cyc-b', 'CycleA', null, now, now);
    insertFolder.run('f-cyc-b', owner, 'f-cyc-a', 'CycleB', null, now, now);

    // Deep chain exceeding depth cap (32 nodes: d-0 .. d-32, parent is d-(i+1))
    for (let i = 32; i >= 0; i -= 1) {
      insertFolder.run(`f-d-${i}`, owner, i < 32 ? `f-d-${i + 1}` : null, `D${i}`, null, now, now);
    }

    // Permissions
    insertPerm.run('p-root', 'f-root', grantee, owner, 'editor', 0, 1, now);
    insertPerm.run('p-mid', 'f-mid', grantee, owner, 'viewer', 0, 1, now);
    insertPerm.run('p-leaf-viewer', 'f-leaf', grantee, owner, 'viewer', 1, 0, now);
    insertPerm.run('p-leaf-editor', 'f-leaf', grantee, owner, 'editor', 0, 0, now);
    insertPerm.run('p-foreign', 'f-foreign-parent', grantee, otherOwner, 'editor', 1, 1, now);
    insertPerm.run('p-deep', 'f-d-32', grantee, owner, 'viewer', 1, 0, now);

    const dialect = new SQLiteSyncDialect();
    const toSqlParams = (params: unknown[]) =>
      params.map((p) => (p instanceof Date ? p.getTime() : p)) as (string | number | null)[];

    const realDb = {
      select: () => ({
        from: () => ({
          where: (whereClause: SQL) => ({
            limit: async (limitCount: number) => {
              const compiled = dialect.sqlToQuery(whereClause);
              const rows = sqlite
                .prepare(`SELECT id, user_id, parent_id, name, color, icon, deleted_at, created_at, updated_at FROM folders WHERE ${compiled.sql} LIMIT ?`)
                .all(...toSqlParams(compiled.params), limitCount) as Array<Record<string, unknown>>;
              return rows.map((r) => ({
                id: r.id,
                userId: r.user_id,
                parentId: r.parent_id,
                name: r.name,
                color: r.color,
                icon: r.icon,
                deletedAt: r.deleted_at ? new Date(Number(r.deleted_at)) : null,
                createdAt: new Date(Number(r.created_at)),
                updatedAt: new Date(Number(r.updated_at)),
              }));
            },
          }),
        }),
      }),
      all: async <T>(query: SQL): Promise<T[]> => {
        const compiled = dialect.sqlToQuery(query);
        return sqlite.prepare(compiled.sql).all(...toSqlParams(compiled.params)) as T[];
      },
    };

    const db = realDb as unknown as Database;

    // Owner always gets full owner access
    expect((await getUserAccessForFolder(owner, 'f-child', db))?.access).toEqual({
      role: 'owner',
      allowDownload: true,
      allowDelete: true,
    });

    // Root grant forces editor allowDownload=true and preserves allowDelete=true
    expect((await getUserAccessForFolder(grantee, 'f-root', db))?.access).toEqual({
      role: 'editor',
      allowDownload: true,
      allowDelete: true,
    });

    // Closest ancestor (f-mid viewer) overrides grandparent (f-root editor) and forces allowDelete=false
    expect((await getUserAccessForFolder(grantee, 'f-child', db))?.access).toEqual({
      role: 'viewer',
      allowDownload: false,
      allowDelete: false,
    });

    // Tie on same folder prefers editor over viewer
    expect((await getUserAccessForFolder(grantee, 'f-leaf', db))?.access).toEqual({
      role: 'editor',
      allowDownload: true,
      allowDelete: false,
    });

    // Deleted ancestor breaks inheritance to root
    expect(await getUserAccessForFolder(grantee, 'f-under-del', db)).toBeNull();
    // Deleted target folder returns null
    expect(await getUserAccessForFolder(owner, 'f-del-parent', db)).toBeNull();
    // Foreign owner ancestor breaks inheritance
    expect(await getUserAccessForFolder(grantee, 'f-under-foreign', db)).toBeNull();
    // Cycle terminates cleanly without matching non-existent permission
    expect(await getUserAccessForFolder(grantee, 'f-cyc-a', db)).toBeNull();
    // Unrelated user gets null
    expect(await getUserAccessForFolder('stranger', 'f-root', db)).toBeNull();
    // Depth 31 reaches f-d-32; depth 32 exceeds 32-node cap
    expect((await getUserAccessForFolder(grantee, 'f-d-1', db))?.access).toEqual({
      role: 'viewer',
      allowDownload: true,
      allowDelete: false,
    });
    expect(await getUserAccessForFolder(grantee, 'f-d-0', db)).toBeNull();

    sqlite.close();
  });

  it('should forward valid login_hint on connect_drive start and ignore invalid values', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = {
      ...mockDbState.sessionRow!,
      role: 'user',
      driveAccessStatus: 'approved',
    };
    mockDbState.selectQueue = [
      [mockDbState.sessionRow!],
      [],
      [],
      [],
    ];

    const app = buildApp();
    const withHint = await injectReq(app, {
      method: 'GET',
      url: '/api/auth/google/start?mode=connect_drive&login_hint=levisdavid555%40gmail.com',
      cookies: { akd_session: 'session-token' },
    });
    expect(withHint.statusCode).toBe(302);
    expect(new URL(withHint.headers.location).searchParams.get('login_hint')).toBe(
      'levisdavid555@gmail.com',
    );

    mockDbState.selectQueue = [
      [mockDbState.sessionRow!],
      [],
      [],
      [],
    ];
    const invalidHint = await injectReq(app, {
      method: 'GET',
      url: '/api/auth/google/start?mode=connect_drive&login_hint=not-an-email',
      cookies: { akd_session: 'session-token' },
    });
    expect(invalidHint.statusCode).toBe(302);
    expect(new URL(invalidHint.headers.location).searchParams.get('login_hint')).toBeNull();
  });

  it('should reject connect_drive callback when Google omits refresh_token for a new account', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [{ role: 'user', driveAccessStatus: 'approved' }],
      [], // no existing storage account
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'tok-no-refresh',
              expires_in: 3600,
              scope: 'openid email profile https://www.googleapis.com/auth/drive',
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            sub: 'gsub-drive-new',
            email: 'levisdavid555@gmail.com',
            name: 'Levi',
            email_verified: true,
          }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'nonce-no-rt-new',
        mode: 'connect_drive',
        includeDriveScope: true,
        userId: '11111111-1111-4111-8111-111111111111',
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'nonce-no-rt-new' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('http://localhost:5173/storage?error=');
    expect(decodeURIComponent(res.headers.location)).toContain('refresh token');
    expect(mockDbState.insertCalls).toBe(0);
    expect(mockDbState.updateCalls).toBe(0);
  });

  it('should reject connect_drive callback when Google omits refresh_token for a disconnected account', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    const emptyCreds = await encryptSecret('{}', process.env.ENCRYPTION_KEY!);
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [{ role: 'user', driveAccessStatus: 'approved' }],
      [
        {
          id: '77777777-7777-4777-8777-777777777777',
          status: 'disconnected',
          credentialsEncrypted: emptyCreds,
          rootFolderId: 'root-1',
        },
      ],
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'tok-no-refresh',
              expires_in: 3600,
              scope: 'openid email profile https://www.googleapis.com/auth/drive',
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            sub: 'gsub-drive-disc',
            email: 'levisdavid555@gmail.com',
            name: 'Levi',
            email_verified: true,
          }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'nonce-no-rt-disc',
        mode: 'connect_drive',
        includeDriveScope: true,
        userId: '11111111-1111-4111-8111-111111111111',
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'nonce-no-rt-disc' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('http://localhost:5173/storage?error=');
    expect(decodeURIComponent(res.headers.location)).toContain('refresh token');
    expect(mockDbState.updateCalls).toBe(0);
  });

  it('should allow connect_drive callback without refresh_token when existing account retains one', async () => {
    process.env.GOOGLE_CLIENT_ID = 'gid';
    process.env.GOOGLE_CLIENT_SECRET = 'gsec';
    resetEnvCacheForTest();
    mockDbState.sessionRow = null;
    const validCreds = await encryptSecret(
      JSON.stringify({
        accessToken: 'old-tok',
        refreshToken: 'existing-refresh-token',
        expiresAt: Date.now() - 10_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );
    mockDbState.selectQueue = [
      [],
      [],
      [],
      [{ role: 'user', driveAccessStatus: 'approved' }],
      [
        {
          id: '77777777-7777-4777-8777-777777777777',
          status: 'auth_expired',
          credentialsEncrypted: validCreds,
          rootFolderId: 'root-1',
        },
      ],
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'new-tok',
              expires_in: 3600,
              scope: 'openid email profile https://www.googleapis.com/auth/drive',
            }),
            { status: 200 },
          );
        }
        if (u.includes('openidconnect.googleapis.com/v1/userinfo')) {
          return new Response(
            JSON.stringify({
              sub: 'gsub-drive-keep',
              email: 'levisdavid555@gmail.com',
              name: 'Levi',
              email_verified: true,
            }),
            { status: 200 },
          );
        }
        if (u.includes('drive/v3/files/root-1')) {
          return new Response(JSON.stringify({ id: 'root-1', trashed: false }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ storageQuota: { limit: '1000', usage: '100' } }),
          { status: 200 },
        );
      }),
    );

    const state = await encryptSecret(
      JSON.stringify({
        nonce: 'nonce-keep-rt',
        mode: 'connect_drive',
        includeDriveScope: true,
        userId: '11111111-1111-4111-8111-111111111111',
        exp: Date.now() + 60_000,
      }),
      process.env.ENCRYPTION_KEY!,
    );

    const app = buildApp();
    const res = await injectReq(app, {
      method: 'GET',
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
      cookies: { akd_oauth_state: 'nonce-keep-rt' },
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('http://localhost:5173/storage');
    expect(mockDbState.updateCalls).toBeGreaterThan(0);
  });
});
