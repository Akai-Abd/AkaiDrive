import { ALL_API_KEY_SCOPES, type ApiKeyScope } from '@akaidrive/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getEnv, scheduleBackground } from '../config/env.js';
import { getDb } from '../db/index.js';
import { apiKeys, files, folders, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import { generateSecureToken, sha256Hex } from '../lib/crypto.js';
import { sendMail } from '../lib/mailer.js';
import { isValidUuid } from '../lib/validation.js';
import { requireAdmin, requireSession } from '../middleware/auth.js';
import {
  getEmailVerificationRequired,
  getGoogleOAuthConfig,
  getRecycleRetentionDays,
  saveGoogleOAuthConfig,
  setEmailVerificationRequired,
  setRecycleRetentionDays,
} from '../services/settings.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

export function registerAdminAndKeyRoutes(app: AppHono): void {
  app.get('/api/api-keys', requireSession, async (c) => {
    const db = getDb();
    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopesJson: apiKeys.scopesJson,
        scopedFolderId: apiKeys.scopedFolderId,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.userId, c.get('authUser')!.id))
      .orderBy(desc(apiKeys.createdAt));
    return c.json({ success: true, data: rows });
  });

  app.post('/api/api-keys', requireSession, async (c) => {
    const schema = z.object({
      name: z.string().trim().min(1).max(80),
      expiresInDays: z.number().int().positive().max(3650).nullable().optional(),
      scopes: z.array(z.enum(ALL_API_KEY_SCOPES)).min(1).max(ALL_API_KEY_SCOPES.length).optional(),
      scopedFolderId: z.string().uuid().nullable().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid input' },
        },
        400,
      );
    }

    const db = getDb();
    const authUser = c.get('authUser')!;
    const scopes: ApiKeyScope[] = parsed.data.scopes
      ? Array.from(new Set(parsed.data.scopes))
      : ['files:write'];
    const scopedFolderId = parsed.data.scopedFolderId ?? null;

    if (scopedFolderId) {
      const [folder] = await db
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.id, scopedFolderId),
            eq(folders.userId, authUser.id),
            isNull(folders.deletedAt),
          ),
        )
        .limit(1);
      if (!folder) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Scoped folder not found' } },
          404,
        );
      }
    }

    const rawSecret = `akd_live_${generateSecureToken(28)}`;
    const prefix = rawSecret.slice(0, 16);
    const expiresAt = parsed.data.expiresInDays
      ? new Date(Date.now() + parsed.data.expiresInDays * 86_400_000)
      : null;

    const [created] = await db
      .insert(apiKeys)
      .values({
        userId: authUser.id,
        name: parsed.data.name,
        keyPrefix: prefix,
        keyHash: await sha256Hex(rawSecret),
        scopesJson: scopes,
        scopedFolderId,
        expiresAt,
      })
      .returning();

    await recordActivity({
      userId: authUser.id,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: created.id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { name: created.name, scopes, scopedFolderId },
    });

    return c.json(
      {
        success: true,
        data: {
          id: created.id,
          name: created.name,
          keyPrefix: created.keyPrefix,
          scopesJson: created.scopesJson,
          scopedFolderId: created.scopedFolderId,
          rawKey: rawSecret,
          expiresAt: created.expiresAt,
          createdAt: created.createdAt,
        },
      },
      201,
    );
  });

  app.delete('/api/api-keys/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid API key ID' } },
        400,
      );
    }
    const db = getDb();
    const authUser = c.get('authUser')!;
    const [existing] = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, authUser.id)))
      .limit(1);

    if (!existing) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'API key not found' } }, 404);
    }

    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
    await recordActivity({
      userId: authUser.id,
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
    });

    return c.json({ success: true, data: { revoked: true } });
  });

  app.get('/api/admin/settings', requireAdmin, async (c) => {
    const db = getDb();
    const [oauth, retentionDays, emailVerificationRequired] = await Promise.all([
      getGoogleOAuthConfig(db),
      getRecycleRetentionDays(db),
      getEmailVerificationRequired(db),
    ]);

    return c.json({
      success: true,
      data: {
        googleOAuth: {
          clientId: oauth.clientId,
          hasClientSecret: Boolean(oauth.clientSecret),
          redirectUri: oauth.redirectUri,
          source: oauth.source,
        },
        recycleRetentionDays: retentionDays,
        emailVerificationRequired,
      },
    });
  });

  app.put('/api/admin/settings/google-oauth', requireAdmin, async (c) => {
    const schema = z.object({
      clientId: z.string().trim().min(1, 'Google Client ID is required'),
      clientSecret: z.string().trim().optional(),
      redirectUri: z.string().trim().url('Valid Redirect URI is required'),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid OAuth settings' },
        },
        400,
      );
    }

    const parsedRedirect = new URL(parsed.data.redirectUri);
    const isLocalHttp =
      getEnv().NODE_ENV !== 'production' &&
      parsedRedirect.protocol === 'http:' &&
      (parsedRedirect.hostname === 'localhost' || parsedRedirect.hostname === '127.0.0.1');
    if (parsedRedirect.protocol !== 'https:' && !isLocalHttp) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Redirect URI must use HTTPS',
          },
        },
        400,
      );
    }

    const db = getDb();
    const existing = await getGoogleOAuthConfig(db);
    if (!parsed.data.clientSecret && !existing.clientSecret) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Google Client Secret is required' } },
        400,
      );
    }

    const authUser = c.get('authUser')!;
    await saveGoogleOAuthConfig(parsed.data, authUser.id, db);
    await recordActivity({
      userId: authUser.id,
      action: 'admin.oauth_updated',
      resourceType: 'settings',
      status: 'success',
      ip: getClientIp(c),
    });

    return c.json({ success: true, data: { saved: true } });
  });

  app.put('/api/admin/settings/retention', requireAdmin, async (c) => {
    const schema = z.object({ recycleRetentionDays: z.number().int().min(1).max(3650) });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Retention days must be between 1 and 3650' } },
        400,
      );
    }
    await setRecycleRetentionDays(parsed.data.recycleRetentionDays, c.get('authUser')!.id);
    return c.json({ success: true, data: { recycleRetentionDays: parsed.data.recycleRetentionDays } });
  });

  app.put('/api/admin/settings/auth', requireAdmin, async (c) => {
    const schema = z.object({ emailVerificationRequired: z.boolean() });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid auth settings' } },
        400,
      );
    }
    await setEmailVerificationRequired(parsed.data.emailVerificationRequired, c.get('authUser')!.id);
    return c.json({
      success: true,
      data: { emailVerificationRequired: parsed.data.emailVerificationRequired },
    });
  });

  app.get('/api/admin/users', requireAdmin, async (c) => {
    const db = getDb();
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        driveAccessStatus: users.driveAccessStatus,
        driveAccessEmail: users.driveAccessEmail,
        driveAccessRequestedAt: users.driveAccessRequestedAt,
        driveAccessReviewedAt: users.driveAccessReviewedAt,
        emailVerifiedAt: users.emailVerifiedAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.createdAt);
    return c.json({ success: true, data: rows });
  });

  app.patch('/api/admin/users/:id/role', requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid user ID' } }, 400);
    }
    const schema = z.object({ role: z.enum(['admin', 'user']) });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid role' } }, 400);
    }

    const authUser = c.get('authUser')!;
    if (id === authUser.id && parsed.data.role !== 'admin') {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Cannot demote your own administrator account' } },
        400,
      );
    }

    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({ role: parsed.data.role, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning({ id: users.id, email: users.email, role: users.role });

    if (!updated) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
    }

    await recordActivity({
      userId: authUser.id,
      action: 'admin.user_role_updated',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { role: parsed.data.role },
    });

    return c.json({ success: true, data: updated });
  });

  app.patch('/api/admin/users/:id/drive-access', requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid user ID' } }, 400);
    }

    const schema = z.object({ status: z.enum(['approved', 'rejected']) });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status' } }, 400);
    }

    const now = new Date();
    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({
        driveAccessStatus: parsed.data.status,
        driveAccessReviewedAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, id))
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        driveAccessStatus: users.driveAccessStatus,
        driveAccessEmail: users.driveAccessEmail,
        driveAccessReviewedAt: users.driveAccessReviewedAt,
      });

    if (!updated) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
    }

    const authUser = c.get('authUser')!;
    await recordActivity({
      userId: authUser.id,
      action: 'admin.user_drive_access_updated',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: {
        status: parsed.data.status,
        driveAccessEmail: updated.driveAccessEmail ?? updated.email,
      },
    });

    const targetEmail = updated.driveAccessEmail || updated.email;
    const subject =
      parsed.data.status === 'approved'
        ? 'Your AkaiDrive Google Drive access is approved'
        : 'Update on your AkaiDrive Google Drive access request';
    const body =
      parsed.data.status === 'approved'
        ? `Hi ${updated.name},\n\nYour request to connect Google Drive (${targetEmail}) has been approved. Visit Storage Accounts in AkaiDrive to connect your Google Drive.`
        : `Hi ${updated.name},\n\nYour request to connect Google Drive (${targetEmail}) was declined. You can submit a new request with a valid Google email from Storage Accounts.`;
    scheduleBackground(sendMail(updated.email, subject, body));

    return c.json({ success: true, data: updated });
  });

  app.delete('/api/admin/users/:id', requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid user ID' } }, 400);
    }

    const authUser = c.get('authUser')!;
    if (id === authUser.id) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Cannot remove your own administrator account' } },
        400,
      );
    }

    const db = getDb();
    // Delete api_keys and files first: 0002 omitted ON DELETE SET NULL on api_keys.scoped_folder_id, and files.storageAccountId is ON DELETE RESTRICT.
    const [, , deletedRows] = await db.batch([
      db.delete(apiKeys).where(eq(apiKeys.userId, id)),
      db.delete(files).where(eq(files.userId, id)),
      db.delete(users).where(eq(users.id, id)).returning({ id: users.id, email: users.email }),
    ]);
    const deleted = deletedRows[0];

    if (!deleted) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
    }

    await recordActivity({
      userId: authUser.id,
      action: 'admin.user_removed',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      ip: getClientIp(c),
      metadata: { email: deleted.email },
    });

    return c.json({ success: true, data: { removed: true, id: deleted.id } });
  });
}
