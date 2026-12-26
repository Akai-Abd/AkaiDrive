import type { ProviderStatus } from '@akaidrive/shared';
import { and, asc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { storageAccounts, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { sendMail } from '../lib/mailer.js';
import { createProviderAdapter, type StorageAccountRow } from '../providers/factory.js';
import { isAuthExpiredError } from './google-oauth.js';
import { dispatchWebhookEvent } from './webhooks.js';

export const DEFAULT_QUOTA_REFRESH_STALE_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REFRESH_LIMIT = 3;

export interface AccountAlertInput {
  status: ProviderStatus;
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
  lowSpaceAlertPct: number;
  lastAlertedAt: Date | null;
}

export function shouldSendAccountAlert(
  input: AccountAlertInput,
  now: Date = new Date(),
  cooldownMs: number = DEFAULT_ALERT_COOLDOWN_MS,
): { send: boolean; reason?: 'auth_expired' | 'low_quota' } {
  if (
    input.status === 'disconnected' ||
    input.status === 'disabled' ||
    input.status === 'syncing' ||
    input.status === 'error'
  ) {
    return { send: false };
  }

  if (input.lastAlertedAt && now.getTime() - input.lastAlertedAt.getTime() < cooldownMs) {
    return { send: false };
  }

  if (input.status === 'auth_expired') {
    return { send: true, reason: 'auth_expired' };
  }

  if (
    input.status === 'connected' &&
    input.lowSpaceAlertPct > 0 &&
    input.quotaTotalBytes !== null &&
    input.quotaTotalBytes > 0 &&
    input.quotaUsedBytes !== null &&
    input.quotaUsedBytes >= 0
  ) {
    const usedPct = (input.quotaUsedBytes / input.quotaTotalBytes) * 100;
    if (usedPct >= input.lowSpaceAlertPct) {
      return { send: true, reason: 'low_quota' };
    }
  }

  return { send: false };
}

function buildAlertEmail(
  account: StorageAccountRow,
  reason: 'auth_expired' | 'low_quota',
  quotaTotalBytes: number | null,
  quotaUsedBytes: number | null,
): { subject: string; text: string } {
  const accountLabel = account.accountEmail
    ? `${account.displayName} (${account.accountEmail})`
    : account.displayName;

  if (reason === 'auth_expired') {
    return {
      subject: `AkaiDrive: Reconnect "${account.displayName}" (authentication expired)`,
      text: [
        `Your Google Drive storage account "${accountLabel}" needs to be reconnected.`,
        '',
        'AkaiDrive received an authentication expiration/revocation error while checking its quota.',
        'Open Storage Accounts in AkaiDrive and reconnect this Drive to resume uploads and sync.',
      ].join('\n'),
    };
  }

  const usedPct =
    quotaTotalBytes && quotaTotalBytes > 0 && quotaUsedBytes !== null
      ? Math.round((quotaUsedBytes / quotaTotalBytes) * 100)
      : account.lowSpaceAlertPct;

  return {
    subject: `AkaiDrive: Low storage alert for "${account.displayName}" (${usedPct}% used)`,
    text: [
      `Your Google Drive storage account "${accountLabel}" is at ${usedPct}% capacity (alert threshold: ${account.lowSpaceAlertPct}%).`,
      '',
      'Connect an additional Google Drive account or free up space to avoid interrupted uploads.',
    ].join('\n'),
  };
}

async function dispatchAlertIfNeeded(
  db: Database,
  account: StorageAccountRow,
  state: {
    status: ProviderStatus;
    quotaTotalBytes: number | null;
    quotaUsedBytes: number | null;
  },
  now: Date,
): Promise<boolean> {
  const decision = shouldSendAccountAlert(
    {
      status: state.status,
      quotaTotalBytes: state.quotaTotalBytes,
      quotaUsedBytes: state.quotaUsedBytes,
      lowSpaceAlertPct: account.lowSpaceAlertPct,
      lastAlertedAt: account.lastAlertedAt,
    },
    now,
  );

  if (!decision.send || !decision.reason) {
    return false;
  }

  const eventName =
    decision.reason === 'auth_expired' ? 'storage.auth_expired' : 'storage.low_quota';

  let emailSent = false;
  const [owner] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, account.userId))
    .limit(1);

  if (owner?.email) {
    const { subject, text } = buildAlertEmail(
      account,
      decision.reason,
      state.quotaTotalBytes,
      state.quotaUsedBytes,
    );

    try {
      emailSent = await sendMail(owner.email, subject, text);
    } catch (err) {
      console.error(
        `Failed to send ${decision.reason} alert for storage account ${account.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  let webhookCount = 0;
  try {
    webhookCount = await dispatchWebhookEvent(
      account.userId,
      eventName,
      {
        accountId: account.id,
        displayName: account.displayName,
        accountEmail: account.accountEmail,
        quotaTotalBytes: state.quotaTotalBytes,
        quotaUsedBytes: state.quotaUsedBytes,
        lowSpaceAlertPct: account.lowSpaceAlertPct,
      },
      db,
    );
  } catch (err) {
    console.error(
      `Failed to dispatch ${eventName} webhook for storage account ${account.id}:`,
      err instanceof Error ? err.message : String(err),
    );
  }

  const webhookSent = webhookCount > 0;
  if (!emailSent && !webhookSent) {
    return false;
  }

  await db
    .update(storageAccounts)
    .set({
      lastAlertedAt: now,
      updatedAt: now,
    })
    .where(eq(storageAccounts.id, account.id));

  await recordActivity(
    {
      userId: account.userId,
      action: eventName,
      resourceType: 'storage_account',
      resourceId: account.id,
      status: decision.reason === 'auth_expired' ? 'failure' : 'success',
      metadata: {
        reason: decision.reason,
        displayName: account.displayName,
        lowSpaceAlertPct: account.lowSpaceAlertPct,
        emailSent,
        webhookDispatched: webhookCount,
      },
    },
    db,
  );

  return true;
}

/**
 * Refresh quota and token health for stale enabled storage accounts (rotated in batches for Cron limits).
 */
export async function refreshStaleAccountQuotas(
  options?: { limit?: number; staleMs?: number; now?: Date },
  db: Database = getDb(),
): Promise<{ refreshed: number; failed: number; alerted: number }> {
  const now = options?.now ?? new Date();
  const limit = options?.limit ?? DEFAULT_REFRESH_LIMIT;
  const staleMs = options?.staleMs ?? DEFAULT_QUOTA_REFRESH_STALE_MS;
  const cutoff = new Date(now.getTime() - staleMs);

  const staleAccounts = await db
    .select()
    .from(storageAccounts)
    .where(
      and(
        eq(storageAccounts.isEnabled, true),
        notInArray(storageAccounts.status, ['disconnected', 'disabled', 'syncing', 'auth_expired']),
        or(isNull(storageAccounts.quotaUpdatedAt), lt(storageAccounts.quotaUpdatedAt, cutoff)),
        or(ne(storageAccounts.status, 'error'), lt(storageAccounts.updatedAt, cutoff)),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${storageAccounts.status} = 'connected' THEN 0 ELSE 1 END`,
      sql`${storageAccounts.quotaUpdatedAt} IS NOT NULL`,
      asc(storageAccounts.quotaUpdatedAt),
    )
    .limit(limit);

  let refreshed = 0;
  let failed = 0;
  let alerted = 0;

  for (const account of staleAccounts) {
    if (
      !account.isEnabled ||
      account.status === 'disconnected' ||
      account.status === 'disabled' ||
      account.status === 'syncing' ||
      account.status === 'auth_expired' ||
      (account.status === 'error' && account.updatedAt >= cutoff)
    ) {
      continue;
    }

    try {
      const adapter = await createProviderAdapter(account);
      const quota = await adapter.getQuota();

      // Do not overwrite disconnected/disabled/syncing/auth_expired state changed mid-flight.
      const [refreshedRow] = await db
        .update(storageAccounts)
        .set({
          quotaTotalBytes: quota.totalBytes,
          quotaUsedBytes: quota.usedBytes,
          quotaAvailableBytes: quota.availableBytes,
          quotaUpdatedAt: now,
          status: 'connected',
          lastError: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(storageAccounts.id, account.id),
            inArray(storageAccounts.status, ['connected', 'error']),
          ),
        )
        .returning({ id: storageAccounts.id });

      if (!refreshedRow) {
        continue;
      }

      refreshed += 1;

      const sent = await dispatchAlertIfNeeded(
        db,
        account,
        {
          status: 'connected',
          quotaTotalBytes: quota.totalBytes,
          quotaUsedBytes: quota.usedBytes,
        },
        now,
      );
      if (sent) {
        alerted += 1;
      }
    } catch (err) {
      failed += 1;
      const expired = isAuthExpiredError(err);
      const nextStatus: ProviderStatus = expired ? 'auth_expired' : 'error';
      const message = err instanceof Error ? err.message : 'Quota refresh failed';

      await db
        .update(storageAccounts)
        .set({
          status: nextStatus,
          lastError: message,
          updatedAt: now,
        })
        .where(eq(storageAccounts.id, account.id));

      if (expired) {
        const sent = await dispatchAlertIfNeeded(
          db,
          account,
          {
            status: 'auth_expired',
            quotaTotalBytes: account.quotaTotalBytes,
            quotaUsedBytes: account.quotaUsedBytes,
          },
          now,
        );
        if (sent) {
          alerted += 1;
        }
      }
    }
  }

  return { refreshed, failed, alerted };
}
