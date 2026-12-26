import type { MigrationJobStatus } from '@akaidrive/shared';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { files, migrationJobs } from '../db/schema.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid } from '../lib/validation.js';
import { requireSession } from '../middleware/auth.js';
import {
  cancelMigrationJob,
  enqueueFileMigrations,
  MigrationError,
  serializeMigrationJob,
  stepMigrationJob,
} from '../services/migrations.js';
import { parseJsonBody, type AppHono } from '../types/hono.js';

const VALID_STATUSES: ReadonlySet<MigrationJobStatus> = new Set([
  'queued',
  'copying',
  'verifying',
  'completed',
  'failed',
  'cancelled',
]);

export function registerMigrationRoutes(app: AppHono): void {
  app.use('/api/migrations', requireSession);
  app.use('/api/migrations/*', requireSession);

  app.post(
    '/api/migrations',
    rateLimit({ bucket: 'migrations-create', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
    const schema = z.object({
      fileIds: z.array(z.string().uuid()).min(1).max(200),
      destinationAccountId: z.string().uuid().nullable().optional(),
      deleteSourceAfterVerify: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid migration request',
          },
        },
        400,
      );
    }

    try {
      const jobs = await enqueueFileMigrations({
        userId: c.get('authUser')!.id,
        fileIds: parsed.data.fileIds,
        destinationAccountId: parsed.data.destinationAccountId ?? null,
        deleteSourceAfterVerify: parsed.data.deleteSourceAfterVerify ?? true,
      });
      return c.json({ success: true, data: jobs.map(serializeMigrationJob) }, 201);
    } catch (err) {
      if (err instanceof MigrationError) {
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.statusCode as ContentfulStatusCode,
        );
      }
      throw err;
    }
  });

  app.get('/api/migrations', async (c) => {
    const rawStatus = c.req.query('status');
    const statusFilter =
      rawStatus && VALID_STATUSES.has(rawStatus as MigrationJobStatus)
        ? (rawStatus as MigrationJobStatus)
        : null;

    if (rawStatus && !statusFilter) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid migration status filter' },
        },
        400,
      );
    }

    const sourceAccountId = c.req.query('sourceAccountId');
    if (sourceAccountId && !isValidUuid(sourceAccountId)) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid sourceAccountId filter' },
        },
        400,
      );
    }

    const activeOnlyRaw = c.req.query('activeOnly');
    const activeOnly = activeOnlyRaw === '1' || activeOnlyRaw === 'true';

    const authUser = c.get('authUser')!;
    const db = getDb();
    const conditions: SQL[] = [eq(migrationJobs.userId, authUser.id)];
    if (statusFilter) {
      conditions.push(eq(migrationJobs.status, statusFilter));
    }
    if (sourceAccountId) {
      conditions.push(eq(migrationJobs.sourceAccountId, sourceAccountId));
    }
    if (activeOnly) {
      conditions.push(inArray(migrationJobs.status, ['queued', 'copying', 'verifying']));
    }

    const rows = await db
      .select({
        id: migrationJobs.id,
        fileId: migrationJobs.fileId,
        fileName: files.name,
        sourceAccountId: migrationJobs.sourceAccountId,
        destinationAccountId: migrationJobs.destinationAccountId,
        status: migrationJobs.status,
        bytesCopied: migrationJobs.bytesCopied,
        totalBytes: migrationJobs.totalBytes,
        deleteSourceAfterVerify: migrationJobs.deleteSourceAfterVerify,
        errorMessage: migrationJobs.errorMessage,
        createdAt: migrationJobs.createdAt,
        updatedAt: migrationJobs.updatedAt,
        finishedAt: migrationJobs.finishedAt,
      })
      .from(migrationJobs)
      .leftJoin(files, eq(migrationJobs.fileId, files.id))
      .where(and(...conditions))
      .orderBy(desc(migrationJobs.createdAt))
      .limit(100);

    return c.json({ success: true, data: rows });
  });

  app.post('/api/migrations/:id/step', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid migration job ID' } },
        400,
      );
    }

    try {
      const updated = await stepMigrationJob(id, c.get('authUser')!.id);
      return c.json({ success: true, data: serializeMigrationJob(updated) });
    } catch (err) {
      if (err instanceof MigrationError) {
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.statusCode as ContentfulStatusCode,
        );
      }
      throw err;
    }
  });

  app.post('/api/migrations/:id/cancel', async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid migration job ID' } },
        400,
      );
    }

    try {
      await cancelMigrationJob(id, c.get('authUser')!.id);
      return c.json({ success: true, data: { cancelled: true } });
    } catch (err) {
      if (err instanceof MigrationError) {
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.statusCode as ContentfulStatusCode,
        );
      }
      throw err;
    }
  });
}
