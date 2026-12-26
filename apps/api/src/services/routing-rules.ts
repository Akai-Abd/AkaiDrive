import type { RoutingPolicy } from '@akaidrive/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { folders, type routingRules } from '../db/schema.js';
import { getFileExtension } from '../lib/validation.js';

export type RoutingRuleRow = typeof routingRules.$inferSelect;

export interface RoutingRuleMatchInput {
  folderId: string | null;
  ancestorFolderIds?: string[];
  mimeType: string;
  fileName: string;
  sizeBytes: number;
}

export interface RoutingRuleEvaluation {
  targetAccountId?: string;
  policyOverride?: RoutingPolicy;
  matchedRuleId?: string;
}

const MAX_ANCESTOR_DEPTH = 32;

export function normalizeMimePrefix(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeExtension(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/^\.+/, '').toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function evaluateRoutingRulesPure(
  rules: Array<RoutingRuleRow>,
  input: RoutingRuleMatchInput,
): RoutingRuleEvaluation {
  const enabledRules = rules
    .filter((rule) => rule.isEnabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

  if (enabledRules.length === 0) return {};

  const folderChain = new Set<string>();
  if (input.folderId) folderChain.add(input.folderId);
  if (input.ancestorFolderIds) {
    for (const ancestorId of input.ancestorFolderIds) {
      if (ancestorId) folderChain.add(ancestorId);
    }
  }

  const normalizedMime = input.mimeType.split(';')[0].trim().toLowerCase();
  const fileExt = getFileExtension(input.fileName);

  for (const rule of enabledRules) {
    if (rule.matchFolderId && !folderChain.has(rule.matchFolderId)) {
      continue;
    }

    const mimePrefix = normalizeMimePrefix(rule.matchMimePrefix);
    if (mimePrefix && !normalizedMime.startsWith(mimePrefix)) {
      continue;
    }

    const ext = normalizeExtension(rule.matchExtension);
    if (ext && fileExt !== ext) {
      continue;
    }

    if (rule.minSizeBytes !== null && input.sizeBytes < rule.minSizeBytes) {
      continue;
    }

    if (rule.maxSizeBytes !== null && input.sizeBytes > rule.maxSizeBytes) {
      continue;
    }

    return {
      matchedRuleId: rule.id,
      ...(rule.targetAccountId ? { targetAccountId: rule.targetAccountId } : {}),
      ...(rule.policyOverride ? { policyOverride: rule.policyOverride } : {}),
    };
  }

  return {};
}

export async function loadAncestorFolderIds(
  userId: string,
  folderId: string,
  db: Database = getDb(),
): Promise<string[]> {
  const rows = await db
    .select({ id: folders.id, parentId: folders.parentId })
    .from(folders)
    .where(and(eq(folders.userId, userId), isNull(folders.deletedAt)));

  const folderMap = new Map(rows.map((row) => [row.id, row.parentId]));
  if (!folderMap.has(folderId)) return [];

  const ancestors: string[] = [];
  const seen = new Set<string>([folderId]);
  let parentId = folderMap.get(folderId) ?? null;

  while (parentId && ancestors.length < MAX_ANCESTOR_DEPTH && !seen.has(parentId)) {
    seen.add(parentId);
    if (!folderMap.has(parentId)) break;
    ancestors.push(parentId);
    parentId = folderMap.get(parentId) ?? null;
  }

  return ancestors;
}
