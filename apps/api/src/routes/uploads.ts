import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { uploads } from '../db/schema.js';
import { rateLimit } from '../lib/rate-limit.js';
import { isValidUuid, readBodyBounded } from '../lib/validation.js';
import { isTargetWithinApiKeyScope, requireApiKey, requireSession } from '../middleware/auth.js';
import { RoutingError } from '../services/routing.js';
import {
  cancelUpload,
  initiateUpload,
  processUploadChunk,
  processUploadStream,
  UploadChunkError,
} from '../services/uploads.js';
import { getClientIp, parseJsonBody, type AppContext, type AppHono } from '../types/hono.js';

const MAX_CHUNK_REQUEST_BYTES = 64 * 1024 * 1024; // Must stay below Cloudflare's 100 MB request cap

export const initUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(255).default('application/octet-stream'),
  sizeBytes: z.number().int().min(0),
  folderId: z.string().uuid().nullable().optional(),
  storageAccountId: z.string().uuid().nullable().optional(),
  excludeAccountIds: z.array(z.string().uuid()).max(20).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export async function executeInitUpload(
  c: AppContext,
  data: z.infer<typeof initUploadSchema>,
  folderId: string | null,
): Promise<Response> {
  const user = c.get('authUser')!;
  try {
    const { upload, account } = await initiateUpload({
      userId: user.id,
      folderId,
      fileName: data.fileName,
      mimeType: data.mimeType,
      expectedSizeBytes: data.sizeBytes,
      routingPolicy: user.routingPolicy,
      minFreeReserveBytes: user.minFreeReserveBytes,
      manualAccountId: data.storageAccountId ?? null,
      excludeAccountIds: data.excludeAccountIds,
      idempotencyKey: data.idempotencyKey ?? null,
    });

    return c.json(
      {
        success: true,
        data: {
          uploadId: upload.id,
          storageAccountId: account.id,
          storageAccountName: account.displayName,
          provider: account.provider,
          status: upload.status,
        },
      },
      201,
    );
  } catch (err) {
    if (err instanceof RoutingError) {
      return c.json(
        {
          success: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        },
        err.code === 'INSUFFICIENT_STORAGE' ? 507 : 503,
      );
    }
    const code = (err as Error & { code?: string }).code || 'INVALID_FILE';
    return c.json(
      {
        success: false,
        error: { code, message: err instanceof Error ? err.message : 'Upload init failed' },
      },
      code === 'FILE_TOO_LARGE' ? 413 : 400,
    );
  }
}

export async function executeChunkUpload(
  c: AppContext,
  uploadId: string,
  userId: string,
): Promise<Response> {
  const startRaw = c.req.header('x-chunk-start');
  const startByte = Number(startRaw);
  if (startRaw === undefined || !Number.isInteger(startByte) || startByte < 0) {
    return c.json(
      {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'x-chunk-start header must be a non-negative integer' },
      },
      400,
    );
  }

  const finalHeader = String(c.req.header('x-chunk-final') ?? '').toLowerCase();
  const isFinal = finalHeader === '1' || finalHeader === 'true';
  const allowFailover = c.req.header('x-allow-failover') === '1';

  try {
    const contentLengthHeader = c.req.header('content-length');
    const declaredLen = contentLengthHeader !== undefined ? Number(contentLengthHeader) : Number.NaN;

    let chunk: Uint8Array | ReadableStream<Uint8Array>;
    let chunkLength: number;

    // Stream zero-buffer directly to Google Drive when Content-Length > 0, staying well under Workers' 128 MB RAM cap.
    if (c.req.raw.body && Number.isInteger(declaredLen) && declaredLen > 0) {
      if (declaredLen > MAX_CHUNK_REQUEST_BYTES) {
        throw new UploadChunkError(413, 'CHUNK_TOO_LARGE', `Chunk exceeds ${MAX_CHUNK_REQUEST_BYTES} bytes`);
      }
      chunk = c.req.raw.body;
      chunkLength = declaredLen;
    } else if (declaredLen === 0) {
      chunk = new Uint8Array(0);
      chunkLength = 0;
    } else {
      const buf = await readBodyBounded(c.req.raw.body, MAX_CHUNK_REQUEST_BYTES);
      if (!buf) {
        throw new UploadChunkError(413, 'CHUNK_TOO_LARGE', `Chunk exceeds ${MAX_CHUNK_REQUEST_BYTES} bytes`);
      }
      chunk = buf;
      chunkLength = buf.byteLength;
    }

    const result = await processUploadChunk({
      uploadId,
      userId,
      startByte,
      chunk,
      chunkLength,
      isFinal,
      ip: getClientIp(c),
      allowFailover,
    });

    return c.json({
      success: true,
      data: {
        uploadId: result.upload.id,
        uploadedBytes: result.completed ? result.file.sizeBytes : result.upload.uploadedBytes,
        completed: result.completed,
        file: result.completed ? result.file : undefined,
      },
    });
  } catch (err) {
    if (err instanceof UploadChunkError) {
      return c.json(
        {
          success: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        },
        err.statusCode as 400 | 404 | 409 | 413 | 503,
      );
    }
    return c.json(
      {
        success: false,
        error: {
          code: 'UPLOAD_FAILED',
          message: err instanceof Error ? err.message : 'Chunk upload failed',
        },
      },
      500,
    );
  }
}

export function registerUploadRoutes(app: AppHono): void {
  app.get('/api/uploads', requireSession, async (c) => {
    const db = getDb();
    const rows = await db
      .select({
        id: uploads.id,
        userId: uploads.userId,
        folderId: uploads.folderId,
        storageAccountId: uploads.storageAccountId,
        fileName: uploads.fileName,
        mimeType: uploads.mimeType,
        expectedSizeBytes: uploads.expectedSizeBytes,
        uploadedBytes: uploads.uploadedBytes,
        reservedBytes: uploads.reservedBytes,
        status: uploads.status,
        errorCode: uploads.errorCode,
        errorMessage: uploads.errorMessage,
        fileId: uploads.fileId,
        expiresAt: uploads.expiresAt,
        createdAt: uploads.createdAt,
        updatedAt: uploads.updatedAt,
      })
      .from(uploads)
      .where(eq(uploads.userId, c.get('authUser')!.id))
      .orderBy(desc(uploads.createdAt))
      .limit(30);
    return c.json({ success: true, data: rows });
  });

  app.post('/api/uploads/init', requireSession, async (c) => {
    const parsed = initUploadSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'INVALID_FILE', message: parsed.error.issues[0]?.message || 'Invalid upload metadata' },
        },
        400,
      );
    }

    return executeInitUpload(c, parsed.data, parsed.data.folderId ?? null);
  });

  app.put('/api/uploads/:id/chunk', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }

    return executeChunkUpload(c, id, c.get('authUser')!.id);
  });

  app.post('/api/uploads/:id/cancel', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }
    try {
      await cancelUpload(id, c.get('authUser')!.id);
      return c.json({ success: true, data: { cancelled: true } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Not found';
      const isConflict = /actively processing|cannot cancel/i.test(msg);
      return c.json(
        {
          success: false,
          error: { code: isConflict ? 'UPLOAD_CONFLICT' : 'NOT_FOUND', message: msg },
        },
        isConflict ? 409 : 404,
      );
    }
  });

  // External Developer Upload API (multipart via Web FormData; subject to Cloudflare's 100 MB request cap)
  app.post(
    '/api/v1/uploads',
    rateLimit({ bucket: 'api-v1-upload', maxRequests: 30, windowSeconds: 60 }),
    requireApiKey,
    async (c) => {
    const user = c.get('authUser')!;
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.json(
        { success: false, error: { code: 'INVALID_FILE', message: 'Expected multipart/form-data body' } },
        400,
      );
    }

    const fileField = form.get('file');
    if (!(fileField instanceof File)) {
      return c.json(
        { success: false, error: { code: 'INVALID_FILE', message: 'No file field supplied in multipart body' } },
        400,
      );
    }

    const folderIdRaw = form.get('folder_id');
    const storageAccountIdRaw = form.get('storage_account_id');
    const folderId = typeof folderIdRaw === 'string' && folderIdRaw.trim() ? folderIdRaw.trim() : null;
    const storageAccountId =
      typeof storageAccountIdRaw === 'string' && storageAccountIdRaw.trim()
        ? storageAccountIdRaw.trim()
        : null;

    if (folderId && !isValidUuid(folderId)) {
      return c.json(
        { success: false, error: { code: 'INVALID_FILE', message: 'folder_id must be a valid UUID' } },
        400,
      );
    }
    if (storageAccountId && !isValidUuid(storageAccountId)) {
      return c.json(
        { success: false, error: { code: 'INVALID_FILE', message: 'storage_account_id must be a valid UUID' } },
        400,
      );
    }

    const apiKeyFolderId = c.get('apiKeyFolderId') ?? null;
    const resolvedFolderId = folderId ?? apiKeyFolderId;
    if (apiKeyFolderId) {
      const allowed = await isTargetWithinApiKeyScope(user.id, resolvedFolderId, apiKeyFolderId);
      if (!allowed) {
        return c.json(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'API key is restricted to its scoped folder' },
          },
          403,
        );
      }
    }

    try {
      const { upload, account } = await initiateUpload({
        userId: user.id,
        folderId: resolvedFolderId,
        fileName: fileField.name || 'upload.bin',
        mimeType: fileField.type || 'application/octet-stream',
        expectedSizeBytes: fileField.size,
        isSizeExact: true,
        routingPolicy: user.routingPolicy,
        minFreeReserveBytes: user.minFreeReserveBytes,
        manualAccountId: storageAccountId,
      });

      const result = await processUploadStream(upload.id, user.id, fileField.stream(), getClientIp(c), {
        isSizeExact: true,
      });

      return c.json(
        {
          success: true,
          data: {
            id: result.file.id,
            name: result.file.name,
            size: result.file.sizeBytes,
            mime_type: result.file.mimeType,
            storage_provider: account.provider,
            status: 'completed',
          },
        },
        201,
      );
    } catch (err) {
      if (err instanceof RoutingError) {
        const code =
          err.code === 'PROVIDER_FAILOVER_ELIGIBLE' ? 'PROVIDER_UNAVAILABLE' : err.code;
        return c.json(
          { success: false, error: { code, message: err.message } },
          code === 'INSUFFICIENT_STORAGE' ? 507 : 503,
        );
      }
      const code = (err as Error & { code?: string }).code || 'INTERNAL_ERROR';
      return c.json(
        {
          success: false,
          error: { code, message: err instanceof Error ? err.message : 'Upload failed' },
        },
        code === 'FILE_TOO_LARGE' ? 413 : 400,
      );
    }
  });
}
