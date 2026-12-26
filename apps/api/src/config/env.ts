import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  APP_URL: z.string().url().default('http://localhost:5173'),
  API_URL: z.string().url().default('http://localhost:3000'),
  ALLOW_REGISTRATION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  EMAIL_VERIFICATION_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_DRIVE_SCOPE: z.string().default('https://www.googleapis.com/auth/drive.file'),
  MAX_UPLOAD_SIZE: z.coerce.number().int().min(0).default(0),
  MAIL_WEBHOOK_URL: z.string().optional().default(''),
  MAIL_WEBHOOK_SECRET: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('AkaiDrive <onboarding@resend.dev>'),
});

export type Env = z.infer<typeof envSchema>;

interface RequestScope {
  env: Env;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const envStorage = new AsyncLocalStorage<RequestScope>();
let cachedProcessEnv: Env | null = null;

export function parseWorkerEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid Worker environment bindings/secrets:\n${details}`);
  }
  return parsed.data;
}

export function runWithEnv<T>(
  rawBindings: Record<string, unknown>,
  fn: () => T,
  waitUntil?: (promise: Promise<unknown>) => void,
): T {
  const env = parseWorkerEnv(rawBindings);
  return envStorage.run({ env, waitUntil }, fn);
}

export function scheduleBackground(promise: Promise<unknown>): void {
  const tracked = promise.catch((err) => {
    console.error(
      'Background task failed:',
      err instanceof Error ? err.message : String(err),
    );
  });
  const store = envStorage.getStore();
  if (store?.waitUntil) {
    store.waitUntil(tracked);
  } else {
    void tracked;
  }
}

export function getEnv(): Env {
  const store = envStorage.getStore();
  if (store) return store.env;

  if (!cachedProcessEnv) {
    const procEnv = typeof process !== 'undefined' ? process.env : {};
    cachedProcessEnv = parseWorkerEnv(procEnv);
  }
  return cachedProcessEnv;
}

export function resetEnvCacheForTest(): void {
  cachedProcessEnv = null;
}
