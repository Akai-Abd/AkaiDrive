import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { uploads } from '../db/schema.js';
import { isValidUuid } from '../lib/validation.js';
import { requireApiKey, requireSession } from '../middleware/auth.js';
import { RoutingError } from '../services/routing.js';
import {
  cancelUpload,
  initiateUpload,
  processUploadChunk,
  processUploadStream,
  UploadChunkError,
} from '../services/uploads.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

const MAX_CHUNK_REQUEST_BYTES = 64 * 1024 * 1024; // Must stay below Cloudflare's 100 MB request cap

const initUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(255).default('application/octet-stream'),
  sizeBytes: z.number().int().min(0),
  folderId: z.string().uuid().nullable().optional(),
  storageAccountId: z.string().uuid().nullable().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export function registerUploadRoutes(app: AppHono): void {
  app.get('/api/uploads', requireSession, async (c) => {
    const db = getDb();
    const rows = await db
      .select()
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

    const user = c.get('authUser')!;
    try {
      const { upload, account } = await initiateUpload({
        userId: user.id,
        folderId: parsed.data.folderId ?? null,
        fileName: parsed.data.fileName,
        mimeType: parsed.data.mimeType,
        expectedSizeBytes: parsed.data.sizeBytes,
        routingPolicy: user.routingPolicy,
        minFreeReserveBytes: user.minFreeReserveBytes,
        manualAccountId: parsed.data.storageAccountId ?? null,
        idempotencyKey: parsed.data.idempotencyKey ?? null,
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
          { success: false, error: { code: err.code, message: err.message } },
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
  });

  app.put('/api/uploads/:id/stream', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }
    try {
      const bodyStream =
        c.req.raw.body ??
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        });
      const result = await processUploadStream(id, c.get('authUser')!.id, bodyStream, getClientIp(c));
      return c.json({
        success: true,
        data: { uploadId: result.upload.id, file: result.file },
      });
    } catch (err) {
      return c.json(
        {
          success: false,
          error: {
            code: 'UPLOAD_FAILED',
            message: err instanceof Error ? err.message : 'Streaming upload failed',
          },
        },
        500,
      );
    }
  });

  app.put('/api/uploads/:id/chunk', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }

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
        const buf = new Uint8Array(await c.req.arrayBuffer());
        if (buf.byteLength > MAX_CHUNK_REQUEST_BYTES) {
          throw new UploadChunkError(413, 'CHUNK_TOO_LARGE', `Chunk exceeds ${MAX_CHUNK_REQUEST_BYTES} bytes`);
        }
        chunk = buf;
        chunkLength = buf.byteLength;
      }

      const result = await processUploadChunk({
        uploadId: id,
        userId: c.get('authUser')!.id,
        startByte,
        chunk,
        chunkLength,
        isFinal,
        ip: getClientIp(c),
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
          { success: false, error: { code: err.code, message: err.message } },
          err.statusCode as 400 | 404 | 409 | 413,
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
      return c.json(
        { success: false, error: { code: 'NOT_FOUND', message: err instanceof Error ? err.message : 'Not found' } },
        404,
      );
    }
  });

  app.post('/api/uploads/:id/retry', requireSession, async (c) => {
    const id = c.req.param('id');
    if (!isValidUuid(id)) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid upload ID' } },
        400,
      );
    }
    const db = getDb();
    const user = c.get('authUser')!;
    const [failed] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.id, id))
      .limit(1);

    if (!failed || failed.userId !== user.id) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Upload not found' } }, 404);
    }
    if (failed.status === 'completed' && failed.fileId) {
      return c.json({ success: true, data: { alreadyCompleted: true, fileId: failed.fileId } });
    }

    try {
      const { upload, account } = await initiateUpload({
        userId: user.id,
        folderId: failed.folderId,
        fileName: failed.fileName,
        mimeType: failed.mimeType,
        expectedSizeBytes: failed.expectedSizeBytes,
        routingPolicy: user.routingPolicy,
        minFreeReserveBytes: user.minFreeReserveBytes,
      });

      return c.json({
        success: true,
        data: {
          uploadId: upload.id,
          storageAccountId: account.id,
          storageAccountName: account.displayName,
          provider: account.provider,
        },
      });
    } catch (err) {
      if (err instanceof RoutingError) {
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.code === 'INSUFFICIENT_STORAGE' ? 507 : 503,
        );
      }
      return c.json(
        {
          success: false,
          error: { code: 'RETRY_FAILED', message: err instanceof Error ? err.message : 'Retry failed' },
        },
        400,
      );
    }
  });

  // External Developer Upload API (multipart via Web FormData; subject to Cloudflare's 100 MB request cap)
  app.post('/api/v1/uploads', requireApiKey, async (c) => {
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

    try {
      const { upload, account } = await initiateUpload({
        userId: user.id,
        folderId,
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
        return c.json(
          { success: false, error: { code: err.code, message: err.message } },
          err.code === 'INSUFFICIENT_STORAGE' ? 507 : 503,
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
