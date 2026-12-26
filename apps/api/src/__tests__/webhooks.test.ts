import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';

const mockState = vi.hoisted(() => ({
  selectQueue: [] as Array<unknown[]>,
  selectTables: [] as unknown[],
  insertValues: [] as Array<Record<string, unknown>>,
  updateValues: [] as Array<Record<string, unknown>>,
  deleteCount: 0,
  deleteWhereSql: [] as string[],
  deleteReturn: [] as Array<{ id: string }>,
  lastWhereSql: '',
  lastLimitArg: undefined as number | undefined,
}));

vi.mock('../db/index.js', async () => {
  const { SQLiteSyncDialect } = await import('drizzle-orm/sqlite-core');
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
            mockState.lastWhereSql = dialect.sqlToQuery(
              clause as Parameters<typeof dialect.sqlToQuery>[0],
            ).sql;
          } catch {
            // ignore non-SQL mocks
          }
        }
        return chain;
      }),
      orderBy: vi.fn(() => chain),
      limit: vi.fn((n: number) => {
        mockState.lastLimitArg = n;
        return chain;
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
          id: (vals.id as string | undefined) ?? '44444444-4444-4444-8444-444444444444',
          createdAt: vals.createdAt ?? new Date('2026-01-01T00:00:00Z'),
          updatedAt: vals.updatedAt ?? new Date('2026-01-01T00:00:00Z'),
          lastStatusCode: null,
          lastDeliveredAt: null,
          ...vals,
        };
        mockState.insertValues.push(created);
        return {
          returning: vi.fn(async () => [created]),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve([created]).then(resolve),
        };
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => {
        mockState.updateValues.push(vals);
        const updated = {
          id: '22222222-2222-2222-8222-222222222222',
          userId: '11111111-1111-4111-8111-111111111111',
          name: 'Deploy Hook',
          url: 'https://hooks.example.com/akaidrive',
          secretEncrypted: 'encrypted',
          eventsJson: ['file.uploaded'],
          isEnabled: true,
          lastStatusCode: null,
          lastDeliveredAt: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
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
      where: vi.fn((clause?: unknown) => {
        mockState.deleteCount += 1;
        if (clause) {
          try {
            mockState.deleteWhereSql.push(
              dialect.sqlToQuery(clause as Parameters<typeof dialect.sqlToQuery>[0]).sql,
            );
          } catch {
            // ignore non-SQL mocks
          }
        }
        return {
          returning: vi.fn(async () => mockState.deleteReturn),
          then: (resolve: (v: unknown[]) => void) =>
            Promise.resolve(mockState.deleteReturn).then(resolve),
        };
      }),
    })),
  };

  return {
    getDb: () => db,
    ensureOldestAdmin: vi.fn(async () => undefined),
  };
});

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

import { buildApp } from '../app.js';
import {
  dispatchWebhookEvent,
  signWebhookPayload,
  validateWebhookUrl,
} from '../services/webhooks.js';

const TEST_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const HOOK_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_HEADERS = {
  cookie: 'akd_session=test-session-token',
  origin: 'http://localhost:5173',
  'content-type': 'application/json',
};

const AUTH_ROW = {
  userId: USER_ID,
  name: 'Test User',
  email: 'test@example.com',
  role: 'user',
  driveAccessStatus: 'approved',
  driveAccessEmail: 'test@gmail.com',
  driveAccessRequestedAt: null,
  driveAccessReviewedAt: new Date('2026-01-01T00:00:00Z'),
  routingPolicy: 'most_available',
  minFreeReserveBytes: 0,
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
};

function makeHookRow(overrides: Record<string, unknown> = {}) {
  return {
    id: HOOK_ID,
    userId: USER_ID,
    name: 'CI Hook',
    url: 'https://hooks.example.com/akaidrive',
    secretEncrypted: '',
    eventsJson: ['file.uploaded'],
    isEnabled: true,
    lastStatusCode: null,
    lastDeliveredAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Outbound webhooks', () => {
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'test-session-secret-0123456789';
    process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.selectQueue = [];
    mockState.selectTables = [];
    mockState.insertValues = [];
    mockState.updateValues = [];
    mockState.deleteCount = 0;
    mockState.deleteWhereSql = [];
    mockState.deleteReturn = [];
    mockState.lastWhereSql = '';
    mockState.lastLimitArg = undefined;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('validateWebhookUrl (SSRF guard)', () => {
    it('should reject HTTP, loopback, private IP, link-local, metadata, IPv6-mapped, obfuscated IPv4, and userinfo URLs', () => {
      for (const bad of [
        'http://example.com/hook',
        'ftp://example.com/hook',
        'not-a-url',
        'https://localhost/hook',
        'https://sub.localhost/hook',
        'https://localhost./hook',
        'https://printer.local/hook',
        'https://metadata.google.internal/computeMetadata/v1/',
        'https://127.0.0.1/hook',
        'https://127.0.0.2:8443/hook',
        'https://0.0.0.0/hook',
        'https://10.0.0.5/hook',
        'https://172.16.0.1/hook',
        'https://172.31.255.254/hook',
        'https://192.168.1.1/hook',
        'https://169.254.169.254/latest/meta-data',
        'https://100.64.0.1/hook',
        'https://224.0.0.1/hook',
        'https://240.0.0.1/hook',
        'https://2130706433/hook',
        'https://0x7f000001/hook',
        'https://0177.0.0.1/hook',
        'https://[::1]/hook',
        'https://[::]/hook',
        'https://[fc00::1]/hook',
        'https://[fd12:3456::1]/hook',
        'https://[fe80::1]/hook',
        'https://[ff02::1]/hook',
        'https://[::ffff:127.0.0.1]/hook',
        'https://[::ffff:7f00:1]/hook',
        'https://[::ffff:169.254.169.254]/hook',
        'https://[::ffff:10.0.0.1]/hook',
        'https://[::ffff:192.168.1.10]/hook',
        'https://[64:ff9b::127.0.0.1]/hook',
        'https://user:pass@example.com/hook',
        'https://user@example.com/hook',
      ]) {
        expect(validateWebhookUrl(bad).ok, `expected ${bad} to be rejected`).toBe(false);
      }

      expect(validateWebhookUrl('https://hooks.example.com/akaidrive').ok).toBe(true);
      expect(validateWebhookUrl('https://172.32.0.1/hook').ok).toBe(true);
    });
  });

  describe('signWebhookPayload', () => {
    it('should produce deterministic HMAC-SHA256 signature header matching WebCrypto', async () => {
      const body = '{"ok":true}';
      const sig = await signWebhookPayload(1700000000, body, 'test-secret');
      expect(sig).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);

      const sig2 = await signWebhookPayload(1700000000, body, 'test-secret');
      expect(sig2).toBe(sig);

      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode('test-secret'),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const digest = await crypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(`1700000000.${body}`),
      );
      const expectedHex = Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      expect(sig).toBe(`t=1700000000,v1=${expectedHex}`);
    });
  });

  describe('dispatchWebhookEvent', () => {
    it('should POST signed payload with redirect manual, record success delivery, and prune old deliveries', async () => {
      const secret = 'whsec_testsecret1234567890';
      const secretEncrypted = await encryptSecret(secret, TEST_ENC_KEY);
      mockState.selectQueue = [[makeHookRow({ secretEncrypted, eventsJson: ['file.uploaded'] })]];

      const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1', name: 'doc.pdf' });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://hooks.example.com/akaidrive');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeDefined();

      const headers = new Headers(init.headers);
      expect(headers.get('content-type')).toBe('application/json');
      expect(headers.get('user-agent')).toBe('AkaiDrive-Webhooks/1.0');
      expect(headers.get('x-akaidrive-event')).toBe('file.uploaded');
      expect(headers.get('x-akaidrive-delivery')).toBeTruthy();

      const sigHeader = headers.get('x-akaidrive-signature') ?? '';
      const tsMatch = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sigHeader);
      expect(tsMatch).not.toBeNull();
      const expectedSig = await signWebhookPayload(Number(tsMatch![1]), String(init.body), secret);
      expect(sigHeader).toBe(expectedSig);

      expect(mockState.insertValues).toHaveLength(1);
      expect(mockState.insertValues[0]).toMatchObject({
        webhookId: HOOK_ID,
        event: 'file.uploaded',
        status: 'success',
        responseCode: 200,
        errorMessage: null,
      });
      expect(mockState.updateValues[0]).toMatchObject({ lastStatusCode: 200 });
      expect(mockState.deleteCount).toBe(1);
      expect(mockState.deleteWhereSql[0]).toContain('not in');
    });

    it('should record failure delivery without throwing when remote fetch fails', async () => {
      const secretEncrypted = await encryptSecret('whsec_secret', TEST_ENC_KEY);
      mockState.selectQueue = [[makeHookRow({ secretEncrypted, eventsJson: ['file.uploaded'] })]];
      globalThis.fetch = vi.fn(async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch;

      await expect(
        dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1' }),
      ).resolves.toBeUndefined();

      expect(mockState.insertValues).toHaveLength(1);
      expect(mockState.insertValues[0]).toMatchObject({
        webhookId: HOOK_ID,
        event: 'file.uploaded',
        status: 'failure',
        responseCode: null,
        errorMessage: 'network down',
      });
    });

    it('should reject 302 redirects as failures without following them', async () => {
      const secretEncrypted = await encryptSecret('whsec_secret', TEST_ENC_KEY);
      mockState.selectQueue = [[makeHookRow({ secretEncrypted, eventsJson: ['file.uploaded'] })]];
      const fetchMock = vi.fn(
        async () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/' } }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1' });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mockState.insertValues[0]).toMatchObject({
        status: 'failure',
        responseCode: 302,
      });
      expect(String(mockState.insertValues[0].errorMessage)).toMatch(/redirect/i);
    });

    it('should re-validate stored webhook URL and block fetch on SSRF address', async () => {
      const secretEncrypted = await encryptSecret('whsec_secret', TEST_ENC_KEY);
      mockState.selectQueue = [
        [
          makeHookRow({
            url: 'https://169.254.169.254/latest/meta-data',
            secretEncrypted,
            eventsJson: ['file.uploaded'],
          }),
        ],
      ];
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1' });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockState.insertValues[0]).toMatchObject({
        status: 'failure',
        responseCode: null,
      });
    });

    it('should skip disabled webhooks and unsubscribed events', async () => {
      const secretEncrypted = await encryptSecret('whsec_secret', TEST_ENC_KEY);
      mockState.selectQueue = [
        [
          makeHookRow({ id: 'h-disabled', isEnabled: false, secretEncrypted, eventsJson: ['file.uploaded'] }),
          makeHookRow({ id: 'h-other', isEnabled: true, secretEncrypted, eventsJson: ['sync.conflict'] }),
        ],
      ];
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1' });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockState.insertValues).toHaveLength(0);
    });

    it('should record failure delivery without throwing when secret decryption fails', async () => {
      mockState.selectQueue = [[makeHookRow({ secretEncrypted: 'corrupt-ciphertext' })]];
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        dispatchWebhookEvent(USER_ID, 'file.uploaded', { fileId: 'file-1' }),
      ).resolves.toBeUndefined();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockState.insertValues[0]).toMatchObject({
        status: 'failure',
        responseCode: null,
      });
    });
  });

  describe('HTTP routes (/api/webhooks)', () => {
    it('should reject SSRF URLs on POST /api/webhooks', async () => {
      const app = buildApp();
      mockState.selectQueue = [[AUTH_ROW]];

      const res = await app.request('/api/webhooks', {
        method: 'POST',
        headers: SESSION_HEADERS,
        body: JSON.stringify({
          name: 'Bad Hook',
          url: 'https://127.0.0.1/hook',
          events: ['file.uploaded'],
        }),
      });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { success: boolean; error: { code: string } };
      expect(body.success).toBe(false);
    });

    it('should encrypt signing secret and return it once on POST /api/webhooks, never on GET', async () => {
      const app = buildApp();
      mockState.selectQueue = [[AUTH_ROW]];

      const createRes = await app.request('/api/webhooks', {
        method: 'POST',
        headers: SESSION_HEADERS,
        body: JSON.stringify({
          name: 'Deploy Hook',
          url: 'https://hooks.example.com/akaidrive',
          events: ['file.uploaded', 'file.uploaded', 'sync.conflict'],
        }),
      });

      expect(createRes.status).toBe(201);
      const createdBody = (await createRes.json()) as {
        success: true;
        data: Record<string, unknown>;
      };
      expect(String(createdBody.data.signingSecret)).toMatch(/^whsec_/);
      expect(createdBody.data).not.toHaveProperty('secretEncrypted');
      expect(createdBody.data.events).toEqual(['file.uploaded', 'sync.conflict']);

      const storedEncrypted = String(mockState.insertValues[0].secretEncrypted);
      expect(storedEncrypted).not.toContain('whsec_');
      expect(await decryptSecret(storedEncrypted, TEST_ENC_KEY)).toBe(createdBody.data.signingSecret);

      mockState.selectQueue = [[AUTH_ROW], [makeHookRow({ secretEncrypted: storedEncrypted })]];
      const listRes = await app.request('/api/webhooks', {
        headers: SESSION_HEADERS,
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        success: true;
        data: Array<Record<string, unknown>>;
      };
      expect(listBody.data[0]).not.toHaveProperty('signingSecret');
      expect(listBody.data[0]).not.toHaveProperty('secretEncrypted');
    });

    it('should update, test, list deliveries, and delete webhooks with ownership checks', async () => {
      const app = buildApp();
      const secretEncrypted = await encryptSecret('whsec_route_test', TEST_ENC_KEY);

      mockState.selectQueue = [[AUTH_ROW], [makeHookRow({ secretEncrypted })]];
      const patchRes = await app.request(`/api/webhooks/${HOOK_ID}`, {
        method: 'PATCH',
        headers: SESSION_HEADERS,
        body: JSON.stringify({ isEnabled: false, events: ['storage.low_quota'] }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        success: true;
        data: Record<string, unknown>;
      };
      expect(patchBody.data.isEnabled).toBe(false);
      expect(patchBody.data).not.toHaveProperty('secretEncrypted');

      globalThis.fetch = vi.fn(async () => new Response('ok', { status: 202 })) as unknown as typeof fetch;
      mockState.selectQueue = [[AUTH_ROW], [makeHookRow({ secretEncrypted })]];
      const testRes = await app.request(`/api/webhooks/${HOOK_ID}/test`, {
        method: 'POST',
        headers: SESSION_HEADERS,
      });
      expect(testRes.status).toBe(200);
      const testBody = (await testRes.json()) as {
        success: true;
        data: { status: string; responseCode: number };
      };
      expect(testBody.data.status).toBe('success');
      expect(testBody.data.responseCode).toBe(202);

      mockState.selectQueue = [
        [AUTH_ROW],
        [{ id: HOOK_ID }],
        [
          {
            id: 'del-1',
            webhookId: HOOK_ID,
            event: 'file.uploaded',
            status: 'success',
            responseCode: 200,
            errorMessage: null,
            durationMs: 42,
            createdAt: new Date('2026-01-01T00:00:00Z'),
          },
        ],
      ];
      const deliveriesRes = await app.request(`/api/webhooks/${HOOK_ID}/deliveries`, {
        headers: SESSION_HEADERS,
      });
      expect(deliveriesRes.status).toBe(200);
      const delBody = (await deliveriesRes.json()) as {
        success: true;
        data: Array<{ id: string }>;
      };
      expect(delBody.data[0].id).toBe('del-1');

      mockState.selectQueue = [[AUTH_ROW], []];
      const missingRes = await app.request(`/api/webhooks/${HOOK_ID}/deliveries`, {
        headers: SESSION_HEADERS,
      });
      expect(missingRes.status).toBe(404);

      mockState.selectQueue = [[AUTH_ROW]];
      mockState.deleteReturn = [{ id: HOOK_ID }];
      const deleteRes = await app.request(`/api/webhooks/${HOOK_ID}`, {
        method: 'DELETE',
        headers: SESSION_HEADERS,
      });
      expect(deleteRes.status).toBe(200);

      mockState.selectQueue = [[AUTH_ROW]];
      const badUuidRes = await app.request('/api/webhooks/not-a-uuid', {
        method: 'DELETE',
        headers: SESSION_HEADERS,
      });
      expect(badUuidRes.status).toBe(400);
    });
  });
});
