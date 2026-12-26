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

export function buildApp() {
  const app = new Hono<HonoAppEnv>();

  app.use('/api/*', async (c, next) => {
    const env = getEnv();
    const middleware = cors({
      origin: [env.APP_URL, env.API_URL],
      credentials: true,
    });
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
