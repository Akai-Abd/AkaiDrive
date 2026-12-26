import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { folders, routingRules, storageAccounts } from '../db/schema.js';
import { isValidUuid } from '../lib/validation.js';
import { requireSession } from '../middleware/auth.js';
import { normalizeExtension, normalizeMimePrefix } from '../services/routing-rules.js';
import { parseJsonBody, type AppHono } from '../types/hono.js';

const policyOverrideSchema = z.enum(['most_available', 'round_robin', 'priority']);
const sizeBoundSchema = z.number().int().finite().min(0).max(Number.MAX_SAFE_INTEGER);

const createRuleSchema = z.object({
  name: z.string().trim().min(1, 'Rule name is required').max(120),
  priority: z.number().int().min(0).max(10_000).optional().default(100),
  isEnabled: z.boolean().optional().default(true),
  matchFolderId: z.string().uuid().nullable().optional(),
  matchMimePrefix: z.string().max(120).nullable().optional(),
  matchExtension: z.string().max(32).nullable().optional(),
  minSizeBytes: sizeBoundSchema.nullable().optional(),
  maxSizeBytes: sizeBoundSchema.nullable().optional(),
  targetAccountId: z.string().uuid().nullable().optional(),
  policyOverride: policyOverrideSchema.nullable().optional(),
});

const updateRuleSchema = z.object({
  name: z.string().trim().min(1, 'Rule name is required').max(120).optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  isEnabled: z.boolean().optional(),
  matchFolderId: z.string().uuid().nullable().optional(),
  matchMimePrefix: z.string().max(120).nullable().optional(),
  matchExtension: z.string().max(32).nullable().optional(),
  minSizeBytes: sizeBoundSchema.nullable().optional(),
  maxSizeBytes: sizeBoundSchema.nullable().optional(),
  targetAccountId: z.string().uuid().nullable().optional(),
  policyOverride: policyOverrideSchema.nullable().optional(),
});

export function registerRoutingRulesRoutes(app: AppHono): void {
  // In Hono, '/api/routing-rules/*' matches both the collection and item routes.
  app.use('/api/routing-rules/*', requireSession);

  app.get('/api/routing-rules', async (c) => {
    const db = getDb();
    const rows = await db
      .select()
      .from(routingRules)
      .where(eq(routingRules.userId, c.get('authUser')!.id))
      .orderBy(asc(routingRules.priority), asc(routingRules.createdAt));

    return c.json({ success: true, data: rows });
  });

  app.post('/api/routing-rules', async (c) => {
    const parsed = createRuleSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid routing rule payload',
          },
        },
        400,
      );
    }

    const data = parsed.data;
    const targetAccountId = data.targetAccountId ?? null;
    const policyOverride = data.policyOverride ?? null;
    if (!targetAccountId && !policyOverride) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Select a target Drive, a policy override, or both.',
          },
        },
        400,
      );
    }

    const minSizeBytes = data.minSizeBytes ?? null;
    const maxSizeBytes = data.maxSizeBytes ?? null;
    if (minSizeBytes !== null && maxSizeBytes !== null && minSizeBytes > maxSizeBytes) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Minimum size must be less than or equal to maximum size.',
          },
        },
        400,
      );
    }

    const authUser = c.get('authUser')!;
    const db = getDb();
    const matchFolderId = data.matchFolderId ?? null;

    if (matchFolderId) {
      const [folder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, matchFolderId),
            eq(folders.userId, authUser.id),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!folder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Target folder not found' } },
          404,
        );
      }
    }

    if (targetAccountId) {
      const [account] = await db
        .select({ id: storageAccounts.id })
        .from(storageAccounts)
        .where(and(eq(storageAccounts.id, targetAccountId), eq(storageAccounts.userId, authUser.id)))
        .limit(1);
      if (!account) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Target storage account not found' } },
          404,
        );
      }
    }

    const [created] = await db
      .insert(routingRules)
      .values({
        userId: authUser.id,
        name: data.name,
        priority: data.priority,
        isEnabled: data.isEnabled,
        matchFolderId,
        matchMimePrefix: normalizeMimePrefix(data.matchMimePrefix),
        matchExtension: normalizeExtension(data.matchExtension),
        minSizeBytes,
        maxSizeBytes,
        targetAccountId,
        policyOverride,
      })
      .returning();

    return c.json({ success: true, data: created }, 201);
  });

  app.patch('/api/routing-rules/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid routing rule ID' } },
        400,
      );
    }

    const parsed = updateRuleSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid routing rule update',
          },
        },
        400,
      );
    }

    const authUser = c.get('authUser')!;
    const db = getDb();
    const [existing] = await db
      .select()
      .from(routingRules)
      .where(and(eq(routingRules.id, id), eq(routingRules.userId, authUser.id)))
      .limit(1);

    if (!existing) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Routing rule not found' } },
        404,
      );
    }

    const data = parsed.data;
    const nextMinSizeBytes =
      data.minSizeBytes !== undefined ? data.minSizeBytes : existing.minSizeBytes;
    const nextMaxSizeBytes =
      data.maxSizeBytes !== undefined ? data.maxSizeBytes : existing.maxSizeBytes;
    if (nextMinSizeBytes !== null && nextMaxSizeBytes !== null && nextMinSizeBytes > nextMaxSizeBytes) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Minimum size must be less than or equal to maximum size.',
          },
        },
        400,
      );
    }

    const nextTargetAccountId =
      data.targetAccountId !== undefined ? data.targetAccountId : existing.targetAccountId;
    const nextPolicyOverride =
      data.policyOverride !== undefined ? data.policyOverride : existing.policyOverride;
    if (!nextTargetAccountId && !nextPolicyOverride) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Select a target Drive, a policy override, or both.',
          },
        },
        400,
      );
    }

    if (data.matchFolderId !== undefined && data.matchFolderId !== null) {
      const [folder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, data.matchFolderId),
            eq(folders.userId, authUser.id),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!folder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Target folder not found' } },
          404,
        );
      }
    }

    if (data.targetAccountId !== undefined && data.targetAccountId !== null) {
      const [account] = await db
        .select({ id: storageAccounts.id })
        .from(storageAccounts)
        .where(
          and(
            eq(storageAccounts.id, data.targetAccountId),
            eq(storageAccounts.userId, authUser.id),
          ),
        )
        .limit(1);
      if (!account) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Target storage account not found' } },
          404,
        );
      }
    }

    const [updated] = await db
      .update(routingRules)
      .set({
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.priority !== undefined ? { priority: data.priority } : {}),
        ...(data.isEnabled !== undefined ? { isEnabled: data.isEnabled } : {}),
        ...(data.matchFolderId !== undefined ? { matchFolderId: data.matchFolderId } : {}),
        ...(data.matchMimePrefix !== undefined
          ? { matchMimePrefix: normalizeMimePrefix(data.matchMimePrefix) }
          : {}),
        ...(data.matchExtension !== undefined
          ? { matchExtension: normalizeExtension(data.matchExtension) }
          : {}),
        ...(data.minSizeBytes !== undefined ? { minSizeBytes: data.minSizeBytes } : {}),
        ...(data.maxSizeBytes !== undefined ? { maxSizeBytes: data.maxSizeBytes } : {}),
        ...(data.targetAccountId !== undefined ? { targetAccountId: data.targetAccountId } : {}),
        ...(data.policyOverride !== undefined ? { policyOverride: data.policyOverride } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(routingRules.id, id), eq(routingRules.userId, authUser.id)))
      .returning();

    return c.json({ success: true, data: updated });
  });

  app.delete('/api/routing-rules/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid routing rule ID' } },
        400,
      );
    }

    const db = getDb();
    const deleted = await db
      .delete(routingRules)
      .where(and(eq(routingRules.id, id), eq(routingRules.userId, c.get('authUser')!.id)))
      .returning({ id: routingRules.id });

    if (deleted.length === 0) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Routing rule not found' } },
        404,
      );
    }

    return c.json({ success: true, data: { deleted: true } });
  });
}
