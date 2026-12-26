import { ALL_WEBHOOK_EVENTS } from '@akaidrive/shared';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { getDb } from '../db/index.js';
import { webhookDeliveries, webhooks } from '../db/schema.js';
import { encryptSecret, generateSecureToken } from '../lib/crypto.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid } from '../lib/validation.js';
import { requireSession } from '../middleware/auth.js';
import { deliverWebhook, validateWebhookUrl, type WebhookRow } from '../services/webhooks.js';
import { parseJsonBody, type AppHono } from '../types/hono.js';

const eventSchema = z.enum(ALL_WEBHOOK_EVENTS);

const createWebhookSchema = z.object({
  name: z.string().trim().min(1, 'Webhook name is required').max(120),
  url: z.string().trim().min(1, 'Webhook URL is required').max(2048),
  events: z
    .array(eventSchema)
    .min(1, 'Select at least one webhook event')
    .max(ALL_WEBHOOK_EVENTS.length * 2),
  isEnabled: z.boolean().optional().default(true),
});

const updateWebhookSchema = z.object({
  name: z.string().trim().min(1, 'Webhook name is required').max(120).optional(),
  url: z.string().trim().min(1, 'Webhook URL is required').max(2048).optional(),
  events: z
    .array(eventSchema)
    .min(1, 'Select at least one webhook event')
    .max(ALL_WEBHOOK_EVENTS.length * 2)
    .optional(),
  isEnabled: z.boolean().optional(),
});

function serializeWebhook(row: WebhookRow) {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events: row.eventsJson,
    isEnabled: row.isEnabled,
    lastStatusCode: row.lastStatusCode,
    lastDeliveredAt: row.lastDeliveredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function registerWebhookRoutes(app: AppHono): void {
  app.use('/api/webhooks/*', requireSession);

  app.get('/api/webhooks', async (c) => {
    const db = getDb();
    const rows = await db
      .select()
      .from(webhooks)
      .where(eq(webhooks.userId, c.get('authUser')!.id))
      .orderBy(desc(webhooks.createdAt));

    return c.json({ success: true, data: rows.map(serializeWebhook) });
  });

  app.post('/api/webhooks', async (c) => {
    const parsed = createWebhookSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid webhook payload',
          },
        },
        400,
      );
    }

    const urlCheck = validateWebhookUrl(parsed.data.url);
    if (!urlCheck.ok) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: urlCheck.reason },
        },
        400,
      );
    }

    const signingSecret = `whsec_${generateSecureToken(24)}`;
    const secretEncrypted = await encryptSecret(signingSecret, getEnv().ENCRYPTION_KEY);
    const dedupedEvents = [...new Set(parsed.data.events)];
    const db = getDb();

    const [created] = await db
      .insert(webhooks)
      .values({
        userId: c.get('authUser')!.id,
        name: parsed.data.name,
        url: urlCheck.url.toString(),
        secretEncrypted,
        eventsJson: dedupedEvents,
        isEnabled: parsed.data.isEnabled,
      })
      .returning();

    return c.json(
      {
        success: true,
        data: {
          ...serializeWebhook(created),
          signingSecret,
        },
      },
      201,
    );
  });

  app.patch('/api/webhooks/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook ID' } },
        400,
      );
    }

    const parsed = updateWebhookSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid webhook update',
          },
        },
        400,
      );
    }

    let nextUrl: string | undefined;
    if (parsed.data.url !== undefined) {
      const urlCheck = validateWebhookUrl(parsed.data.url);
      if (!urlCheck.ok) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: urlCheck.reason } },
          400,
        );
      }
      nextUrl = urlCheck.url.toString();
    }

    const authUser = c.get('authUser')!;
    const db = getDb();
    const [existing] = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, id), eq(webhooks.userId, authUser.id)))
      .limit(1);

    if (!existing) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Webhook not found' } },
        404,
      );
    }

    const [updated] = await db
      .update(webhooks)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(nextUrl !== undefined ? { url: nextUrl } : {}),
        ...(parsed.data.events !== undefined
          ? { eventsJson: [...new Set(parsed.data.events)] }
          : {}),
        ...(parsed.data.isEnabled !== undefined ? { isEnabled: parsed.data.isEnabled } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(webhooks.id, id), eq(webhooks.userId, authUser.id)))
      .returning();

    return c.json({ success: true, data: serializeWebhook(updated) });
  });

  app.delete('/api/webhooks/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook ID' } },
        400,
      );
    }

    const db = getDb();
    const deleted = await db
      .delete(webhooks)
      .where(and(eq(webhooks.id, id), eq(webhooks.userId, c.get('authUser')!.id)))
      .returning({ id: webhooks.id });

    if (deleted.length === 0) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Webhook not found' } },
        404,
      );
    }

    return c.json({ success: true, data: { deleted: true } });
  });

  app.post(
    '/api/webhooks/:id/test',
    rateLimit({ bucket: 'webhook-test', maxRequests: 15, windowSeconds: 60 }),
    async (c) => {
      const id = c.req.param('id');
      if (!isValidUuid(id)) {
        return c.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook ID' } },
          400,
        );
      }

      const db = getDb();
      const [hook] = await db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.id, id), eq(webhooks.userId, c.get('authUser')!.id)))
        .limit(1);

      if (!hook) {
        return c.json(
          { success: false, error: { code: 'NOT_FOUND', message: 'Webhook not found' } },
          404,
        );
      }

      const event = hook.eventsJson[0] ?? 'file.uploaded';
      const delivery = await deliverWebhook(
        hook,
        event,
        { test: true, message: 'AkaiDrive webhook test delivery', webhookId: hook.id },
        db,
      );

      return c.json({ success: true, data: delivery });
    },
  );

  app.get('/api/webhooks/:id/deliveries', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook ID' } },
        400,
      );
    }

    const db = getDb();
    const [hook] = await db
      .select({ id: webhooks.id })
      .from(webhooks)
      .where(and(eq(webhooks.id, id), eq(webhooks.userId, c.get('authUser')!.id)))
      .limit(1);

    if (!hook) {
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Webhook not found' } },
        404,
      );
    }

    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, hook.id))
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(50);

    return c.json({ success: true, data: deliveries });
  });
}
