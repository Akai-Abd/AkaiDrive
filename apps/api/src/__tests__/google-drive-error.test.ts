import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleDriveAdapter } from '../providers/google-drive.js';
import { isAuthExpiredError, refreshGoogleAccessToken } from '../services/google-oauth.js';

describe('GoogleDriveAdapter error reporting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should include Google API error message when root folder lookup returns 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: 'Google Drive API has not been used in project 123 before or it is disabled.',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const adapter = new GoogleDriveAdapter(
      'acc-1',
      { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 300_000 },
      null,
    );

    await expect(adapter.ensureRootFolder()).rejects.toThrow(
      'Drive root folder lookup failed (403): Google Drive API has not been used in project 123 before or it is disabled.',
    );
  });

  it('should flag missing or rejected refresh tokens as auth_expired', async () => {
    const oauth = {
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: 'http://localhost:3000/api/auth/google/callback',
      source: 'database' as const,
    };

    try {
      await refreshGoogleAccessToken(oauth, '');
      expect.unreachable('Expected missing refresh token to throw');
    } catch (err) {
      expect(isAuthExpiredError(err)).toBe(true);
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })),
    );

    try {
      await refreshGoogleAccessToken(oauth, 'bad-token');
      expect.unreachable('Expected 400 invalid_grant to throw');
    } catch (err) {
      expect(isAuthExpiredError(err)).toBe(true);
    }
  });
});
