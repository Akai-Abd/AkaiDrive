import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  accounts: [] as Array<Record<string, unknown>>,
  usersById: new Map<string, { id: string; email: string; name: string }>(),
  adapterFactory: vi.fn(async (_account: { id: string }) => ({
    getQuota: vi.fn(),
  })),
  sendMail: vi.fn(async (_to: string, _subject: string, _text: string) => true),
  recordActivity: vi.fn(async (_input: Record<string, unknown>, _db?: unknown) => undefined),
  accountUpdates: [] as Array<{ id?: string; set: Record<string, unknown> }>,
  lastQuery: {
    limitArg: undefined as number | undefined,
    whereCalled: false,
    orderByArgs: [] as unknown[],
  },
}));

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: (account: { id: string }) => mockState.adapterFactory(account),
}));

vi.mock('../lib/mailer.js', () => ({
  sendMail: (to: string, subject: string, text: string) => mockState.sendMail(to, subject, text),
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: (input: Record<string, unknown>, db?: unknown) =>
    mockState.recordActivity(input, db),
}));

import type { Database } from '../db/index.js';
import { storageAccounts, users } from '../db/schema.js';
import {
  DEFAULT_ALERT_COOLDOWN_MS,
  DEFAULT_QUOTA_REFRESH_STALE_MS,
  refreshStaleAccountQuotas,
  shouldSendAccountAlert,
} from '../services/quota-monitor.js';

function createMockDb(): Database {
  const db = {
    select: vi.fn((_projection?: unknown) => ({
      from: vi.fn((table: unknown) => {
        if (table === storageAccounts) {
          return {
            where: vi.fn(() => {
              mockState.lastQuery.whereCalled = true;
              return {
                orderBy: vi.fn((...args: unknown[]) => {
                  mockState.lastQuery.orderByArgs = args;
                  return {
                    limit: vi.fn(async (n: number) => {
                      mockState.lastQuery.limitArg = n;
                      return mockState.accounts
                        .filter(
                          (a) =>
                            a.isEnabled === true &&
                            a.status !== 'disconnected' &&
                            a.status !== 'disabled' &&
                            a.status !== 'syncing',
                        )
                        .slice(0, n);
                    }),
                  };
                }),
              };
            }),
          };
        }

        if (table === users) {
          return {
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                // Return all known users or matched via userId lookup in test helper
                return Array.from(mockState.usersById.values());
              }),
            })),
          };
        }

        throw new Error('Unexpected table in mock db.select');
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(async () => {
          mockState.accountUpdates.push({ set: vals });
          return [];
        }),
      })),
    })),
  };

  return db as unknown as Database;
}

function makeAccount(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'acc-1',
    userId: 'user-1',
    provider: 'google_drive',
    displayName: 'Drive Primary',
    providerAccountId: 'goog-1',
    accountEmail: 'drive1@example.com',
    configJson: {},
    credentialsEncrypted: 'enc',
    rootFolderId: null,
    isEnabled: true,
    priority: 100,
    status: 'connected',
    lastError: null,
    quotaTotalBytes: 1000,
    quotaUsedBytes: 100,
    quotaAvailableBytes: 900,
    quotaUpdatedAt: null,
    syncCursor: null,
    lastSyncedAt: null,
    lowSpaceAlertPct: 90,
    lastAlertedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('quota-monitor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.accounts = [];
    mockState.usersById = new Map([
      ['user-1', { id: 'user-1', email: 'owner@example.com', name: 'Owner' }],
    ]);
    mockState.accountUpdates = [];
    mockState.lastQuery = { limitArg: undefined, whereCalled: false, orderByArgs: [] };
    mockState.sendMail.mockResolvedValue(true);
  });

  it('should expose expected default constants', () => {
    expect(DEFAULT_QUOTA_REFRESH_STALE_MS).toBe(6 * 60 * 60 * 1000);
    expect(DEFAULT_ALERT_COOLDOWN_MS).toBe(24 * 60 * 60 * 1000);
  });

  describe('shouldSendAccountAlert', () => {
    it('should trigger low_quota alert when utilization meets threshold and cooldown elapsed', () => {
      const res = shouldSendAccountAlert(
        {
          status: 'connected',
          quotaTotalBytes: 1000,
          quotaUsedBytes: 910,
          lowSpaceAlertPct: 90,
          lastAlertedAt: null,
        },
        new Date('2026-12-27T00:00:00Z'),
      );
      expect(res).toEqual({ send: true, reason: 'low_quota' });
    });

    it('should suppress repeat alert inside 24h cooldown window (Review Focus #1)', () => {
      const now = new Date('2026-12-27T00:00:00Z');
      const res = shouldSendAccountAlert(
        {
          status: 'auth_expired',
          quotaTotalBytes: 1000,
          quotaUsedBytes: 950,
          lowSpaceAlertPct: 90,
          lastAlertedAt: new Date(now.getTime() - 2 * 3600_000),
        },
        now,
      );
      expect(res).toEqual({ send: false });
    });

    it('should allow repeat alert once 24h cooldown has elapsed', () => {
      const now = new Date('2026-12-27T00:00:00Z');
      const res = shouldSendAccountAlert(
        {
          status: 'auth_expired',
          quotaTotalBytes: 1000,
          quotaUsedBytes: 950,
          lowSpaceAlertPct: 90,
          lastAlertedAt: new Date(now.getTime() - DEFAULT_ALERT_COOLDOWN_MS),
        },
        now,
      );
      expect(res).toEqual({ send: true, reason: 'auth_expired' });
    });

    it('should not divide by zero when quotaTotalBytes is 0 or null', () => {
      expect(
        shouldSendAccountAlert(
          {
            status: 'connected',
            quotaTotalBytes: 0,
            quotaUsedBytes: 100,
            lowSpaceAlertPct: 90,
            lastAlertedAt: null,
          },
          new Date('2026-12-27T00:00:00Z'),
        ),
      ).toEqual({ send: false });

      expect(
        shouldSendAccountAlert(
          {
            status: 'connected',
            quotaTotalBytes: null,
            quotaUsedBytes: 100,
            lowSpaceAlertPct: 90,
            lastAlertedAt: null,
          },
          new Date('2026-12-27T00:00:00Z'),
        ),
      ).toEqual({ send: false });
    });

    it('should suppress alerts for disconnected, disabled, syncing, or error statuses', () => {
      for (const status of ['disconnected', 'disabled', 'syncing', 'error'] as const) {
        expect(
          shouldSendAccountAlert(
            {
              status,
              quotaTotalBytes: 1000,
              quotaUsedBytes: 990,
              lowSpaceAlertPct: 90,
              lastAlertedAt: null,
            },
            new Date('2026-12-27T00:00:00Z'),
          ),
        ).toEqual({ send: false });
      }
    });

    it('should not trigger low_quota when usage is below threshold', () => {
      expect(
        shouldSendAccountAlert(
          {
            status: 'connected',
            quotaTotalBytes: 1000,
            quotaUsedBytes: 899,
            lowSpaceAlertPct: 90,
            lastAlertedAt: null,
          },
          new Date('2026-12-27T00:00:00Z'),
        ),
      ).toEqual({ send: false });
    });
  });

  describe('refreshStaleAccountQuotas', () => {
    it('should skip disconnected/disabled accounts and update quota + auth_expired state on refresh', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const disconnectedAcc = makeAccount({ id: 'acc-disc', status: 'disconnected' });
      const disabledAcc = makeAccount({ id: 'acc-dis', status: 'disabled', isEnabled: false });
      const syncingAcc = makeAccount({ id: 'acc-sync', status: 'syncing' });
      const healthyAcc = makeAccount({
        id: 'acc-healthy',
        displayName: 'Drive Healthy',
        status: 'connected',
        quotaUpdatedAt: null,
      });
      const expiredAcc = makeAccount({
        id: 'acc-expired',
        displayName: 'Drive Expired',
        status: 'connected',
        quotaUpdatedAt: new Date(now.getTime() - 10 * 3600_000),
        lastAlertedAt: null,
      });

      mockState.accounts = [disconnectedAcc, disabledAcc, syncingAcc, healthyAcc, expiredAcc];

      mockState.adapterFactory.mockImplementation(async (account: { id: string }) => {
        if (account.id === 'acc-healthy') {
          return {
            getQuota: vi.fn(async () => ({
              isKnown: true,
              totalBytes: 10_000,
              usedBytes: 2_000,
              availableBytes: 8_000,
              source: 'provider',
            })),
          };
        }
        if (account.id === 'acc-expired') {
          return {
            getQuota: vi.fn(async () => {
              const err = new Error('Google token refresh failed (401): invalid_grant');
              (err as Error & { isAuthExpired?: boolean }).isAuthExpired = true;
              throw err;
            }),
          };
        }
        throw new Error(`Should not have called adapter for ${account.id}`);
      });

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ limit: 5, now }, db);

      expect(result).toEqual({ refreshed: 1, failed: 1, alerted: 1 });
      expect(mockState.lastQuery.limitArg).toBe(5);
      expect(mockState.lastQuery.orderByArgs.length).toBe(2);
      expect(mockState.adapterFactory).toHaveBeenCalledTimes(2);
      expect(mockState.sendMail).toHaveBeenCalledTimes(1);
      expect(mockState.sendMail).toHaveBeenCalledWith(
        'owner@example.com',
        expect.stringContaining('Drive Expired'),
        expect.stringContaining('Drive Expired'),
      );
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            set: expect.objectContaining({
              quotaTotalBytes: 10_000,
              quotaUsedBytes: 2_000,
              quotaAvailableBytes: 8_000,
              quotaUpdatedAt: now,
              status: 'connected',
              lastError: null,
            }),
          }),
          expect.objectContaining({
            set: expect.objectContaining({
              status: 'auth_expired',
              lastError: 'Google token refresh failed (401): invalid_grant',
            }),
          }),
          expect.objectContaining({
            set: expect.objectContaining({
              lastAlertedAt: now,
            }),
          }),
        ]),
      );
      expect(mockState.recordActivity).toHaveBeenCalledTimes(1);
    });

    it('should isolate sendMail failures so remaining accounts still update and lastAlertedAt is not stamped', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const fullAcc = makeAccount({
        id: 'acc-full',
        displayName: 'Drive Full',
        lowSpaceAlertPct: 90,
        lastAlertedAt: null,
      });
      const healthyAcc = makeAccount({
        id: 'acc-ok',
        displayName: 'Drive OK',
        lowSpaceAlertPct: 90,
        lastAlertedAt: null,
      });
      mockState.accounts = [fullAcc, healthyAcc];

      mockState.adapterFactory.mockImplementation(async (account: { id: string }) => ({
        getQuota: vi.fn(async () =>
          account.id === 'acc-full'
            ? {
                isKnown: true,
                totalBytes: 1000,
                usedBytes: 950,
                availableBytes: 50,
                source: 'provider',
              }
            : {
                isKnown: true,
                totalBytes: 1000,
                usedBytes: 100,
                availableBytes: 900,
                source: 'provider',
              },
        ),
      }));

      mockState.sendMail.mockRejectedValueOnce(new Error('Mail webhook error (429)'));

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ now }, db);

      expect(result).toEqual({ refreshed: 2, failed: 0, alerted: 0 });
      expect(mockState.sendMail).toHaveBeenCalledTimes(1);
      expect(
        mockState.accountUpdates.some((u) => 'lastAlertedAt' in u.set),
      ).toBe(false);
    });

    it('should suppress repeat email alerts during 24h cooldown and handle non-auth errors gracefully', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const recentAlertAcc = makeAccount({
        id: 'acc-recent',
        displayName: 'Drive Almost Full',
        lowSpaceAlertPct: 90,
        lastAlertedAt: new Date(now.getTime() - 3600_000),
      });
      const transientErrAcc = makeAccount({
        id: 'acc-err',
        displayName: 'Drive Network Error',
      });
      mockState.accounts = [recentAlertAcc, transientErrAcc];

      mockState.adapterFactory.mockImplementation(async (account: { id: string }) => {
        if (account.id === 'acc-recent') {
          return {
            getQuota: vi.fn(async () => ({
              isKnown: true,
              totalBytes: 1000,
              usedBytes: 950,
              availableBytes: 50,
              source: 'provider',
            })),
          };
        }
        return {
          getQuota: vi.fn(async () => {
            throw new Error('Upstream 503');
          }),
        };
      });

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ now }, db);

      expect(result).toEqual({ refreshed: 1, failed: 1, alerted: 0 });
      expect(mockState.sendMail).not.toHaveBeenCalled();
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            set: expect.objectContaining({
              status: 'error',
              lastError: 'Upstream 503',
            }),
          }),
        ]),
      );
    });

    it('should send low_quota email, stamp lastAlertedAt, and record activity when threshold exceeded', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const fullAcc = makeAccount({
        id: 'acc-full',
        displayName: 'Drive Full',
        lowSpaceAlertPct: 90,
        lastAlertedAt: null,
      });
      mockState.accounts = [fullAcc];
      mockState.adapterFactory.mockResolvedValue({
        getQuota: vi.fn(async () => ({
          isKnown: true,
          totalBytes: 1000,
          usedBytes: 950,
          availableBytes: 50,
          source: 'provider',
        })),
      });

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ now }, db);

      expect(result).toEqual({ refreshed: 1, failed: 0, alerted: 1 });
      expect(mockState.sendMail).toHaveBeenCalledWith(
        'owner@example.com',
        expect.stringContaining('95% used'),
        expect.stringContaining('95% capacity'),
      );
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            set: expect.objectContaining({
              lastAlertedAt: now,
            }),
          }),
        ]),
      );
      expect(mockState.recordActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          action: 'storage.low_quota',
          resourceType: 'storage_account',
          resourceId: 'acc-full',
          status: 'success',
        }),
        db,
      );
    });

    it('should not stamp lastAlertedAt when sendMail returns false (mailer disabled)', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      mockState.accounts = [
        makeAccount({
          id: 'acc-full',
          displayName: 'Drive Full',
          lowSpaceAlertPct: 90,
          lastAlertedAt: null,
        }),
      ];
      mockState.adapterFactory.mockResolvedValue({
        getQuota: vi.fn(async () => ({
          isKnown: true,
          totalBytes: 0,
          usedBytes: 0,
          availableBytes: 0,
          source: 'provider',
        })),
      });

      const db = createMockDb();
      const zeroRes = await refreshStaleAccountQuotas({ now }, db);
      expect(zeroRes).toEqual({ refreshed: 1, failed: 0, alerted: 0 });
      expect(mockState.sendMail).not.toHaveBeenCalled();

      mockState.accountUpdates = [];
      mockState.adapterFactory.mockResolvedValue({
        getQuota: vi.fn(async () => ({
          isKnown: true,
          totalBytes: 1000,
          usedBytes: 950,
          availableBytes: 50,
          source: 'provider',
        })),
      });
      mockState.sendMail.mockResolvedValueOnce(false);

      const unsentRes = await refreshStaleAccountQuotas({ now }, db);
      expect(unsentRes).toEqual({ refreshed: 1, failed: 0, alerted: 0 });
      expect(mockState.sendMail).toHaveBeenCalledTimes(1);
      expect(mockState.accountUpdates.some((u) => 'lastAlertedAt' in u.set)).toBe(false);
    });
  });
});
