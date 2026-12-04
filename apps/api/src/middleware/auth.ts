import type { MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { DriveAccessStatus, RoutingPolicy, UserRole } from '@akaidrive/shared';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { getDb } from '../db/index.js';
import { apiKeys, sessions, users } from '../db/schema.js';
import { sha256Hex } from '../lib/crypto.js';
import type { AppContext, HonoAppEnv } from '../types/hono.js';

export const SESSION_COOKIE_NAME = 'akd_session';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  driveAccessStatus: DriveAccessStatus;
  driveAccessEmail: string | null;
  driveAccessRequestedAt: Date | null;
  driveAccessReviewedAt: Date | null;
  routingPolicy: RoutingPolicy;
  minFreeReserveBytes: number;
  emailVerifiedAt: Date | null;
}

export function setSessionCookie(c: AppContext, rawToken: string, expiresAt: Date): void {
  const env = getEnv();
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.NODE_ENV === 'production',
    expires: expiresAt,
  });
}

export function clearSessionCookie(c: AppContext): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
}

function toAuthUser(row: {
  userId: string;
  name: string;
  email: string;
  role: UserRole;
  driveAccessStatus: DriveAccessStatus | null;
  driveAccessEmail: string | null;
  driveAccessRequestedAt: Date | null;
  driveAccessReviewedAt: Date | null;
  routingPolicy: RoutingPolicy;
  minFreeReserveBytes: number;
  emailVerifiedAt: Date | null;
}): AuthUser {
  return {
    id: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
    driveAccessStatus: row.driveAccessStatus ?? 'none',
    driveAccessEmail: row.driveAccessEmail ?? null,
    driveAccessRequestedAt: row.driveAccessRequestedAt ?? null,
    driveAccessReviewedAt: row.driveAccessReviewedAt ?? null,
    routingPolicy: row.routingPolicy,
    minFreeReserveBytes: row.minFreeReserveBytes,
    emailVerifiedAt: row.emailVerifiedAt,
  };
}

export function checkCsrfOrigin(c: AppContext): boolean {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite === 'cross-site') return false;

  const env = getEnv();
  const allowed = new Set([new URL(env.APP_URL).origin, new URL(env.API_URL).origin]);
  if (c.req.url) {
    try {
      const reqUrl = new URL(c.req.url);
      if (reqUrl.hostname === 'localhost' || reqUrl.hostname === '127.0.0.1') {
        allowed.add(reqUrl.origin);
      }
    } catch {
      // Ignore synthetic request URLs in unit tests
    }
  }

  const origin = c.req.header('origin');
  if (origin) {
    return allowed.has(origin);
  }

  const referer = c.req.header('referer');
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return secFetchSite === 'same-origin';
}

export async function authenticateSession(
  c: AppContext,
): Promise<{ status: 403 | 401; code: string; message: string } | null> {
  if (!checkCsrfOrigin(c)) {
    return { status: 403, code: 'FORBIDDEN', message: 'Invalid request origin' };
  }

  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!rawToken) {
    return { status: 401, code: 'UNAUTHORIZED', message: 'Authentication required' };
  }

  const db = getDb();
  const tokenHash = await sha256Hex(rawToken);
  const [row] = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      driveAccessStatus: users.driveAccessStatus,
      driveAccessEmail: users.driveAccessEmail,
      driveAccessRequestedAt: users.driveAccessRequestedAt,
      driveAccessReviewedAt: users.driveAccessReviewedAt,
      routingPolicy: users.routingPolicy,
      minFreeReserveBytes: users.minFreeReserveBytes,
      emailVerifiedAt: users.emailVerifiedAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
    .limit(1);

  if (!row) {
    clearSessionCookie(c);
    return { status: 401, code: 'UNAUTHORIZED', message: 'Session expired or invalid' };
  }

  c.set('authUser', toAuthUser(row));
  c.set('authSource', 'session');
  return null;
}

export const requireSession: MiddlewareHandler<HonoAppEnv> = async (c, next) => {
  const err = await authenticateSession(c);
  if (err) {
    return c.json({ success: false, error: { code: err.code, message: err.message } }, err.status);
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<HonoAppEnv> = async (c, next) => {
  const err = await authenticateSession(c);
  if (err) {
    return c.json({ success: false, error: { code: err.code, message: err.message } }, err.status);
  }
  if (c.get('authUser')?.role !== 'admin') {
    return c.json(
      { success: false, error: { code: 'FORBIDDEN', message: 'Administrator privileges required' } },
      403,
    );
  }
  await next();
};

export const requireApiKey: MiddlewareHandler<HonoAppEnv> = async (c, next) => {
  const header = c.req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    return c.json(
      { success: false, error: { code: 'UNAUTHORIZED', message: 'Missing Bearer API key' } },
      401,
    );
  }

  const rawKey = header.slice('Bearer '.length).trim();
  if (!rawKey.startsWith('akd_live_')) {
    return c.json(
      { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } },
      401,
    );
  }

  const db = getDb();
  const keyHash = await sha256Hex(rawKey);
  const now = new Date();

  const [row] = await db
    .select({
      apiKeyId: apiKeys.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      driveAccessStatus: users.driveAccessStatus,
      driveAccessEmail: users.driveAccessEmail,
      driveAccessRequestedAt: users.driveAccessRequestedAt,
      driveAccessReviewedAt: users.driveAccessReviewedAt,
      routingPolicy: users.routingPolicy,
      minFreeReserveBytes: users.minFreeReserveBytes,
      emailVerifiedAt: users.emailVerifiedAt,
    })
    .from(apiKeys)
    .innerJoin(users, eq(apiKeys.userId, users.id))
    .where(
      and(
        eq(apiKeys.keyHash, keyHash),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
      ),
    )
    .limit(1);

  if (!row) {
    return c.json(
      { success: false, error: { code: 'UNAUTHORIZED', message: 'API key invalid, expired, or revoked' } },
      401,
    );
  }

  await db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, row.apiKeyId));

  c.set('authUser', toAuthUser(row));
  c.set('authSource', 'api_key');
  await next();
};
