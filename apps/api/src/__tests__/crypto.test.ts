import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from '../lib/crypto.js';

const TEST_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('crypto primitives', () => {
  it('should encrypt and decrypt secrets with AES-256-GCM and reject tampering', async () => {
    const secret = 'refresh-token-super-secret';
    const encrypted = await encryptSecret(secret, TEST_KEY);
    expect(encrypted).not.toContain(secret);
    expect(await decryptSecret(encrypted, TEST_KEY)).toBe(secret);

    const tampered = `${encrypted.slice(0, -2)}AA`;
    await expect(decryptSecret(tampered, TEST_KEY)).rejects.toThrow();
  });

  it('should hash and verify passwords using PBKDF2', async () => {
    const hash = await hashPassword('CorrectHorseBattery99!');
    expect(hash.startsWith('pbkdf2:10000:')).toBe(true);
    expect(await verifyPassword('CorrectHorseBattery99!', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
  });
});
