import { getEnv } from '../config/env.js';
import type { GoogleOAuthConfig } from './settings.js';

export interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type: string;
  id_token?: string;
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  name?: string;
  email_verified?: boolean;
}

export function buildGoogleAuthUrl(
  oauth: GoogleOAuthConfig,
  state: string,
  options: { includeDriveScope: boolean; loginHint?: string },
): string {
  const env = getEnv();
  const scopes = ['openid', 'email', 'profile'];
  if (options.includeDriveScope) {
    scopes.push(env.GOOGLE_DRIVE_SCOPE);
  }

  const params = new URLSearchParams({
    client_id: oauth.clientId,
    redirect_uri: oauth.redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: options.includeDriveScope ? 'consent select_account' : 'select_account',
    state,
  });

  if (options.loginHint) {
    params.set('login_hint', options.loginHint);
  }

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleCode(
  oauth: GoogleOAuthConfig,
  code: string,
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    code,
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    redirect_uri: oauth.redirectUri,
    grant_type: 'authorization_code',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`Google token exchange failed (${res.status}): ${text}`);
  }
  return (await res.json()) as GoogleTokenResponse;
}

export function isAuthExpiredError(err: unknown): boolean {
  return Boolean((err as { isAuthExpired?: boolean } | null)?.isAuthExpired);
}

export async function refreshGoogleAccessToken(
  oauth: GoogleOAuthConfig,
  refreshToken: string,
): Promise<GoogleTokenResponse> {
  if (!refreshToken) {
    const err = new Error('Google Drive refresh token is missing; please reconnect');
    (err as Error & { isAuthExpired?: boolean }).isAuthExpired = true;
    throw err;
  }

  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    grant_type: 'refresh_token',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 200);
    const err = new Error(`Google token refresh failed (${res.status}): ${errText}`);
    (err as Error & { isAuthExpired?: boolean }).isAuthExpired =
      res.status === 400 || res.status === 401;
    throw err;
  }
  return (await res.json()) as GoogleTokenResponse;
}

export async function fetchGoogleUserInfo(accessToken: string): Promise<GoogleUserInfo> {
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google user profile (${res.status})`);
  }
  return (await res.json()) as GoogleUserInfo;
}

export async function revokeGoogleToken(token: string): Promise<void> {
  if (!token) return;
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Best-effort revocation; local credentials are still wiped immediately.
  }
}
