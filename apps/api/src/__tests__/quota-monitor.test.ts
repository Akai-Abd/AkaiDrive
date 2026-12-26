import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  accounts: [] as Array<Record<string, unknown>>,
  usersById: new Map<string, { id: string; email: string; name: string }>(),
  adapterFactory: vi.fn(async (_account: { id: string }) => ({
    getQuota: vi.fn(),
  })),
  sendMail: vi.fn(async (_to: string, _subject: string, _text: string) => true),
  dispatchWebhookEvent: vi.fn(
    async (_userId: string, _event: string, _data: Record<string, unknown>, _db?: unknown) => 0,
  ),
  recordActivity: vi.fn(async (_input: Record<string, unknown>, _db?: unknown) => undefined),
  accountUpdates: [] as Array<{ id?: string; set: Record<string, unknown> }>,
  lastQuery: {
    limitArg: undefined as number | undefined,
    whereCalled: false,
    whereSql: '',
    whereParams: [] as unknown[],
    orderByArgs: [] as unknown[],
    orderBySql: '',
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

vi.mock('../services/webhooks.js', () => ({
  dispatchWebhookEvent: (
    userId: string,
    event: string,
    data: Record<string, unknown>,
    db?: unknown,
  ) => mockState.dispatchWebhookEvent(userId, event, data, db),
}));

import { sql, type SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { Database } from '../db/index.js';
import { storageAccounts, users } from '../db/schema.js';
import {
  DEFAULT_ALERT_COOLDOWN_MS,
  DEFAULT_QUOTA_REFRESH_STALE_MS,
  refreshStaleAccountQuotas,
  shouldSendAccountAlert,
} from '../services/quota-monitor.js';

const sqliteDialect = new SQLiteSyncDialect();

function createMockDb(): Database {
  const db = {
    select: vi.fn((_projection?: unknown) => ({
      from: vi.fn((table: unknown) => {
        if (table === storageAccounts) {
          return {
            where: vi.fn((whereClause?: SQL) => {
              mockState.lastQuery.whereCalled = true;
              const compiledWhere = whereClause ? sqliteDialect.sqlToQuery(whereClause) : null;
              const cutoffMs =
                compiledWhere?.params.find((p): p is number => typeof p === 'number' && p > 1_000_000_000_000) ??
                null;
              mockState.lastQuery.whereSql = compiledWhere?.sql ?? '';
              mockState.lastQuery.whereParams = compiledWhere?.params ?? [];
              return {
                orderBy: vi.fn((...args: unknown[]) => {
                  mockState.lastQuery.orderByArgs = args;
                  const orderSql = args
                    .map((arg) => sqliteDialect.sqlToQuery(sql`${arg}`).sql)
                    .join(', ');
                  (mockState.lastQuery as Record<string, unknown>).orderBySql = orderSql;
                  return {
                    limit: vi.fn(async (n: number) => {
                      mockState.lastQuery.limitArg = n;
                      return mockState.accounts
                        .filter((a) => {
                          if (a.isEnabled !== true) return false;
                          if (
                            a.status === 'disconnected' ||
                            a.status === 'disabled' ||
                            a.status === 'syncing' ||
                            a.status === 'auth_expired'
                          ) {
                            return false;
                          }
                          const quotaUpdatedAt = a.quotaUpdatedAt as Date | null;
                          if (
                            cutoffMs !== null &&
                            quotaUpdatedAt !== null &&
                            quotaUpdatedAt.getTime() >= cutoffMs
                          ) {
                            return false;
                          }
                          if (a.status === 'error' && cutoffMs !== null) {
                            const updatedAt = a.updatedAt as Date;
                            if (updatedAt.getTime() >= cutoffMs) return false;
                          }
                          return true;
                        })
                        .sort((a, b) => {
                          const aStatusRank = a.status === 'connected' ? 0 : 1;
                          const bStatusRank = b.status === 'connected' ? 0 : 1;
                          if (aStatusRank !== bStatusRank) return aStatusRank - bStatusRank;

                          const aNullRank = a.quotaUpdatedAt === null ? 0 : 1;
                          const bNullRank = b.quotaUpdatedAt === null ? 0 : 1;
                          if (aNullRank !== bNullRank) return aNullRank - bNullRank;

                          const aTime = (a.quotaUpdatedAt as Date | null)?.getTime() ?? 0;
                          const bTime = (b.quotaUpdatedAt as Date | null)?.getTime() ?? 0;
                          return aTime - bTime;
                        })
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
            where: vi.fn((whereClause?: SQL) => ({
              limit: vi.fn(async () => {
                const compiled = whereClause ? sqliteDialect.sqlToQuery(whereClause) : null;
                const userId = compiled?.params[0];
                if (typeof userId === 'string') {
                  const user = mockState.usersById.get(userId);
                  return user ? [user] : [];
                }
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
        where: vi.fn((whereClause?: SQL) => {
          mockState.accountUpdates.push({ set: vals });
          const compiled = whereClause ? sqliteDialect.sqlToQuery(whereClause) : null;
          const id = compiled?.params[0];
          const returned = typeof id === 'string' ? [{ id }] : [{ id: 'updated' }];
          return {
            returning: vi.fn(async () => returned),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve([]).then(resolve),
          };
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
    mockState.lastQuery = {
      limitArg: undefined,
      whereCalled: false,
      whereSql: '',
      whereParams: [],
      orderByArgs: [],
      orderBySql: '',
    };
    mockState.sendMail.mockResolvedValue(true);
    mockState.dispatchWebhookEvent.mockResolvedValue(0);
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
      expect(mockState.lastQuery.orderByArgs.length).toBe(3);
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

    it('should exclude auth_expired accounts, back off recent errors, and order connected before stale error accounts', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const staleTime = new Date(now.getTime() - DEFAULT_QUOTA_REFRESH_STALE_MS - 60_000);
      const recentErrorTime = new Date(now.getTime() - 15 * 60_000);

      const authExpired1 = makeAccount({
        id: 'acc-auth-1',
        status: 'auth_expired',
        quotaUpdatedAt: null,
        updatedAt: staleTime,
      });
      const authExpired2 = makeAccount({
        id: 'acc-auth-2',
        status: 'auth_expired',
        quotaUpdatedAt: null,
        updatedAt: staleTime,
      });
      const recentError = makeAccount({
        id: 'acc-err-recent',
        status: 'error',
        quotaUpdatedAt: null,
        updatedAt: recentErrorTime,
      });
      const staleError1 = makeAccount({
        id: 'acc-err-stale-1',
        status: 'error',
        quotaUpdatedAt: null,
        updatedAt: staleTime,
      });
      const staleError2 = makeAccount({
        id: 'acc-err-stale-2',
        status: 'error',
        quotaUpdatedAt: staleTime,
        updatedAt: staleTime,
      });
      const healthyStale1 = makeAccount({
        id: 'acc-conn-1',
        status: 'connected',
        quotaUpdatedAt: staleTime,
        updatedAt: staleTime,
      });
      const healthyStale2 = makeAccount({
        id: 'acc-conn-2',
        status: 'connected',
        quotaUpdatedAt: null,
        updatedAt: staleTime,
      });

      mockState.accounts = [
        authExpired1,
        authExpired2,
        recentError,
        staleError1,
        staleError2,
        healthyStale1,
        healthyStale2,
      ];

      const calledIds: string[] = [];
      mockState.adapterFactory.mockImplementation(async (account: { id: string }) => {
        calledIds.push(account.id);
        return {
          getQuota: vi.fn(async () => ({
            isKnown: true,
            totalBytes: 1000,
            usedBytes: 200,
            availableBytes: 800,
            source: 'provider',
          })),
        };
      });

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ limit: 3, now }, db);

      expect(result).toEqual({ refreshed: 3, failed: 0, alerted: 0 });
      expect(calledIds).toEqual(['acc-conn-2', 'acc-conn-1', 'acc-err-stale-1']);
      expect(calledIds).not.toContain('acc-auth-1');
      expect(calledIds).not.toContain('acc-auth-2');
      expect(calledIds).not.toContain('acc-err-recent');

      expect(mockState.lastQuery.whereSql).toContain('not in (?, ?, ?, ?)');
      expect(mockState.lastQuery.whereParams).toContain('auth_expired');
      expect(mockState.lastQuery.whereSql).toContain('"updated_at" < ?');
      expect(mockState.lastQuery.orderBySql).toContain("CASE WHEN \"storage_accounts\".\"status\" = 'connected' THEN 0 ELSE 1 END");
    });

    it('should still dispatch webhook and stamp lastAlertedAt when sendMail returns false', async () => {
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
          totalBytes: 1000,
          usedBytes: 950,
          availableBytes: 50,
          source: 'provider',
        })),
      });
      mockState.sendMail.mockResolvedValueOnce(false);
      mockState.dispatchWebhookEvent.mockResolvedValueOnce(1);

      const db = createMockDb();
      const result = await refreshStaleAccountQuotas({ now }, db);

      expect(result).toEqual({ refreshed: 1, failed: 0, alerted: 1 });
      expect(mockState.sendMail).toHaveBeenCalledTimes(1);
      expect(mockState.dispatchWebhookEvent).toHaveBeenCalledWith(
        'user-1',
        'storage.low_quota',
        expect.objectContaining({
          accountId: 'acc-full',
          displayName: 'Drive Full',
          quotaTotalBytes: 1000,
          quotaUsedBytes: 950,
          lowSpaceAlertPct: 90,
        }),
        db,
      );
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ set: expect.objectContaining({ lastAlertedAt: now }) }),
        ]),
      );
    });

    it('should still dispatch webhook and stamp lastAlertedAt when sendMail throws or owner email is missing', async () => {
      const now = new Date('2026-12-27T12:00:00Z');
      const expiredAcc = makeAccount({
        id: 'acc-exp',
        displayName: 'Drive Expired',
        lastAlertedAt: null,
      });
      mockState.accounts = [expiredAcc];
      mockState.adapterFactory.mockResolvedValue({
        getQuota: vi.fn(async () => {
          const err = new Error('invalid_grant');
          (err as Error & { isAuthExpired?: boolean }).isAuthExpired = true;
          throw err;
        }),
      });
      mockState.sendMail.mockRejectedValueOnce(new Error('Webhook 429'));
      mockState.dispatchWebhookEvent.mockResolvedValueOnce(1);

      const db = createMockDb();
      const throwRes = await refreshStaleAccountQuotas({ now }, db);

      expect(throwRes).toEqual({ refreshed: 0, failed: 1, alerted: 1 });
      expect(mockState.dispatchWebhookEvent).toHaveBeenCalledWith(
        'user-1',
        'storage.auth_expired',
        expect.objectContaining({ accountId: 'acc-exp' }),
        db,
      );
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ set: expect.objectContaining({ lastAlertedAt: now }) }),
        ]),
      );

      mockState.accountUpdates = [];
      mockState.dispatchWebhookEvent.mockClear();
      mockState.sendMail.mockClear();
      mockState.usersById.clear();
      mockState.dispatchWebhookEvent.mockResolvedValueOnce(1);

      const noOwnerRes = await refreshStaleAccountQuotas({ now }, db);
      expect(noOwnerRes).toEqual({ refreshed: 0, failed: 1, alerted: 1 });
      expect(mockState.sendMail).not.toHaveBeenCalled();
      expect(mockState.dispatchWebhookEvent).toHaveBeenCalledWith(
        'user-1',
        'storage.auth_expired',
        expect.objectContaining({ accountId: 'acc-exp' }),
        db,
      );
      expect(mockState.accountUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ set: expect.objectContaining({ lastAlertedAt: now }) }),
        ]),
      );
    });
  });
});
