import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getEnv } from './config/env.js';
import { registerAdminAndKeyRoutes } from './routes/admin.js';
import { registerApiV1Routes } from './routes/api-v1.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerFileRoutes } from './routes/files.js';
import { registerMigrationRoutes } from './routes/migrations.js';
import { registerRoutingRulesRoutes } from './routes/routing-rules.js';
import { registerSharesRoutes } from './routes/shares.js';
import { registerStorageRoutes } from './routes/storage.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import type { HonoAppEnv } from './types/hono.js';

function normalizeOrigin(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return raw.trim().replace(/\/+$/, '');
  }
}

export function buildApp() {
  const app = new Hono<HonoAppEnv>();
  const corsCache = new Map<string, ReturnType<typeof cors>>();

  app.use('/api/*', async (c, next) => {
    const requestId = c.req.header('cf-ray') || crypto.randomUUID();
    c.header('X-Request-Id', requestId);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    const env = getEnv();
    if (env.NODE_ENV === 'production') {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    const origins = Array.from(
      new Set([normalizeOrigin(env.APP_URL), normalizeOrigin(env.API_URL)]),
    );
    const cacheKey = origins.join('|');
    let middleware = corsCache.get(cacheKey);
    if (!middleware) {
      middleware = cors({ origin: origins, credentials: true });
      corsCache.set(cacheKey, middleware);
    }
    return middleware(c, next);
  });

  app.get('/api/health', (c) =>
    c.json({
      success: true,
      data: { status: 'ok', timestamp: new Date().toISOString() },
    }),
  );

  registerAuthRoutes(app);
  registerStorageRoutes(app);
  registerUploadRoutes(app);
  registerApiV1Routes(app);
  registerFileRoutes(app);
  registerMigrationRoutes(app);
  registerRoutingRulesRoutes(app);
  registerWebhookRoutes(app);
  registerDashboardRoutes(app);
  registerSharesRoutes(app);
  registerAdminAndKeyRoutes(app);

  app.onError((err, c) => {
    console.error('Unhandled AkaiDrive Worker error:', err);
    return c.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected server error occurred',
        },
      },
      500,
    );
  });

  return app;
}
