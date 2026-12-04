import { getEnv } from '../config/env.js';
import { storageAccounts } from '../db/schema.js';
import { decryptSecret } from '../lib/crypto.js';
import { GoogleDriveAdapter, type GoogleDriveCredentials } from './google-drive.js';
import type { StorageProvider } from './types.js';

export type StorageAccountRow = typeof storageAccounts.$inferSelect;

export async function createProviderAdapter(account: StorageAccountRow): Promise<StorageProvider> {
  if (account.provider !== 'google_drive') {
    throw new Error(`Unsupported storage provider: ${account.provider}`);
  }

  const decrypted = JSON.parse(
    await decryptSecret(account.credentialsEncrypted, getEnv().ENCRYPTION_KEY),
  ) as GoogleDriveCredentials;

  return new GoogleDriveAdapter(account.id, decrypted, account.rootFolderId);
}
