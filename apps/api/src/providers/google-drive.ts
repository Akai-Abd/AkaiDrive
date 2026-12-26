import { eq } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { getDb } from '../db/index.js';
import { storageAccounts } from '../db/schema.js';
import { encryptSecret } from '../lib/crypto.js';
import { isAuthExpiredError, refreshGoogleAccessToken } from '../services/google-oauth.js';
import { getGoogleOAuthConfig } from '../services/settings.js';
import type {
  CompleteUploadInput,
  DownloadResult,
  InitUploadInput,
  InitUploadResult,
  ProviderCapabilities,
  ProviderChangeItem,
  ProviderFileMetadata,
  QuotaInfo,
  StorageProvider,
  UploadChunkInput,
  UploadChunkResult,
} from './types.js';

export interface GoogleDriveCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

const inFlightTokenRefreshes = new Map<string, Promise<string>>();

function assertAllowedUploadUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid Google Drive upload session URL');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    (host !== 'googleapis.com' && !host.endsWith('.googleapis.com'))
  ) {
    throw new Error('Blocked untrusted Google Drive upload session host');
  }
}

export class GoogleDriveAdapter implements StorageProvider {
  readonly capabilities: ProviderCapabilities = {
    resumableUploads: true,
    multipartUploads: false,
    nativeFolders: true,
    nativeTrash: true,
    supportsQuota: true,
  };

  private creds: GoogleDriveCredentials;

  constructor(
    private readonly accountId: string,
    credentials: GoogleDriveCredentials,
    private rootFolderId: string | null,
  ) {
    this.creds = { ...credentials };
  }

  private async getValidAccessToken(): Promise<string> {
    if (this.creds.expiresAt - 60_000 > Date.now()) {
      return this.creds.accessToken;
    }

    const existing = inFlightTokenRefreshes.get(this.accountId);
    if (existing) {
      return existing;
    }

    const refreshPromise = (async () => {
      const db = getDb();
      const oauth = await getGoogleOAuthConfig(db);
      if (!oauth.clientId || !oauth.clientSecret) {
        throw new Error('Google OAuth client credentials are not configured');
      }

      try {
        const refreshed = await refreshGoogleAccessToken(oauth, this.creds.refreshToken);
        this.creds = {
          accessToken: refreshed.access_token,
          refreshToken: refreshed.refresh_token || this.creds.refreshToken,
          expiresAt: Date.now() + refreshed.expires_in * 1000,
        };

        const encrypted = await encryptSecret(JSON.stringify(this.creds), getEnv().ENCRYPTION_KEY);
        await db
          .update(storageAccounts)
          .set({
            credentialsEncrypted: encrypted,
            status: 'connected',
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(storageAccounts.id, this.accountId));

        return this.creds.accessToken;
      } catch (err) {
        await db
          .update(storageAccounts)
          .set({
            status: isAuthExpiredError(err) ? 'auth_expired' : 'error',
            lastError: err instanceof Error ? err.message : 'Token refresh failed',
            updatedAt: new Date(),
          })
          .where(eq(storageAccounts.id, this.accountId));
        throw err;
      }
    })();

    inFlightTokenRefreshes.set(this.accountId, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      inFlightTokenRefreshes.delete(this.accountId);
    }
  }

  private async driveFetch(
    url: string,
    init: RequestInit = {},
    options: { timeoutMs?: number | null } = {},
  ): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    const isIdempotent = method === 'GET' || method === 'HEAD' || method === 'DELETE';
    const maxAttempts = isIdempotent ? 3 : 1;
    const timeoutMs = options.timeoutMs === undefined ? 30_000 : options.timeoutMs;
    let refreshedOn401 = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const token = await this.getValidAccessToken();
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      let signal = init.signal;
      if (timeoutMs !== null) {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
      }
      const res = await fetch(url, { ...init, headers, signal });

      if (res.status === 401 && !refreshedOn401 && !init.signal?.aborted) {
        refreshedOn401 = true;
        this.creds.expiresAt = 0;
        // Retry once after forcing a token refresh; replayable only for idempotent calls without streams.
        if (isIdempotent || !(init.body instanceof ReadableStream)) {
          attempt -= 1;
          continue;
        }
      }

      if (
        isIdempotent &&
        (res.status === 429 || res.status >= 500) &&
        attempt < maxAttempts - 1 &&
        !init.signal?.aborted
      ) {
        const retryAfter = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(2000, retryAfter * 1000)
          : 300 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      return res;
    }

    throw new Error('Google Drive request failed after retries');
  }

  private async readDriveError(res: Response): Promise<string> {
    const text = await res.text().catch(() => '');
    try {
      const json = JSON.parse(text) as { error?: { message?: string } };
      if (json.error?.message) return json.error.message;
    } catch {
      // Fall back to raw text when response is not JSON
    }
    return text.slice(0, 200);
  }

  async ensureRootFolder(): Promise<string> {
    if (this.rootFolderId) {
      const verify = await this.driveFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(this.rootFolderId)}?fields=id,trashed`,
      );
      if (verify.ok) {
        const data = (await verify.json()) as { id: string; trashed?: boolean };
        if (!data.trashed) return data.id;
      }
    }

    const query = encodeURIComponent(
      "name = 'Akaidrive' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false",
    );
    const listRes = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&pageSize=1`,
    );
    if (!listRes.ok) {
      const detail = await this.readDriveError(listRes);
      throw new Error(`Drive root folder lookup failed (${listRes.status})${detail ? `: ${detail}` : ''}`);
    }
    const listData = (await listRes.json()) as { files: Array<{ id: string }> };

    let folderId = listData.files[0]?.id;
    if (!folderId) {
      const createRes = await this.driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Akaidrive',
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['root'],
        }),
      });
      if (!createRes.ok) {
        const detail = await this.readDriveError(createRes);
        throw new Error(`Failed to create Akaidrive root folder (${createRes.status})${detail ? `: ${detail}` : ''}`);
      }
      const created = (await createRes.json()) as { id: string };
      folderId = created.id;
    }

    this.rootFolderId = folderId;
    await getDb()
      .update(storageAccounts)
      .set({ rootFolderId: folderId, updatedAt: new Date() })
      .where(eq(storageAccounts.id, this.accountId));
    return folderId;
  }

  async testConnection(): Promise<boolean> {
    await this.ensureRootFolder();
    const res = await this.driveFetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
    );
    return res.ok;
  }

  async getQuota(): Promise<QuotaInfo> {
    const res = await this.driveFetch(
      'https://www.googleapis.com/drive/v3/about?fields=storageQuota',
    );
    if (!res.ok) {
      const detail = await this.readDriveError(res);
      throw new Error(`Drive quota fetch failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const data = (await res.json()) as {
      storageQuota?: { limit?: string; usage?: string };
    };
    const limit = data.storageQuota?.limit ? Number(data.storageQuota.limit) : null;
    const usage = data.storageQuota?.usage ? Number(data.storageQuota.usage) : null;

    if (limit !== null && Number.isFinite(limit) && usage !== null && Number.isFinite(usage)) {
      return {
        isKnown: true,
        totalBytes: limit,
        usedBytes: usage,
        availableBytes: Math.max(0, limit - usage),
        source: 'provider',
      };
    }

    return {
      isKnown: false,
      totalBytes: null,
      usedBytes: usage,
      availableBytes: null,
      source: 'unknown',
    };
  }

  async initUpload(input: InitUploadInput): Promise<InitUploadResult> {
    let rootId = this.rootFolderId || (await this.ensureRootFolder());
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': input.mimeType || 'application/octet-stream',
    };
    if (input.expectedSizeBytes !== null) {
      headers['X-Upload-Content-Length'] = String(input.expectedSizeBytes);
    }

    const startResumable = (parentId: string) =>
      this.driveFetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,md5Checksum,modifiedTime',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: input.fileName,
            parents: [parentId],
            mimeType: input.mimeType || 'application/octet-stream',
            appProperties: { akaidriveFileId: input.fileId },
          }),
        },
      );

    let res = await startResumable(rootId);
    if (res.status === 404 && this.rootFolderId) {
      // Cached root folder was deleted/moved on Drive; re-resolve once and retry
      this.rootFolderId = null;
      rootId = await this.ensureRootFolder();
      res = await startResumable(rootId);
    }

    if (!res.ok) {
      const msg = await res.text();
      throw new Error(`Drive initUpload failed (${res.status}): ${msg}`);
    }

    const sessionUri = res.headers.get('location');
    if (!sessionUri) {
      throw new Error('Drive resumable upload did not return a Location header');
    }

    return { providerUploadId: sessionUri };
  }

  async uploadChunk(input: UploadChunkInput): Promise<UploadChunkResult> {
    const chunkLen =
      input.chunk instanceof Uint8Array ? input.chunk.byteLength : (input.chunkLength ?? 0);
    const headers: Record<string, string> = {
      'Content-Length': String(chunkLen),
    };

    const resolvedTotal =
      input.totalBytes !== null
        ? input.totalBytes
        : input.isFinal
          ? input.startByte + chunkLen
          : '*';

    if (resolvedTotal === 0) {
      headers['Content-Range'] = 'bytes */0';
    } else {
      const endByte = input.startByte + chunkLen - 1;
      headers['Content-Range'] = `bytes ${input.startByte}-${endByte}/${resolvedTotal}`;
    }

    assertAllowedUploadUrl(input.providerUploadId);
    const isReplayable = input.chunk instanceof Uint8Array;
    const maxAttempts = isReplayable ? 3 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const body: BodyInit =
          input.chunk instanceof Uint8Array
            ? (new Uint8Array(input.chunk) as unknown as BodyInit)
            : (input.chunk as unknown as BodyInit);
        const res = await fetch(input.providerUploadId, {
          method: 'PUT',
          headers,
          body,
        });

        if (res.status === 308) {
          return {};
        }

        if (res.ok) {
          const file = (await res.json()) as {
            id: string;
            name: string;
            mimeType: string;
            size?: string;
            md5Checksum?: string;
            modifiedTime?: string;
          };
          return {
            completedProviderFile: {
              providerFileId: file.id,
              name: file.name,
              mimeType: file.mimeType,
              sizeBytes: file.size
                ? Number(file.size)
                : input.totalBytes ?? input.startByte + chunkLen,
              checksum: file.md5Checksum,
              modifiedAt: file.modifiedTime ? new Date(file.modifiedTime) : undefined,
            },
          };
        }

        const text = (await res.text().catch(() => '')).slice(0, 300);
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
        throw new Error(`Drive uploadChunk failed (${res.status}): ${text}`);
      } catch (err) {
        lastErr = err;
        // Do not retry non-transient HTTP 4xx errors we just threw
        if (err instanceof Error && err.message.startsWith('Drive uploadChunk failed (4')) {
          throw err;
        }
        if (attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('Drive uploadChunk failed');
  }

  async completeUpload(_input: CompleteUploadInput): Promise<ProviderFileMetadata> {
    throw new Error('Google Drive resumable upload finalizes on the last chunk');
  }

  async abortUpload(providerUploadId: string): Promise<void> {
    try {
      assertAllowedUploadUrl(providerUploadId);
      await fetch(providerUploadId, { method: 'DELETE', signal: AbortSignal.timeout(10_000) });
    } catch {
      // Best-effort cleanup
    }
  }

  async download(
    providerFileId: string,
    rangeHeader?: string,
    signal?: AbortSignal,
  ): Promise<DownloadResult> {
    const headers: Record<string, string> = {};
    if (rangeHeader) headers['Range'] = rangeHeader;

    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}?alt=media`,
      { headers, signal },
      { timeoutMs: null },
    );

    if (!res.ok || !res.body) {
      const err = new Error(`Drive download failed (${res.status})`) as Error & { statusCode?: number };
      err.statusCode = res.status === 404 ? 404 : res.status === 416 ? 416 : 502;
      throw err;
    }

    const lenHeader = res.headers.get('content-length');
    return {
      stream: res.body,
      status: res.status,
      contentType: res.headers.get('content-type') || undefined,
      contentLength: lenHeader ? Number(lenHeader) : undefined,
      contentRange: res.headers.get('content-range') || undefined,
    };
  }

  async delete(providerFileId: string): Promise<void> {
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok && res.status !== 404) {
      throw new Error(`Drive delete failed (${res.status})`);
    }
  }

  async setTrashed(providerFileId: string, trashed: boolean): Promise<void> {
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed }),
      },
    );
    if (!res.ok && !(trashed && res.status === 404)) {
      const detail = await this.readDriveError(res);
      throw new Error(`Drive trash update failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
  }

  async rename(providerFileId: string, newName: string): Promise<void> {
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
      },
    );
    if (!res.ok) {
      throw new Error(`Drive rename failed (${res.status})`);
    }
  }

  async copy(providerFileId: string, newName: string): Promise<ProviderFileMetadata> {
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}/copy?fields=id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
      },
    );
    if (!res.ok) {
      const detail = await this.readDriveError(res);
      throw new Error(`Drive copy failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const f = (await res.json()) as {
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      md5Checksum?: string;
      modifiedTime?: string;
      trashed?: boolean;
      parents?: string[];
    };
    return {
      providerFileId: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.size ? Number(f.size) : 0,
      checksum: f.md5Checksum,
      modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : undefined,
      trashed: f.trashed,
      parents: f.parents,
    };
  }

  async getMetadata(providerFileId: string): Promise<ProviderFileMetadata | null> {
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(providerFileId)}?fields=id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents`,
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Drive metadata fetch failed (${res.status})`);
    }
    const f = (await res.json()) as {
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      md5Checksum?: string;
      modifiedTime?: string;
      trashed?: boolean;
      parents?: string[];
    };
    return {
      providerFileId: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.size ? Number(f.size) : 0,
      checksum: f.md5Checksum,
      modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : undefined,
      trashed: f.trashed,
      parents: f.parents,
    };
  }

  async findUploadFile(uploadId: string): Promise<ProviderFileMetadata | null> {
    const safeUploadId = uploadId.replace(/['\\]/g, '');
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `appProperties has { key='akaidriveFileId' and value='${safeUploadId}' } and trashed = false`,
    );
    url.searchParams.set(
      'fields',
      'files(id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents)',
    );
    url.searchParams.set('pageSize', '1');

    const res = await this.driveFetch(url.toString());
    if (!res.ok) {
      throw new Error(`Drive upload lookup failed (${res.status})`);
    }
    const data = (await res.json()) as {
      files: Array<{
        id: string;
        name: string;
        mimeType: string;
        size?: string;
        md5Checksum?: string;
        modifiedTime?: string;
        trashed?: boolean;
        parents?: string[];
      }>;
    };
    const f = data.files[0];
    if (!f) return null;
    return {
      providerFileId: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.size ? Number(f.size) : 0,
      checksum: f.md5Checksum,
      modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : undefined,
      trashed: f.trashed,
      parents: f.parents,
    };
  }

  async listChanges(cursor: string | null): Promise<{
    nextCursor: string;
    changes: ProviderChangeItem[];
  }> {
    const rootId = await this.ensureRootFolder();
    const changes: ProviderChangeItem[] = [];

    if (!cursor) {
      // Initial sync: list existing non-folder files inside Akaidrive/ root folder, then grab startPageToken
      let pageToken: string | undefined;
      do {
        const url = new URL('https://www.googleapis.com/drive/v3/files');
        url.searchParams.set(
          'q',
          `'${rootId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`,
        );
        url.searchParams.set(
          'fields',
          'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents)',
        );
        url.searchParams.set('pageSize', '200');
        if (pageToken) url.searchParams.set('pageToken', pageToken);

        const res = await this.driveFetch(url.toString());
        if (!res.ok) throw new Error(`Drive initial sync failed (${res.status})`);
        const data = (await res.json()) as {
          nextPageToken?: string;
          files: Array<{
            id: string;
            name: string;
            mimeType: string;
            size?: string;
            md5Checksum?: string;
            modifiedTime?: string;
            trashed?: boolean;
            parents?: string[];
          }>;
        };

        for (const f of data.files) {
          changes.push({
            providerFileId: f.id,
            removed: false,
            file: {
              providerFileId: f.id,
              name: f.name,
              mimeType: f.mimeType,
              sizeBytes: f.size ? Number(f.size) : 0,
              checksum: f.md5Checksum,
              modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : undefined,
              trashed: f.trashed,
              parents: f.parents,
            },
          });
        }
        pageToken = data.nextPageToken;
      } while (pageToken);

      const tokenRes = await this.driveFetch(
        'https://www.googleapis.com/drive/v3/changes/startPageToken',
      );
      if (!tokenRes.ok) throw new Error(`Drive startPageToken failed (${tokenRes.status})`);
      const tokenData = (await tokenRes.json()) as { startPageToken: string };
      return { nextCursor: tokenData.startPageToken, changes };
    }

    let currentToken: string | undefined = cursor;
    let newStartPageToken = cursor;

    while (currentToken) {
      const url = new URL('https://www.googleapis.com/drive/v3/changes');
      url.searchParams.set('pageToken', currentToken);
      url.searchParams.set('pageSize', '200');
      url.searchParams.set(
        'fields',
        'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents))',
      );

      const res = await this.driveFetch(url.toString());
      if (!res.ok) throw new Error(`Drive changes.list failed (${res.status})`);
      const data = (await res.json()) as {
        nextPageToken?: string;
        newStartPageToken?: string;
        changes: Array<{
          fileId: string;
          removed?: boolean;
          file?: {
            id: string;
            name: string;
            mimeType: string;
            size?: string;
            md5Checksum?: string;
            modifiedTime?: string;
            trashed?: boolean;
            parents?: string[];
          };
        }>;
      };

      for (const ch of data.changes) {
        const inManagedRoot = ch.file?.parents?.includes(rootId) ?? false;
        if (ch.removed) {
          changes.push({ providerFileId: ch.fileId, removed: true });
        } else if (ch.file && inManagedRoot && ch.file.mimeType !== 'application/vnd.google-apps.folder') {
          changes.push({
            providerFileId: ch.fileId,
            removed: false,
            file: {
              providerFileId: ch.file.id,
              name: ch.file.name,
              mimeType: ch.file.mimeType,
              sizeBytes: ch.file.size ? Number(ch.file.size) : 0,
              checksum: ch.file.md5Checksum,
              modifiedAt: ch.file.modifiedTime ? new Date(ch.file.modifiedTime) : undefined,
              trashed: ch.file.trashed,
              parents: ch.file.parents,
            },
          });
        }
      }

      if (data.newStartPageToken) newStartPageToken = data.newStartPageToken;
      currentToken = data.nextPageToken;
    }

    return { nextCursor: newStartPageToken, changes };
  }
}
