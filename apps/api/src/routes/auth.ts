import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { ensureOldestAdmin, getDb } from '../db/index.js';
import { apiKeys, passwordResetTokens, sessions, storageAccounts, users } from '../db/schema.js';
import { recordActivity } from '../lib/activity.js';
import {
  decryptSecret,
  encryptSecret,
  generateSecureToken,
  hashPassword,
  sha256Hex,
  timingSafeEqualBytes,
  verifyPassword,
} from '../lib/crypto.js';
import { notifyAdmins, sendMail } from '../lib/mailer.js';
import { rateLimit } from '../lib/rate-limit.js';
import {
  authenticateSession,
  clearSessionCookie,
  requireSession,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../middleware/auth.js';
import { GoogleDriveAdapter } from '../providers/google-drive.js';
import {
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  fetchGoogleUserInfo,
} from '../services/google-oauth.js';
import { getEmailVerificationRequired, getGoogleOAuthConfig } from '../services/settings.js';
import { getClientIp, parseJsonBody, type AppHono } from '../types/hono.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_COOKIE = 'akd_oauth_state';

const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  passwordConfirmation: z.string(),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

async function createSessionForUser(userId: string, ip: string | null, userAgent?: string) {
  const db = getDb();
  const rawToken = generateSecureToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    userId,
    tokenHash: await sha256Hex(rawToken),
    expiresAt,
    ip,
    userAgent: userAgent ?? null,
  });
  return { rawToken, expiresAt };
}

async function sendVerificationEmail(email: string, rawToken: string): Promise<boolean> {
  const verifyUrl = `${getEnv().API_URL.replace(/\/$/, '')}/api/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
  try {
    return await sendMail(email, 'Verify your AkaiDrive email', `Verify your email: ${verifyUrl}`);
  } catch (err) {
    console.error('Verification email send failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function registerAuthRoutes(app: AppHono): void {
  app.post(
    '/api/auth/register',
    rateLimit({ bucket: 'auth-register', maxRequests: 10, windowSeconds: 300 }),
    async (c) => {
    const env = getEnv();
    if (!env.ALLOW_REGISTRATION) {
      return c.json(
        { success: false, error: { code: 'FORBIDDEN', message: 'Public registration is disabled' } },
        403,
      );
    }

    const parsed = registerSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid input' },
        },
        400,
      );
    }

    const { name, password, passwordConfirmation } = parsed.data;
    const email = parsed.data.email.toLowerCase();

    if (password !== passwordConfirmation) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Passwords do not match' } },
        400,
      );
    }

    const db = getDb();
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      return c.json(
        { success: false, error: { code: 'CONFLICT', message: 'An account with this email already exists' } },
        409,
      );
    }

    const verificationRequired = await getEmailVerificationRequired(db);
    const passwordHash = await hashPassword(password);
    const verifyToken = verificationRequired ? generateSecureToken(24) : null;

    let created: typeof users.$inferSelect;
    try {
      [created] = await db
        .insert(users)
        .values({
          name,
          email,
          passwordHash,
          role: 'user',
          emailVerifiedAt: verificationRequired ? null : new Date(),
          emailVerifyTokenHash: verifyToken ? await sha256Hex(verifyToken) : null,
        })
        .returning();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/UNIQUE constraint|duplicate key/i.test(msg)) {
        return c.json(
          { success: false, error: { code: 'CONFLICT', message: 'An account with this email already exists' } },
          409,
        );
      }
      throw err;
    }

    await ensureOldestAdmin(db);
    const [freshUser] = await db.select().from(users).where(eq(users.id, created.id)).limit(1);
    const ip = getClientIp(c);

    let emailSent = true;
    if (verifyToken) {
      emailSent = await sendVerificationEmail(email, verifyToken);
    } else {
      const { rawToken, expiresAt } = await createSessionForUser(
        freshUser.id,
        ip,
        c.req.header('user-agent'),
      );
      setSessionCookie(c, rawToken, expiresAt);
    }

    await recordActivity({
      userId: freshUser.id,
      action: 'auth.register',
      resourceType: 'user',
      resourceId: freshUser.id,
      status: 'success',
      ip,
    });

    if (freshUser.role !== 'admin') {
      notifyAdmins(
        db,
        `New AkaiDrive user registered: ${freshUser.email}`,
        `User "${freshUser.name}" (${freshUser.email}) just registered on AkaiDrive.`,
      );
    }

    return c.json(
      {
        success: true,
        data: {
          verificationRequired,
          emailSent,
          user: {
            id: freshUser.id,
            name: freshUser.name,
            email: freshUser.email,
            role: freshUser.role,
            emailVerified: Boolean(freshUser.emailVerifiedAt),
            routingPolicy: freshUser.routingPolicy,
            minFreeReserveBytes: freshUser.minFreeReserveBytes,
          },
        },
      },
      201,
    );
  });

  app.post(
    '/api/auth/login',
    rateLimit({ bucket: 'auth-login', maxRequests: 15, windowSeconds: 60 }),
    async (c) => {
    const parsed = loginSchema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Email and password are required' } },
        400,
      );
    }

    const email = parsed.data.email.toLowerCase();
    const db = getDb();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const ip = getClientIp(c);

    if (!user || !user.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      await recordActivity({
        userId: user?.id ?? null,
        action: 'auth.login',
        resourceType: 'user',
        status: 'failure',
        ip,
        metadata: { email },
      });
      return c.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } },
        401,
      );
    }

    if ((await getEmailVerificationRequired(db)) && !user.emailVerifiedAt) {
      return c.json(
        { success: false, error: { code: 'EMAIL_NOT_VERIFIED', message: 'Please verify your email address first' } },
        403,
      );
    }

    const { rawToken, expiresAt } = await createSessionForUser(user.id, ip, c.req.header('user-agent'));
    setSessionCookie(c, rawToken, expiresAt);

    await recordActivity({
      userId: user.id,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      status: 'success',
      ip,
    });

    return c.json({
      success: true,
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          driveAccessStatus: user.role === 'admin' ? 'approved' : user.driveAccessStatus,
          driveAccessEmail: user.driveAccessEmail,
          driveAccessRequestedAt: user.driveAccessRequestedAt,
          driveAccessReviewedAt: user.driveAccessReviewedAt,
          emailVerified: Boolean(user.emailVerifiedAt),
          routingPolicy: user.routingPolicy,
          minFreeReserveBytes: user.minFreeReserveBytes,
        },
      },
    });
  });

  app.post('/api/auth/logout', requireSession, async (c) => {
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    if (rawToken) {
      await getDb().delete(sessions).where(eq(sessions.tokenHash, await sha256Hex(rawToken)));
    }
    clearSessionCookie(c);
    return c.json({ success: true, data: { loggedOut: true } });
  });

  app.get('/api/auth/me', requireSession, async (c) => {
    const user = c.get('authUser')!;
    const oauth = await getGoogleOAuthConfig();
    return c.json({
      success: true,
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          driveAccessStatus: user.role === 'admin' ? 'approved' : user.driveAccessStatus,
          driveAccessEmail: user.driveAccessEmail,
          driveAccessRequestedAt: user.driveAccessRequestedAt,
          driveAccessReviewedAt: user.driveAccessReviewedAt,
          emailVerified: Boolean(user.emailVerifiedAt),
          routingPolicy: user.routingPolicy,
          minFreeReserveBytes: user.minFreeReserveBytes,
        },
        features: {
          allowRegistration: getEnv().ALLOW_REGISTRATION,
          googleOAuthEnabled: Boolean(oauth.clientId && oauth.clientSecret),
        },
      },
    });
  });

  app.get('/api/auth/public-config', async (c) => {
    const oauth = await getGoogleOAuthConfig();
    return c.json({
      success: true,
      data: {
        allowRegistration: getEnv().ALLOW_REGISTRATION,
        googleOAuthEnabled: Boolean(oauth.clientId && oauth.clientSecret),
      },
    });
  });

  app.patch('/api/auth/preferences', requireSession, async (c) => {
    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      routingPolicy: z.enum(['most_available', 'round_robin', 'priority']).optional(),
      minFreeReserveBytes: z.number().int().min(0).optional(),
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
    const [updated] = await db
      .update(users)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.routingPolicy !== undefined ? { routingPolicy: parsed.data.routingPolicy } : {}),
        ...(parsed.data.minFreeReserveBytes !== undefined
          ? { minFreeReserveBytes: parsed.data.minFreeReserveBytes }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, c.get('authUser')!.id))
      .returning();

    return c.json({
      success: true,
      data: {
        user: {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          role: updated.role,
          routingPolicy: updated.routingPolicy,
          minFreeReserveBytes: updated.minFreeReserveBytes,
        },
      },
    });
  });

  app.post(
    '/api/auth/change-password',
    rateLimit({ bucket: 'auth-change-password', maxRequests: 10, windowSeconds: 300 }),
    requireSession,
    async (c) => {
    const schema = z.object({
      currentPassword: z.string().optional(),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || 'Invalid password' },
        },
        400,
      );
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, c.get('authUser')!.id))
      .limit(1);

    if (!user) {
      return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
    }

    if (user.passwordHash) {
      if (!parsed.data.currentPassword || !(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
        return c.json(
          { success: false, error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect' } },
          400,
        );
      }
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    const currentTokenHash = rawToken ? await sha256Hex(rawToken) : null;
    const now = new Date();
    await db.batch([
      db.update(users).set({ passwordHash: newHash, updatedAt: now }).where(eq(users.id, user.id)),
      db
        .delete(sessions)
        .where(
          currentTokenHash
            ? and(eq(sessions.userId, user.id), ne(sessions.tokenHash, currentTokenHash))
            : eq(sessions.userId, user.id),
        ),
      db
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.userId, user.id), isNull(apiKeys.revokedAt))),
    ]);

    return c.json({ success: true, data: { updated: true } });
  });

  app.get(
    '/api/auth/verify-email',
    rateLimit({ bucket: 'auth-verify-email', maxRequests: 20, windowSeconds: 300 }),
    async (c) => {
    const env = getEnv();
    const token = c.req.query('token');
    if (!token) {
      return c.redirect(`${env.APP_URL}/login?error=${encodeURIComponent('Missing verification token')}`);
    }
    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.emailVerifyTokenHash, await sha256Hex(token)))
      .limit(1);

    if (!user) {
      return c.redirect(`${env.APP_URL}/login?error=${encodeURIComponent('Invalid or expired verification token')}`);
    }

    await db
      .update(users)
      .set({ emailVerifiedAt: new Date(), emailVerifyTokenHash: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));

    return c.redirect(`${env.APP_URL}/login?verified=1`);
  });

  app.post(
    '/api/auth/resend-verification',
    rateLimit({ bucket: 'auth-email', maxRequests: 3, windowSeconds: 300 }),
    async (c) => {
    const schema = z.object({ email: z.string().trim().email() });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: true, data: { sent: true } });
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, parsed.data.email.toLowerCase()))
      .limit(1);

    if (user && !user.emailVerifiedAt) {
      const verifyToken = generateSecureToken(24);
      await db
        .update(users)
        .set({ emailVerifyTokenHash: await sha256Hex(verifyToken), updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await sendVerificationEmail(user.email, verifyToken);
    }

    return c.json({ success: true, data: { sent: true } });
  });

  app.post(
    '/api/auth/forgot-password',
    rateLimit({ bucket: 'auth-email', maxRequests: 3, windowSeconds: 300 }),
    async (c) => {
    const schema = z.object({ email: z.string().trim().email() });
    const parsed = schema.safeParse(await parseJsonBody(c));
    if (!parsed.success) {
      return c.json({ success: true, data: { sent: true } });
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, parsed.data.email.toLowerCase()))
      .limit(1);

    if (user) {
      const rawToken = generateSecureToken(32);
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: await sha256Hex(rawToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      const resetUrl = `${getEnv().APP_URL.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(rawToken)}`;
      await sendMail(user.email, 'Reset your AkaiDrive password', `Reset link (valid 1 hour): ${resetUrl}`);
    }

    return c.json({ success: true, data: { sent: true } });
  });

  app.post(
    '/api/auth/reset-password',
    rateLimit({ bucket: 'auth-reset-password', maxRequests: 10, windowSeconds: 300 }),
    async (c) => {
    const schema = z.object({
      token: z.string().min(1),
      password: z.string().min(8).max(128),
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
    const [record] = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, await sha256Hex(parsed.data.token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!record) {
      return c.json(
        { success: false, error: { code: 'INVALID_TOKEN', message: 'Reset token is invalid or expired' } },
        400,
      );
    }

    const newHash = await hashPassword(parsed.data.password);
    const now = new Date();
    // Atomically claim the reset token so concurrent submissions cannot both succeed.
    const [claimedToken] = await db
      .update(passwordResetTokens)
      .set({ usedAt: now })
      .where(and(eq(passwordResetTokens.id, record.id), isNull(passwordResetTokens.usedAt)))
      .returning({ id: passwordResetTokens.id });

    if (!claimedToken) {
      return c.json(
        { success: false, error: { code: 'INVALID_TOKEN', message: 'Reset token is invalid or expired' } },
        400,
      );
    }

    await db.batch([
      db.update(users).set({ passwordHash: newHash, updatedAt: now }).where(eq(users.id, record.userId)),
      db.delete(sessions).where(eq(sessions.userId, record.userId)),
      db
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.userId, record.userId), isNull(apiKeys.revokedAt))),
    ]);

    return c.json({ success: true, data: { reset: true } });
  });

  app.get(
    '/api/auth/google/start',
    rateLimit({ bucket: 'auth-oauth', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
    const env = getEnv();
    const mode = c.req.query('mode') === 'connect_drive' ? 'connect_drive' : 'login';
    const includeDriveScope = mode === 'connect_drive' || c.req.query('includeDrive') === 'true';

    let userId: string | null = null;
    if (mode === 'connect_drive') {
      const authErr = await authenticateSession(c);
      if (authErr) {
        return c.redirect(`${env.APP_URL}/login?error=${encodeURIComponent('Please sign in first')}`);
      }
      const authUser = c.get('authUser')!;
      if (authUser.role !== 'admin' && authUser.driveAccessStatus !== 'approved') {
        return c.redirect(
          `${env.APP_URL}/storage?error=${encodeURIComponent('Admin approval is required before connecting Google Drive accounts. Submit an access request below.')}`,
        );
      }
      userId = authUser.id;
    }

    const oauth = await getGoogleOAuthConfig();
    if (!oauth.clientId || !oauth.clientSecret) {
      const targetPath = mode === 'connect_drive' ? '/storage' : '/login';
      return c.redirect(
        `${env.APP_URL}${targetPath}?error=${encodeURIComponent('Google OAuth credentials are not configured')}`,
      );
    }

    const nonce = generateSecureToken(24);
    const payload = JSON.stringify({
      nonce,
      mode,
      includeDriveScope,
      userId,
      exp: Date.now() + 10 * 60 * 1000,
    });
    const encryptedState = await encryptSecret(payload, env.ENCRYPTION_KEY);

    setCookie(c, OAUTH_STATE_COOKIE, nonce, {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: env.NODE_ENV === 'production',
      maxAge: 600,
    });

    const loginHintRaw = c.req.query('login_hint');
    const loginHintParsed =
      mode === 'connect_drive' && loginHintRaw
        ? z.string().trim().email().max(320).safeParse(loginHintRaw)
        : null;
    const loginHint = loginHintParsed?.success ? loginHintParsed.data : undefined;

    const url = buildGoogleAuthUrl(oauth, encryptedState, { includeDriveScope, loginHint });
    return c.redirect(url);
  });

  app.get(
    '/api/auth/google/callback',
    rateLimit({ bucket: 'auth-oauth', maxRequests: 30, windowSeconds: 300 }),
    async (c) => {
    const env = getEnv();
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');

    if (error || !code || !state) {
      return c.redirect(`${env.APP_URL}/login?error=${encodeURIComponent(error || 'oauth_cancelled')}`);
    }

    let parsedState: {
      nonce: string;
      mode: 'login' | 'connect_drive';
      includeDriveScope: boolean;
      userId: string | null;
      exp: number;
    };

    try {
      parsedState = JSON.parse(await decryptSecret(state, env.ENCRYPTION_KEY));
      const cookieNonce = getCookie(c, OAUTH_STATE_COOKIE);
      deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });
      const textEncoder = new TextEncoder();
      const nonceMatch =
        typeof cookieNonce === 'string' &&
        typeof parsedState.nonce === 'string' &&
        timingSafeEqualBytes(
          textEncoder.encode(cookieNonce),
          textEncoder.encode(parsedState.nonce),
        );
      if (!nonceMatch || parsedState.exp < Date.now()) {
        throw new Error('Invalid OAuth state');
      }
    } catch {
      return c.redirect(`${env.APP_URL}/login?error=invalid_oauth_state`);
    }

    const oauth = await getGoogleOAuthConfig();
    let tokens;
    let profile;
    try {
      tokens = await exchangeGoogleCode(oauth, code);
      profile = await fetchGoogleUserInfo(tokens.access_token);
    } catch {
      const targetPath = parsedState.mode === 'connect_drive' ? '/storage' : '/login';
      return c.redirect(
        `${env.APP_URL}${targetPath}?error=${encodeURIComponent('Google authentication failed. Please try again.')}`,
      );
    }

    const db = getDb();
    const ip = getClientIp(c);
    let targetUserId = parsedState.userId;

    if (parsedState.mode === 'login') {
      const email = profile.email.toLowerCase();
      let [user] = await db
        .select()
        .from(users)
        .where(eq(users.googleSubjectId, profile.sub))
        .limit(1);

      if (!user) {
        if (profile.email_verified !== true) {
          return c.redirect(`${env.APP_URL}/login?error=unverified_google_email`);
        }
        [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      }

      const verificationRequired = await getEmailVerificationRequired(db);

      if (!user) {
        if (!env.ALLOW_REGISTRATION) {
          return c.redirect(`${env.APP_URL}/login?error=registration_disabled`);
        }
        const verifyToken = verificationRequired ? generateSecureToken(24) : null;
        const [created] = await db
          .insert(users)
          .values({
            name: profile.name || email.split('@')[0],
            email,
            googleSubjectId: profile.sub,
            emailVerifiedAt: verificationRequired ? null : new Date(),
            emailVerifyTokenHash: verifyToken ? await sha256Hex(verifyToken) : null,
            role: 'user',
          })
          .returning();
        await ensureOldestAdmin(db);
        const [freshUser] = await db.select().from(users).where(eq(users.id, created.id)).limit(1);
        user = freshUser ?? created;

        await recordActivity({
          userId: user.id,
          action: 'auth.register',
          resourceType: 'user',
          resourceId: user.id,
          status: 'success',
          ip,
          metadata: { provider: 'google' },
        });

        if (user.role !== 'admin') {
          notifyAdmins(
            db,
            `New AkaiDrive user registered: ${user.email}`,
            `User "${user.name}" (${user.email}) registered via Google on AkaiDrive.`,
          );
        }

        if (verifyToken) {
          const emailSent = await sendVerificationEmail(email, verifyToken);
          return c.redirect(
            `${env.APP_URL}/login?verifyPending=1&email=${encodeURIComponent(email)}${emailSent ? '' : '&emailError=1'}`,
          );
        }
      } else {
        if (!user.googleSubjectId) {
          if (user.passwordHash) {
            if (user.emailVerifiedAt) {
              return c.redirect(
                `${env.APP_URL}/login?error=${encodeURIComponent('An account with this email already exists. Please sign in with your password.')}`,
              );
            }
            const now = new Date();
            await db.batch([
              db
                .update(users)
                .set({
                  googleSubjectId: profile.sub,
                  passwordHash: null,
                  emailVerifiedAt: now,
                  emailVerifyTokenHash: null,
                  updatedAt: now,
                })
                .where(eq(users.id, user.id)),
              db.delete(sessions).where(eq(sessions.userId, user.id)),
            ]);
            user = { ...user, googleSubjectId: profile.sub, passwordHash: null, emailVerifiedAt: now };
          } else {
            await db
              .update(users)
              .set({
                googleSubjectId: profile.sub,
                ...(verificationRequired ? {} : { emailVerifiedAt: user.emailVerifiedAt ?? new Date() }),
              })
              .where(eq(users.id, user.id));
          }
        }

        if (verificationRequired && !user.emailVerifiedAt) {
          return c.redirect(
            `${env.APP_URL}/login?verifyPending=1&email=${encodeURIComponent(user.email)}`,
          );
        }
      }

      targetUserId = user.id;
      const { rawToken, expiresAt } = await createSessionForUser(
        user.id,
        ip,
        c.req.header('user-agent'),
      );
      setSessionCookie(c, rawToken, expiresAt);
    }

    const hasDriveScope = tokens.scope
      ? tokens.scope.includes('auth/drive')
      : parsedState.includeDriveScope;

    if (parsedState.mode === 'connect_drive' && !hasDriveScope) {
      return c.redirect(
        `${env.APP_URL}/storage?error=${encodeURIComponent('Google Drive permission was not granted. Please check the Google Drive access box and try again.')}`,
      );
    }

    if (hasDriveScope && targetUserId) {
      const [driveUser] = await db
        .select({ role: users.role, driveAccessStatus: users.driveAccessStatus })
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);
      if (!driveUser || (driveUser.role !== 'admin' && driveUser.driveAccessStatus !== 'approved')) {
        return c.redirect(
          `${env.APP_URL}/storage?error=${encodeURIComponent('Admin approval is required before connecting Google Drive accounts.')}`,
        );
      }
    }

    if (targetUserId && hasDriveScope) {
      const [existingAccount] = await db
        .select()
        .from(storageAccounts)
        .where(
          and(
            eq(storageAccounts.userId, targetUserId),
            eq(storageAccounts.provider, 'google_drive'),
            eq(storageAccounts.providerAccountId, profile.sub),
          ),
        )
        .limit(1);

      let refreshToken = tokens.refresh_token || '';
      if (!refreshToken && existingAccount) {
        const prev = JSON.parse(
          await decryptSecret(existingAccount.credentialsEncrypted, env.ENCRYPTION_KEY),
        ) as {
          refreshToken?: string;
        };
        refreshToken = prev.refreshToken || '';
      }

      if (!refreshToken) {
        return c.redirect(
          `${env.APP_URL}/storage?error=${encodeURIComponent('Google did not return a refresh token. Revoke AkaiDrive access at myaccount.google.com/permissions and reconnect.')}`,
        );
      }

      const credsPayload = await encryptSecret(
        JSON.stringify({
          accessToken: tokens.access_token,
          refreshToken,
          expiresAt: Date.now() + tokens.expires_in * 1000,
        }),
        env.ENCRYPTION_KEY,
      );

      let accountId: string;
      if (existingAccount) {
        await db
          .update(storageAccounts)
          .set({
            accountEmail: profile.email,
            credentialsEncrypted: credsPayload,
            status: 'connected',
            ...(existingAccount.status === 'disconnected' ? { syncCursor: null } : {}),
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(storageAccounts.id, existingAccount.id));
        accountId = existingAccount.id;
      } else {
        const [inserted] = await db
          .insert(storageAccounts)
          .values({
            userId: targetUserId,
            provider: 'google_drive',
            displayName: `Google Drive (${profile.email})`,
            providerAccountId: profile.sub,
            accountEmail: profile.email,
            credentialsEncrypted: credsPayload,
            status: 'connected',
          })
          .returning();
        accountId = inserted.id;
      }

      try {
        const adapter = new GoogleDriveAdapter(
          accountId,
          {
            accessToken: tokens.access_token,
            refreshToken,
            expiresAt: Date.now() + tokens.expires_in * 1000,
          },
          existingAccount?.rootFolderId ?? null,
        );
        await adapter.ensureRootFolder();
        const quota = await adapter.getQuota();
        await db
          .update(storageAccounts)
          .set({
            quotaTotalBytes: quota.totalBytes,
            quotaUsedBytes: quota.usedBytes,
            quotaAvailableBytes: quota.availableBytes,
            quotaUpdatedAt: new Date(),
          })
          .where(eq(storageAccounts.id, accountId));
      } catch {
        // Non-fatal during callback; user can refresh quota/sync from UI
      }

      await recordActivity({
        userId: targetUserId,
        action: 'storage.connected',
        resourceType: 'storage_account',
        resourceId: accountId,
        status: 'success',
        ip,
        metadata: { provider: 'google_drive', email: profile.email },
      });
    }

    const destination = parsedState.mode === 'connect_drive' ? '/storage' : '/';
    return c.redirect(`${env.APP_URL}${destination}`);
  });
}
