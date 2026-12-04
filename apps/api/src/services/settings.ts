import { eq } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { settings } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  source: 'database' | 'env' | 'unconfigured';
}

async function getSettingValue(key: string, db: Database): Promise<string | null> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  if (!row) return null;
  return row.isSecret
    ? await decryptSecret(row.valueEncrypted, getEnv().ENCRYPTION_KEY)
    : row.valueEncrypted;
}

async function setSettingValue(
  key: string,
  value: string,
  isSecret: boolean,
  updatedBy: string | null,
  db: Database,
): Promise<void> {
  const stored = isSecret ? await encryptSecret(value, getEnv().ENCRYPTION_KEY) : value;
  await db
    .insert(settings)
    .values({
      key,
      valueEncrypted: stored,
      isSecret,
      updatedBy,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        valueEncrypted: stored,
        isSecret,
        updatedBy,
        updatedAt: new Date(),
      },
    });
}

export async function getGoogleOAuthConfig(db: Database = getDb()): Promise<GoogleOAuthConfig> {
  const env = getEnv();
  const [dbId, dbSecret, dbRedirect] = await Promise.all([
    getSettingValue('google_client_id', db),
    getSettingValue('google_client_secret', db),
    getSettingValue('google_redirect_uri', db),
  ]);

  const defaultRedirect = `${env.API_URL.replace(/\/$/, '')}/api/auth/google/callback`;

  if (dbId && dbSecret) {
    return {
      clientId: dbId,
      clientSecret: dbSecret,
      redirectUri: dbRedirect || defaultRedirect,
      source: 'database',
    };
  }

  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    return {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: dbRedirect || defaultRedirect,
      source: 'env',
    };
  }

  return {
    clientId: '',
    clientSecret: '',
    redirectUri: dbRedirect || defaultRedirect,
    source: 'unconfigured',
  };
}

export async function saveGoogleOAuthConfig(
  input: { clientId: string; clientSecret?: string; redirectUri: string },
  adminUserId: string,
  db: Database = getDb(),
): Promise<void> {
  await setSettingValue('google_client_id', input.clientId.trim(), false, adminUserId, db);
  await setSettingValue('google_redirect_uri', input.redirectUri.trim(), false, adminUserId, db);
  if (input.clientSecret && input.clientSecret.trim().length > 0) {
    await setSettingValue('google_client_secret', input.clientSecret.trim(), true, adminUserId, db);
  }
}

export async function getRecycleRetentionDays(db: Database = getDb()): Promise<number> {
  const raw = await getSettingValue('recycle_retention_days', db);
  const parsed = raw ? Number.parseInt(raw, 10) : 30;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

export async function setRecycleRetentionDays(
  days: number,
  adminUserId: string,
  db: Database = getDb(),
): Promise<void> {
  await setSettingValue('recycle_retention_days', String(days), false, adminUserId, db);
}

export async function getEmailVerificationRequired(db: Database = getDb()): Promise<boolean> {
  const raw = await getSettingValue('email_verification_required', db);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return getEnv().EMAIL_VERIFICATION_REQUIRED;
}

export async function setEmailVerificationRequired(
  required: boolean,
  adminUserId: string,
  db: Database = getDb(),
): Promise<void> {
  await setSettingValue(
    'email_verification_required',
    required ? 'true' : 'false',
    false,
    adminUserId,
    db,
  );
}
