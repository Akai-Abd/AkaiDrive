import type { ProviderStatus, RoutingPolicy } from '@akaidrive/shared';
import { and, asc, eq, gt, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { routingState, storageAccounts, uploads } from '../db/schema.js';

export interface RoutingCandidate {
  id: string;
  provider: 'google_drive';
  displayName: string;
  isEnabled: boolean;
  status: ProviderStatus;
  priority: number;
  quotaAvailableBytes: number | null; // null = unknown
  reservedBytes: number;
  createdAt: Date;
}

export interface RoutingSelection {
  accountId: string;
  effectiveAvailableBytes: number | null;
}

export class RoutingError extends Error {
  constructor(
    public readonly code: 'INSUFFICIENT_STORAGE' | 'PROVIDER_UNAVAILABLE',
    message: string,
  ) {
    super(message);
  }
}

export function computeEffectiveAvailable(
  candidate: Pick<RoutingCandidate, 'quotaAvailableBytes' | 'reservedBytes'>,
  minFreeReserveBytes: number,
): number | null {
  if (candidate.quotaAvailableBytes === null) return null;
  return candidate.quotaAvailableBytes - candidate.reservedBytes - minFreeReserveBytes;
}

export function isCandidateEligible(
  candidate: RoutingCandidate,
  fileSizeBytes: number,
  minFreeReserveBytes: number,
): boolean {
  if (!candidate.isEnabled || candidate.status !== 'connected') {
    return false;
  }
  const effective = computeEffectiveAvailable(candidate, minFreeReserveBytes);
  // shortcut: excludes null/unknown quota; add quotaUpdatedAt TTL once periodic quota refresh exists
  if (effective === null || effective < fileSizeBytes) {
    return false;
  }
  return true;
}

export function selectDestinationPure(
  candidates: RoutingCandidate[],
  fileSizeBytes: number,
  policy: RoutingPolicy,
  minFreeReserveBytes: number,
  lastRoundRobinAccountId: string | null,
  manualAccountId?: string | null,
): RoutingSelection {
  if (manualAccountId) {
    const manual = candidates.find((c) => c.id === manualAccountId);
    if (!manual || !manual.isEnabled || manual.status !== 'connected') {
      throw new RoutingError(
        'PROVIDER_UNAVAILABLE',
        'Selected storage destination is unavailable or disabled.',
      );
    }
    const effective = computeEffectiveAvailable(manual, minFreeReserveBytes);
    if (effective === null || effective < fileSizeBytes) {
      throw new RoutingError(
        'INSUFFICIENT_STORAGE',
        effective === null
          ? `Destination "${manual.displayName}" has unknown capacity; refresh quota first.`
          : `Destination "${manual.displayName}" does not have enough available capacity.`,
      );
    }
    return { accountId: manual.id, effectiveAvailableBytes: effective };
  }

  const eligible = candidates.filter((c) =>
    isCandidateEligible(c, fileSizeBytes, minFreeReserveBytes),
  );

  if (eligible.length === 0) {
    const hasConnected = candidates.some((c) => c.isEnabled && c.status === 'connected');
    throw new RoutingError(
      hasConnected ? 'INSUFFICIENT_STORAGE' : 'PROVIDER_UNAVAILABLE',
      hasConnected
        ? 'No eligible storage destination has enough available capacity.'
        : 'No connected and enabled storage destinations are available.',
    );
  }

  if (policy === 'most_available') {
    const sorted = [...eligible].sort((a, b) => {
      const effA = computeEffectiveAvailable(a, minFreeReserveBytes)!;
      const effB = computeEffectiveAvailable(b, minFreeReserveBytes)!;
      if (effB !== effA) return effB - effA;
      return a.priority - b.priority;
    });
    const chosen = sorted[0];
    return {
      accountId: chosen.id,
      effectiveAvailableBytes: computeEffectiveAvailable(chosen, minFreeReserveBytes),
    };
  }

  if (policy === 'priority') {
    const sorted = [...eligible].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
    const chosen = sorted[0];
    return {
      accountId: chosen.id,
      effectiveAvailableBytes: computeEffectiveAvailable(chosen, minFreeReserveBytes),
    };
  }

  // round_robin: deterministic order by createdAt + id, pick next after lastRoundRobinAccountId
  const ordered = [...eligible].sort((a, b) => {
    const tDiff = a.createdAt.getTime() - b.createdAt.getTime();
    return tDiff !== 0 ? tDiff : a.id.localeCompare(b.id);
  });

  let chosen = ordered[0];
  if (lastRoundRobinAccountId) {
    const lastIdx = ordered.findIndex((c) => c.id === lastRoundRobinAccountId);
    if (lastIdx >= 0) {
      chosen = ordered[(lastIdx + 1) % ordered.length];
    } else {
      // Find first eligible account after the missing/ineligible last account in full list
      const allOrdered = [...candidates].sort((a, b) => {
        const tDiff = a.createdAt.getTime() - b.createdAt.getTime();
        return tDiff !== 0 ? tDiff : a.id.localeCompare(b.id);
      });
      const prevGlobalIdx = allOrdered.findIndex((c) => c.id === lastRoundRobinAccountId);
      if (prevGlobalIdx >= 0) {
        for (let offset = 1; offset <= allOrdered.length; offset++) {
          const nextCandidate = allOrdered[(prevGlobalIdx + offset) % allOrdered.length];
          const match = ordered.find((e) => e.id === nextCandidate.id);
          if (match) {
            chosen = match;
            break;
          }
        }
      }
    }
  }

  return {
    accountId: chosen.id,
    effectiveAvailableBytes: computeEffectiveAvailable(chosen, minFreeReserveBytes),
  };
}

const RESERVATION_TTL_MS = 60 * 60 * 1000; // 1 hour

export async function reserveDestinationAndCreateUpload(
  input: {
    userId: string;
    folderId: string | null;
    fileName: string;
    mimeType: string;
    expectedSizeBytes: number;
    policy: RoutingPolicy;
    minFreeReserveBytes: number;
    manualAccountId?: string | null;
    idempotencyKey?: string | null;
  },
  db: Database = getDb(),
) {
  const lockedAccounts = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.userId, input.userId))
    .orderBy(asc(storageAccounts.createdAt));

  if (input.idempotencyKey) {
    const [existing] = await db
      .select()
      .from(uploads)
      .where(
        and(
          eq(uploads.userId, input.userId),
          eq(uploads.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);

    if (existing) {
      if (existing.status !== 'failed' && existing.status !== 'cancelled') {
        const existingAccount = lockedAccounts.find((a) => a.id === existing.storageAccountId);
        if (existingAccount) {
          return { upload: existing, account: existingAccount, deduplicated: true };
        }
      } else {
        await db
          .update(uploads)
          .set({ idempotencyKey: null, updatedAt: new Date() })
          .where(eq(uploads.id, existing.id));
      }
    }
  }

  const now = new Date();
  const accountIds = lockedAccounts.map((a) => a.id);

  const reservedMap = new Map<string, number>();
  if (accountIds.length > 0) {
    const reservedRows = await db
      .select({
        storageAccountId: uploads.storageAccountId,
        totalReserved: sql<number>`coalesce(sum(${uploads.reservedBytes}), 0)`,
      })
      .from(uploads)
      .where(
        and(
          inArray(uploads.storageAccountId, accountIds),
          inArray(uploads.status, ['queued', 'preparing', 'uploading', 'processing']),
          gt(uploads.expiresAt, now),
        ),
      )
      .groupBy(uploads.storageAccountId);

    for (const row of reservedRows) {
      reservedMap.set(row.storageAccountId, Number(row.totalReserved));
    }
  }

  const [rrRow] = await db
    .select()
    .from(routingState)
    .where(eq(routingState.userId, input.userId))
    .limit(1);

  const candidates: RoutingCandidate[] = lockedAccounts.map((a) => ({
    id: a.id,
    provider: a.provider,
    displayName: a.displayName,
    isEnabled: a.isEnabled,
    status: a.status,
    priority: a.priority,
    quotaAvailableBytes: a.quotaAvailableBytes,
    reservedBytes: reservedMap.get(a.id) ?? 0,
    createdAt: a.createdAt,
  }));

  const excludedIds = new Set<string>();
  const maxAttempts = Math.max(1, candidates.length);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remainingCandidates = candidates.filter((c) => !excludedIds.has(c.id));
    const selected = selectDestinationPure(
      remainingCandidates,
      input.expectedSizeBytes,
      input.policy,
      input.minFreeReserveBytes,
      rrRow?.lastRoundRobinAccountId ?? null,
      input.manualAccountId,
    );

    const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS);
    const insertUploadQuery = db
      .insert(uploads)
      .values({
        userId: input.userId,
        folderId: input.folderId,
        storageAccountId: selected.accountId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        expectedSizeBytes: input.expectedSizeBytes,
        uploadedBytes: 0,
        reservedBytes: input.expectedSizeBytes,
        idempotencyKey: input.idempotencyKey ?? null,
        status: 'preparing',
        expiresAt,
      })
      .returning();

    let uploadRow: typeof uploads.$inferSelect;
    if (input.policy === 'round_robin' && !input.manualAccountId) {
      const [insertedRows] = await db.batch([
        insertUploadQuery,
        db
          .insert(routingState)
          .values({
            userId: input.userId,
            lastRoundRobinAccountId: selected.accountId,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: routingState.userId,
            set: {
              lastRoundRobinAccountId: selected.accountId,
              updatedAt: now,
            },
          }),
      ]);
      uploadRow = insertedRows[0];
    } else {
      const [inserted] = await insertUploadQuery;
      uploadRow = inserted;
    }

    const selectedAccount = lockedAccounts.find((a) => a.id === selected.accountId)!;

    // Verify no concurrent request oversubscribed this account between read and insert.
    // Order deterministically by (createdAt, id) so only newer overlapping reservations back off.
    if (selectedAccount.quotaAvailableBytes !== null && input.expectedSizeBytes > 0) {
      const [checkRow] = await db
        .select({
          totalReserved: sql<number>`coalesce(sum(${uploads.reservedBytes}), 0)`,
        })
        .from(uploads)
        .where(
          and(
            eq(uploads.storageAccountId, selected.accountId),
            inArray(uploads.status, ['queued', 'preparing', 'uploading', 'processing']),
            gt(uploads.expiresAt, now),
            or(
              lt(uploads.createdAt, uploadRow.createdAt),
              and(eq(uploads.createdAt, uploadRow.createdAt), lte(uploads.id, uploadRow.id)),
            ),
          ),
        );
      const totalReserved = Number(checkRow?.totalReserved ?? 0);
      if (selectedAccount.quotaAvailableBytes - totalReserved - input.minFreeReserveBytes < 0) {
        await db.delete(uploads).where(eq(uploads.id, uploadRow.id));
        if (input.manualAccountId) {
          throw new RoutingError(
            'INSUFFICIENT_STORAGE',
            `Destination "${selectedAccount.displayName}" does not have enough available capacity.`,
          );
        }
        excludedIds.add(selected.accountId);
        continue;
      }
    }

    return { upload: uploadRow, account: selectedAccount, deduplicated: false };
  }

  throw new RoutingError(
    'INSUFFICIENT_STORAGE',
    'No eligible storage destination has enough available capacity.',
  );
}
