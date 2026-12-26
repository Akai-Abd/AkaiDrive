import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { buildApp } from './app.js';
import { runWithEnv } from './config/env.js';
import { getDb, runWithDb } from './db/index.js';
import { apiKeys, files, folders, passwordResetTokens, sessions, storageAccounts } from './db/schema.js';
import { createProviderAdapter } from './providers/factory.js';
import { getRecycleRetentionDays } from './services/settings.js';
import { refreshStaleAccountQuotas } from './services/quota-monitor.js';
import { recoverStaleSyncs, runScheduledSyncs } from './services/sync.js';
import { cleanupExpiredUploads, reconcileStaleUploads, refundAccountQuotas } from './services/uploads.js';
import type { WorkerBindings } from './types/hono.js';

const app = buildApp();

export async function purgeExpiredRecycleBin(): Promise<void> {
  const db = getDb();
  const now = new Date();
  const expired = await db
    .select()
    .from(files)
    .where(and(eq(files.status, 'trashed'), lt(files.purgeAfterAt, now)))
    .limit(20);

  for (const file of expired) {
    const [account] = await db
      .select()
      .from(storageAccounts)
      .where(eq(storageAccounts.id, file.storageAccountId))
      .limit(1);
    let remoteDeleted = true;
    if (account && account.status !== 'disconnected') {
      try {
        const adapter = await createProviderAdapter(account);
        await adapter.delete(file.providerFileId);
      } catch (err) {
        remoteDeleted = false;
        console.error(
          `Cron purge deferred for file ${file.id}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    if (remoteDeleted) {
      const deletedRows = await db
        .delete(files)
        .where(eq(files.id, file.id))
        .returning({ id: files.id });
      if (deletedRows.length > 0) {
        await refundAccountQuotas(db, [file]);
      }
    }
  }

  const retentionDays = await getRecycleRetentionDays(db);
  const folderCutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const expiredFolderIdsSubquery = db
    .select({ id: folders.id })
    .from(folders)
    .where(and(isNotNull(folders.deletedAt), lt(folders.deletedAt, folderCutoff)));
  await db.batch([
    // Clear scoped_folder_id before hard-deleting folders (0002 omitted ON DELETE SET NULL) and revoke any unrevoked pinned key.
    db
      .update(apiKeys)
      .set({
        scopedFolderId: null,
        revokedAt: sql`coalesce(${apiKeys.revokedAt}, ${now.getTime()})`,
      })
      .where(inArray(apiKeys.scopedFolderId, expiredFolderIdsSubquery)),
    db.delete(folders).where(and(isNotNull(folders.deletedAt), lt(folders.deletedAt, folderCutoff))),
    db.delete(sessions).where(lt(sessions.expiresAt, now)),
    db.delete(passwordResetTokens).where(lt(passwordResetTokens.expiresAt, now)),
  ]);
}

function toRawEnvRecord(env: WorkerBindings): Record<string, unknown> {
  return {
    NODE_ENV: env.NODE_ENV ?? 'production',
    APP_URL: env.APP_URL,
    API_URL: env.API_URL,
    ALLOW_REGISTRATION: env.ALLOW_REGISTRATION,
    EMAIL_VERIFICATION_REQUIRED: env.EMAIL_VERIFICATION_REQUIRED,
    SESSION_SECRET: env.SESSION_SECRET,
    ENCRYPTION_KEY: env.ENCRYPTION_KEY,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    GOOGLE_DRIVE_SCOPE: env.GOOGLE_DRIVE_SCOPE,
    MAX_UPLOAD_SIZE: env.MAX_UPLOAD_SIZE,
    MAIL_WEBHOOK_URL: env.MAIL_WEBHOOK_URL,
    MAIL_WEBHOOK_SECRET: env.MAIL_WEBHOOK_SECRET,
    EMAIL_FROM: env.EMAIL_FROM,
  };
}

export default {
  async fetch(request: Request, env: WorkerBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return new Response('Not found', { status: 404 });
    }

    return runWithEnv(
      toRawEnvRecord(env),
      () => runWithDb(env.DB, () => app.fetch(request, env, ctx)),
      (promise) => ctx.waitUntil(promise),
    );
  },

  async scheduled(_controller: ScheduledController, env: WorkerBindings, ctx: ExecutionContext): Promise<void> {
    await runWithEnv(
      toRawEnvRecord(env),
      () =>
        runWithDb(env.DB, async () => {
          try {
            await reconcileStaleUploads();
          } catch (err) {
            console.error(
              'Cron stale upload reconciliation failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
          try {
            await cleanupExpiredUploads();
          } catch (err) {
            console.error(
              'Cron expired upload cleanup failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
          try {
            await recoverStaleSyncs();
          } catch (err) {
            console.error(
              'Cron stale sync recovery failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
          try {
            await refreshStaleAccountQuotas();
          } catch (err) {
            console.error(
              'Cron quota refresh failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
          try {
            await runScheduledSyncs();
          } catch (err) {
            console.error(
              'Cron background sync failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
          try {
            await purgeExpiredRecycleBin();
          } catch (err) {
            console.error(
              'Cron recycle bin purge failed:',
              err instanceof Error ? err.message : String(err),
            );
          }
        }),
      (promise) => ctx.waitUntil(promise),
    );
  },
};
