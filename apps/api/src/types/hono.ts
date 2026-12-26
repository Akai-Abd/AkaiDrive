import type { ApiKeyScope } from '@akaidrive/shared';
import type { Context, Hono } from 'hono';
import type { AuthUser } from '../middleware/auth.js';

export interface WorkerBindings {
  DB: D1Database;
  ASSETS?: Fetcher;
  NODE_ENV?: string;
  APP_URL?: string;
  API_URL?: string;
  ALLOW_REGISTRATION?: string;
  EMAIL_VERIFICATION_REQUIRED?: string;
  SESSION_SECRET: string;
  ENCRYPTION_KEY: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_DRIVE_SCOPE?: string;
  MAX_UPLOAD_SIZE?: string;
  MAIL_WEBHOOK_URL?: string;
  MAIL_WEBHOOK_SECRET?: string;
  EMAIL_FROM?: string;
}

export interface HonoVariables {
  authUser?: AuthUser;
  authSource?: 'session' | 'api_key';
  apiKeyScopes?: ApiKeyScope[];
  apiKeyFolderId?: string | null;
}

export type HonoAppEnv = {
  Bindings: WorkerBindings;
  Variables: HonoVariables;
};

export type AppHono = Hono<HonoAppEnv>;
export type AppContext = Context<HonoAppEnv>;

export function getClientIp(c: AppContext): string | null {
  const cfIp = c.req.header('cf-connecting-ip');
  if (cfIp) return cfIp;
  const fwd = c.req.header('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return null;
}

export async function parseJsonBody(c: AppContext): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}
