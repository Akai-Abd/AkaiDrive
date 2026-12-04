import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { activities, files, storageAccounts } from '../db/schema.js';
import { requireSession } from '../middleware/auth.js';
import type { AppHono } from '../types/hono.js';

export function registerDashboardRoutes(app: AppHono): void {
  app.get('/api/dashboard', requireSession, async (c) => {
    const userId = c.get('authUser')!.id;
    const db = getDb();

    const [accounts, fileStats, recentFiles, recentActivities] = await Promise.all([
      db
        .select()
        .from(storageAccounts)
        .where(eq(storageAccounts.userId, userId))
        .orderBy(storageAccounts.priority, storageAccounts.createdAt),
      db
        .select({
          totalFiles: sql<number>`count(*)`,
          totalManagedBytes: sql<number>`coalesce(sum(${files.sizeBytes}), 0)`,
        })
        .from(files)
        .where(and(eq(files.userId, userId), ne(files.status, 'missing'))),
      db
        .select({
          id: files.id,
          name: files.name,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          storageAccountId: files.storageAccountId,
          storageAccountName: storageAccounts.displayName,
          provider: storageAccounts.provider,
          createdAt: files.createdAt,
        })
        .from(files)
        .innerJoin(storageAccounts, eq(files.storageAccountId, storageAccounts.id))
        .where(and(eq(files.userId, userId), eq(files.status, 'active')))
        .orderBy(desc(files.createdAt))
        .limit(8),
      db
        .select()
        .from(activities)
        .where(eq(activities.userId, userId))
        .orderBy(desc(activities.createdAt))
        .limit(12),
    ]);

    let knownTotalBytes = 0;
    let knownUsedBytes = 0;
    let knownAvailableBytes = 0;
    let hasUnknownCapacityAccounts = false;

    const providerCards = accounts.map((a) => {
      const total = a.quotaTotalBytes;
      const used = a.quotaUsedBytes ?? 0;
      const available = a.quotaAvailableBytes;

      const isQuotaKnown = total !== null && available !== null;
      if (isQuotaKnown) {
        knownTotalBytes += total;
        knownUsedBytes += used;
        knownAvailableBytes += available;
      } else {
        hasUnknownCapacityAccounts = true;
      }

      return {
        id: a.id,
        provider: a.provider,
        displayName: a.displayName,
        accountEmail: a.accountEmail,
        status: a.status,
        isEnabled: a.isEnabled,
        isQuotaKnown,
        totalBytes: total,
        usedBytes: used,
        availableBytes: available,
        utilizationPct: total && total > 0 ? Math.min(100, Math.round((used / total) * 1000) / 10) : null,
        quotaUpdatedAt: a.quotaUpdatedAt,
        lastError: a.lastError,
      };
    });

    return c.json({
      success: true,
      data: {
        overview: {
          knownTotalBytes,
          knownUsedBytes,
          knownAvailableBytes,
          hasUnknownCapacityAccounts,
          connectedProvidersCount: accounts.filter((a) => a.status === 'connected').length,
          totalProvidersCount: accounts.length,
          storedFilesCount: Number(fileStats[0]?.totalFiles ?? 0),
          totalManagedBytes: Number(fileStats[0]?.totalManagedBytes ?? 0),
        },
        providers: providerCards,
        recentFiles,
        recentActivities,
      },
    });
  });

  app.get('/api/activities', requireSession, async (c) => {
    const q = c.req.query();
    const db = getDb();
    const limit = Math.min(100, Math.max(1, Number.parseInt(q.limit || '50', 10) || 50));

    const conditions = [eq(activities.userId, c.get('authUser')!.id)];
    if (q.action) conditions.push(eq(activities.action, q.action));
    if (q.status === 'success' || q.status === 'failure') {
      conditions.push(eq(activities.status, q.status));
    }

    const rows = await db
      .select()
      .from(activities)
      .where(and(...conditions))
      .orderBy(desc(activities.createdAt))
      .limit(limit);

    return c.json({ success: true, data: rows });
  });

  app.delete('/api/activities', requireSession, async (c) => {
    const db = getDb();
    await db.delete(activities).where(eq(activities.userId, c.get('authUser')!.id));
    return c.json({ success: true, data: { cleared: true } });
  });
}
