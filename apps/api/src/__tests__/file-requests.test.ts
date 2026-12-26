import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';

interface MockShareRow {
  id: string;
  ownerId: string;
  fileId: string | null;
  folderId: string | null;
  tokenHash: string;
  tokenPrefix: string;
  passwordHash: string | null;
  allowDownload: boolean;
  mode: 'view' | 'upload';
  maxFileSizeBytes: number | null;
  maxTotalBytes: number | null;
  uploadedTotalBytes: number;
  maxDownloads: number | null;
  accessCount: number;
  lastAccessedAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
  createdAt: Date;
}

interface MockUploadRow {
  id: string;
  userId: string;
  folderId: string | null;
  storageAccountId: string;
  fileName: string;
  mimeType: string;
  expectedSizeBytes: number;
  uploadedBytes: number;
  reservedBytes: number;
  providerUploadId: string | null;
  providerKey: string | null;
  partsJson: Array<{ partNumber: number; eTag: string }>;
  status: 'queued' | 'preparing' | 'uploading' | 'processing' | 'completed' | 'failed' | 'cancelled';
  errorCode: string | null;
  errorMessage: string | null;
  fileId: string | null;
  idempotencyKey: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface MockFileRow {
  id: string;
  userId: string;
  folderId: string | null;
  storageAccountId: string;
  providerFileId: string;
  name: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  checksum: string | null;
  providerEtag: string | null;
  providerModifiedAt: Date | null;
  status: 'active' | 'trashed' | 'missing' | 'conflict';
  createdAt: Date;
}

interface MockFolderRow {
  id: string;
  userId: string;
  parentId: string | null;
  name: string;
  deletedAt: Date | null;
}

interface MockAccountRow {
  id: string;
  userId: string;
  provider: 'google_drive';
  displayName: string;
  status: 'connected' | 'disconnected' | 'auth_expired' | 'error' | 'disabled' | 'syncing';
  credentialsEncrypted: string;
  rootFolderId: string | null;
}

const mockState = vi.hoisted(() => ({
  sessionUser: {
    userId: '11111111-1111-4111-8111-111111111111',
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Owner',
    email: 'owner@example.com',
    role: 'user' as const,
    driveAccessStatus: 'approved' as const,
    driveAccessEmail: null as string | null,
    driveAccessRequestedAt: null as Date | null,
    driveAccessReviewedAt: null as Date | null,
    routingPolicy: 'most_available' as const,
    minFreeReserveBytes: 0,
    emailVerifiedAt: new Date(),
  } as Record<string, unknown> | null,
  shares: [] as MockShareRow[],
  folders: [] as MockFolderRow[],
  files: [] as MockFileRow[],
  uploads: [] as MockUploadRow[],
  accounts: [] as MockAccountRow[],
  folderContentQueries: 0,
  initiateUploadImpl: null as null | ((input: Record<string, unknown>) => Promise<unknown>),
  processUploadChunkImpl: null as null | ((input: Record<string, unknown>) => Promise<unknown>),
  adapterDownloadImpl: null as null | ((providerFileId: string) => Promise<unknown>),
  adapterAbortImpl: null as null | (() => Promise<void>),
  recordedActivities: [] as Array<Record<string, unknown>>,
}));

import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SQL } from 'drizzle-orm';
import {
  files as filesTable,
  folders as foldersTable,
  shares as sharesTable,
  storageAccounts as accountsTable,
  uploads as uploadsTable,
  users as usersTable,
} from '../db/schema.js';

const dialect = new SQLiteSyncDialect();

function compileWhere(whereArg: unknown): { sql: string; params: unknown[] } {
  if (!whereArg) return { sql: '', params: [] };
  const compiled = dialect.sqlToQuery(whereArg as SQL);
  return { sql: compiled.sql, params: compiled.params };
}

function evalSetValue(val: unknown, currentVal: number | Date | string | boolean | null): unknown {
  if (val && typeof val === 'object' && 'queryChunks' in (val as Record<string, unknown>)) {
    const compiled = dialect.sqlToQuery(val as SQL);
    if (/max\(\s*0\s*,\s*(?:"shares"\.)?"uploaded_total_bytes"\s*-\s*\?\s*\)/i.test(compiled.sql)) {
      return Math.max(0, Number(currentVal ?? 0) - Number(compiled.params[0] ?? 0));
    }
    if (/(?:"shares"\.)?"uploaded_total_bytes"\s*\+\s*\?/i.test(compiled.sql)) {
      return Number(currentVal ?? 0) + Number(compiled.params[0] ?? 0);
    }
    if (/max\(\s*0\s*,\s*(?:"shares"\.)?"access_count"\s*-\s*\?\s*\)/i.test(compiled.sql)) {
      return Math.max(0, Number(currentVal ?? 0) - Number(compiled.params[0] ?? 0));
    }
    if (/(?:"shares"\.)?"access_count"\s*\+\s*1/i.test(compiled.sql)) {
      return Number(currentVal ?? 0) + 1;
    }
    if (/(?:"shares"\.)?"access_count"\s*\+\s*\?/i.test(compiled.sql)) {
      return Number(currentVal ?? 0) + Number(compiled.params[0] ?? 0);
    }
    if (/COALESCE\((?:"uploads"\.)?"error_code",\s*'UPLOAD_FAILED'\)\s*\|\|\s*'_REFUNDED'/i.test(compiled.sql)) {
      return `${currentVal ?? 'UPLOAD_FAILED'}_REFUNDED`;
    }
    throw new Error(`Unsupported SET sql in mock: ${compiled.sql}`);
  }
  return val;
}

function matchShareWhere(row: MockShareRow, sqlStr: string, params: unknown[]): boolean {
  if (!sqlStr) return true;
  let i = 0;
  const parts = sqlStr
    .replace(/^\((.*)\)$/s, '$1')
    .split(/\s+and\s+/i)
    .map((s) => s.trim());

  for (const part of parts) {
    if (part.includes(' or ')) {
      const inner = part.replace(/^\((.*)\)$/s, '$1');
      if (
        /(?:"shares"\.)?"max_downloads"\s+is\s+null/i.test(inner) &&
        /(?:"shares"\.)?"access_count"\s*<\s*(?:"shares"\.)?"max_downloads"/i.test(inner)
      ) {
        if (!(row.maxDownloads === null || row.accessCount < row.maxDownloads)) return false;
        continue;
      }
      if (
        /(?:"shares"\.)?"max_total_bytes"\s+is\s+null/i.test(inner) &&
        /(?:"shares"\.)?"uploaded_total_bytes"\s*\+\s*\?\s*<=\s*(?:"shares"\.)?"max_total_bytes"/i.test(inner)
      ) {
        const size = Number(params[i++]);
        if (!(row.maxTotalBytes === null || row.uploadedTotalBytes + size <= row.maxTotalBytes)) {
          return false;
        }
        continue;
      }
      throw new Error(`Unsupported OR predicate in share mock: ${part}`);
    }
    if (/"shares"\."id"\s*=\s*\?/i.test(part) || /^"id"\s*=\s*\?/i.test(part)) {
      if (row.id !== params[i++]) return false;
    } else if (/"token_hash"\s*=\s*\?/i.test(part)) {
      if (row.tokenHash !== params[i++]) return false;
    } else if (/"owner_id"\s*=\s*\?/i.test(part)) {
      if (row.ownerId !== params[i++]) return false;
    } else if (/"is_active"\s*=\s*\?/i.test(part)) {
      const expected = params[i++];
      if (row.isActive !== (expected === true || expected === 1)) return false;
    } else if (/"mode"\s*=\s*\?/i.test(part)) {
      if (row.mode !== params[i++]) return false;
    } else {
      throw new Error(`Unsupported predicate in share mock: ${part}`);
    }
  }
  return true;
}

function matchUploadWhere(row: MockUploadRow, sqlStr: string, params: unknown[]): boolean {
  if (!sqlStr) return true;
  let i = 0;
  const parts = sqlStr
    .replace(/^\((.*)\)$/s, '$1')
    .split(/\s+and\s+/i)
    .map((s) => s.trim());

  for (const part of parts) {
    if (part.includes(' or ')) {
      const inner = part.replace(/^\((.*)\)$/s, '$1');
      if (
        /(?:"uploads"\.)?"error_code"\s+is\s+null/i.test(inner) &&
        /(?:"uploads"\.)?"error_code"\s+not\s+like\s+'%\\%?_REFUNDED'/i.test(inner)
      ) {
        if (row.errorCode !== null && row.errorCode.endsWith('_REFUNDED')) return false;
        continue;
      }
      throw new Error(`Unsupported OR predicate in upload mock: ${part}`);
    }
    if (/"uploads"\."status"\s+not\s+in\s*\(([^)]*)\)/i.test(part) || /"status"\s+not\s+in\s*\(([^)]*)\)/i.test(part)) {
      const match = part.match(/\(([^)]*)\)/)!;
      const count = match[1].split(',').filter((x) => x.trim() === '?').length;
      const disallowed = params.slice(i, i + count);
      i += count;
      if (disallowed.includes(row.status)) return false;
    } else if (/"status"\s*=\s*\?/i.test(part)) {
      if (row.status !== params[i++]) return false;
    } else if (/"id"\s*=\s*\?/i.test(part)) {
      if (row.id !== params[i++]) return false;
    } else if (/"user_id"\s*=\s*\?/i.test(part)) {
      if (row.userId !== params[i++]) return false;
    } else if (/"folder_id"\s*=\s*\?/i.test(part)) {
      if (row.folderId !== params[i++]) return false;
    } else if (/"idempotency_key"\s*=\s*\?/i.test(part)) {
      if (row.idempotencyKey !== params[i++]) return false;
    } else {
      throw new Error(`Unsupported predicate in upload mock: ${part}`);
    }
  }
  return true;
}

function matchFolderWhere(row: MockFolderRow, sqlStr: string, params: unknown[]): boolean {
  if (!sqlStr) return true;
  let i = 0;
  const parts = sqlStr
    .replace(/^\((.*)\)$/s, '$1')
    .split(/\s+and\s+/i)
    .map((s) => s.trim());
  for (const part of parts) {
    if (/"deleted_at"\s+is\s+null/i.test(part)) {
      if (row.deletedAt !== null) return false;
    } else if (/"id"\s*=\s*\?/i.test(part)) {
      if (row.id !== params[i++]) return false;
    } else if (/"parent_id"\s*=\s*\?/i.test(part)) {
      if (row.parentId !== params[i++]) return false;
    } else if (/"user_id"\s*=\s*\?/i.test(part)) {
      if (row.userId !== params[i++]) return false;
    } else {
      throw new Error(`Unsupported predicate in folder mock: ${part}`);
    }
  }
  return true;
}

function matchFileWhere(row: MockFileRow, sqlStr: string, params: unknown[]): boolean {
  if (!sqlStr) return true;
  let i = 0;
  const parts = sqlStr
    .replace(/^\((.*)\)$/s, '$1')
    .split(/\s+and\s+/i)
    .map((s) => s.trim());
  for (const part of parts) {
    if (/"id"\s*=\s*\?/i.test(part)) {
      if (row.id !== params[i++]) return false;
    } else if (/"folder_id"\s*=\s*\?/i.test(part)) {
      if (row.folderId !== params[i++]) return false;
    } else if (/"status"\s*=\s*\?/i.test(part)) {
      if (row.status !== params[i++]) return false;
    } else if (/"user_id"\s*=\s*\?/i.test(part)) {
      if (row.userId !== params[i++]) return false;
    } else {
      throw new Error(`Unsupported predicate in file mock: ${part}`);
    }
  }
  return true;
}

function createMockDb() {
  const db = {
    select: vi.fn((shape?: Record<string, unknown>) => {
      let table: unknown = null;
      let whereArg: unknown = null;
      let hasJoin = false;
      const exec = (): unknown[] => {
        const { sql: whereSql, params } = compileWhere(whereArg);
        if (table === sharesTable) {
          if (hasJoin) {
            return mockState.shares
              .filter((s) => matchShareWhere(s, whereSql, params))
              .map((s) => {
                const file = mockState.files.find((f) => f.id === s.fileId);
                const folder = mockState.folders.find((f) => f.id === s.folderId);
                return {
                  id: s.id,
                  fileId: s.fileId,
                  folderId: s.folderId,
                  tokenPrefix: s.tokenPrefix,
                  hasPassword: s.passwordHash,
                  allowDownload: s.allowDownload,
                  mode: s.mode,
                  maxFileSizeBytes: s.maxFileSizeBytes,
                  maxTotalBytes: s.maxTotalBytes,
                  uploadedTotalBytes: s.uploadedTotalBytes,
                  maxDownloads: s.maxDownloads,
                  accessCount: s.accessCount,
                  lastAccessedAt: s.lastAccessedAt,
                  expiresAt: s.expiresAt,
                  isActive: s.isActive,
                  createdAt: s.createdAt,
                  fileName: file?.name ?? null,
                  fileMimeType: file?.mimeType ?? null,
                  fileSizeBytes: file?.sizeBytes ?? null,
                  folderName: folder?.name ?? null,
                };
              });
          }
          return mockState.shares.filter((s) => matchShareWhere(s, whereSql, params));
        }
        if (table === foldersTable) {
          if (/"parent_id"\s*=\s*\?/i.test(whereSql)) {
            mockState.folderContentQueries += 1;
          }
          return mockState.folders.filter((f) => matchFolderWhere(f, whereSql, params));
        }
        if (table === filesTable) {
          if (/"folder_id"\s*=\s*\?/i.test(whereSql)) {
            mockState.folderContentQueries += 1;
          }
          return mockState.files.filter((f) => matchFileWhere(f, whereSql, params));
        }
        if (table === uploadsTable) {
          return mockState.uploads.filter((u) => matchUploadWhere(u, whereSql, params));
        }
        if (table === accountsTable) {
          return mockState.accounts.filter((a) => {
            if (/"id"\s*=\s*\?/i.test(whereSql)) return a.id === params[0];
            return true;
          });
        }
        if (table === usersTable) {
          return mockState.sessionUser ? [mockState.sessionUser] : [];
        }
        // Session auth lookup joins sessions + users
        if (shape && 'userId' in shape) {
          return mockState.sessionUser ? [mockState.sessionUser] : [];
        }
        return [];
      };
      const chain: Record<string, unknown> = {
        from: vi.fn((t: unknown) => {
          table = t;
          return chain;
        }),
        innerJoin: vi.fn(() => {
          hasJoin = true;
          return chain;
        }),
        leftJoin: vi.fn(() => {
          hasJoin = true;
          return chain;
        }),
        where: vi.fn((w: unknown) => {
          whereArg = w;
          return chain;
        }),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(async () => exec()),
        then: (resolve: (v: unknown[]) => void) => Promise.resolve(exec()).then(resolve),
      };
      return chain;
    }),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        const doInsert = () => {
          if (table === sharesTable) {
            const row: MockShareRow = {
              id: (vals.id as string) ?? crypto.randomUUID(),
              ownerId: vals.ownerId as string,
              fileId: (vals.fileId as string | null) ?? null,
              folderId: (vals.folderId as string | null) ?? null,
              tokenHash: vals.tokenHash as string,
              tokenPrefix: vals.tokenPrefix as string,
              passwordHash: (vals.passwordHash as string | null) ?? null,
              allowDownload: Boolean(vals.allowDownload ?? true),
              mode: (vals.mode as 'view' | 'upload') ?? 'view',
              maxFileSizeBytes: (vals.maxFileSizeBytes as number | null) ?? null,
              maxTotalBytes: (vals.maxTotalBytes as number | null) ?? null,
              uploadedTotalBytes: Number(vals.uploadedTotalBytes ?? 0),
              maxDownloads: (vals.maxDownloads as number | null) ?? null,
              accessCount: Number(vals.accessCount ?? 0),
              lastAccessedAt: (vals.lastAccessedAt as Date | null) ?? null,
              expiresAt: (vals.expiresAt as Date | null) ?? null,
              isActive: Boolean(vals.isActive ?? true),
              createdAt: new Date(),
            };
            mockState.shares.push(row);
            return [row];
          }
          return [vals];
        };
        return {
          returning: vi.fn(async () => doInsert()),
          then: (resolve: (v: unknown[]) => void) => Promise.resolve(doInsert()).then(resolve),
        };
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn((whereArg: unknown) => {
          const runUpdate = () => {
            const { sql: whereSql, params } = compileWhere(whereArg);
            const updated: unknown[] = [];
            if (table === sharesTable) {
              for (const row of mockState.shares) {
                if (matchShareWhere(row, whereSql, params)) {
                  for (const [k, v] of Object.entries(vals)) {
                    (row as unknown as Record<string, unknown>)[k] = evalSetValue(
                      v,
                      (row as unknown as Record<string, unknown>)[k] as number | Date | string | boolean | null,
                    );
                  }
                  updated.push({ ...row });
                }
              }
            } else if (table === uploadsTable) {
              for (const row of mockState.uploads) {
                if (matchUploadWhere(row, whereSql, params)) {
                  for (const [k, v] of Object.entries(vals)) {
                    (row as unknown as Record<string, unknown>)[k] = evalSetValue(
                      v,
                      (row as unknown as Record<string, unknown>)[k] as number | Date | string | boolean | null,
                    );
                  }
                  updated.push({ ...row });
                }
              }
            }
            return updated;
          };
          let resultCache: unknown[] | null = null;
          const execute = () => {
            if (resultCache === null) resultCache = runUpdate();
            return resultCache;
          };
          return {
            returning: vi.fn(async () => execute()),
            then: (resolve: (v: unknown[]) => void) => Promise.resolve(execute()).then(resolve),
          };
        }),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: vi.fn(async () => []),
      })),
    })),
    batch: vi.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  return db;
}

vi.mock('../db/index.js', () => ({
  getDb: () => createMockDb(),
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async (entry: Record<string, unknown>) => {
    mockState.recordedActivities.push(entry);
  }),
}));

vi.mock('../services/uploads.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/uploads.js')>();
  return {
    ...actual,
    initiateUpload: vi.fn(async (input: Record<string, unknown>) => {
      if (mockState.initiateUploadImpl) {
        return mockState.initiateUploadImpl(input);
      }
      const upload: MockUploadRow = {
        id: '99999999-9999-4999-8999-999999999999',
        userId: String(input.userId),
        folderId: (input.folderId as string | null) ?? null,
        storageAccountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        fileName: String(input.fileName),
        mimeType: String(input.mimeType),
        expectedSizeBytes: Number(input.expectedSizeBytes),
        uploadedBytes: 0,
        reservedBytes: Number(input.expectedSizeBytes),
        providerUploadId: 'prov-up-1',
        providerKey: null,
        partsJson: [],
        status: 'queued',
        errorCode: null,
        errorMessage: null,
        fileId: null,
        idempotencyKey: (input.idempotencyKey as string | null) ?? null,
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockState.uploads.push(upload);
      return {
        upload,
        account: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          displayName: 'Primary Drive',
          provider: 'google_drive',
        },
        deduplicated: false,
      };
    }),
    processUploadChunk: vi.fn(async (input: Record<string, unknown>) => {
      if (mockState.processUploadChunkImpl) {
        return mockState.processUploadChunkImpl(input);
      }
      const upload = mockState.uploads.find((u) => u.id === input.uploadId)!;
      upload.status = 'completed';
      upload.reservedBytes = 0;
      const file = {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        userId: upload.userId,
        folderId: upload.folderId,
        storageAccountId: upload.storageAccountId,
        providerFileId: 'drv-file-new',
        name: upload.fileName,
        mimeType: upload.mimeType,
        sizeBytes: Number(input.chunkLength),
        createdAt: new Date(),
      };
      return { upload, file, completed: true as const };
    }),
  };
});

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: vi.fn(async () => ({
    download: vi.fn(async (providerFileId: string) => {
      if (mockState.adapterDownloadImpl) {
        return mockState.adapterDownloadImpl(providerFileId);
      }
      return {
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('hello'));
            controller.close();
          },
        }),
        status: 200,
        contentType: 'text/plain',
        contentLength: 5,
      };
    }),
    abortUpload: vi.fn(async () => {
      if (mockState.adapterAbortImpl) {
        return mockState.adapterAbortImpl();
      }
    }),
  })),
}));

import { buildApp } from '../app.js';
import { hashPassword, sha256Hex } from '../lib/crypto.js';
import { RoutingError } from '../services/routing.js';
import { signShareUnlockCookie } from '../services/sharing.js';
import { UploadChunkError } from '../services/uploads.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const FOLDER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_FOLDER_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHARE_ID = '55555555-5555-4555-8555-555555555555';
const UPLOAD_ID = '99999999-9999-4999-8999-999999999999';
const RAW_TOKEN = 'akd_sh_request_test_token';

async function req(
  app: ReturnType<typeof buildApp>,
  opts: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    body?: BodyInit | null;
    payload?: unknown;
  },
) {
  const headers = new Headers(opts.headers);
  if (opts.cookies) {
    headers.set(
      'cookie',
      Object.entries(opts.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
    );
  }
  let body = opts.body;
  if (opts.payload !== undefined) {
    body = JSON.stringify(opts.payload);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  }
  const res = await app.request(opts.url, { method: opts.method, headers, body });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: () => JSON.parse(text),
  };
}

describe('File Drop-Zones & share download limits', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    mockState.sessionUser = {
      userId: OWNER_ID,
      id: OWNER_ID,
      name: 'Owner',
      email: 'owner@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };
    mockState.shares = [];
    mockState.folders = [
      { id: FOLDER_ID, userId: OWNER_ID, parentId: null, name: 'Client Drop', deletedAt: null },
      { id: OTHER_FOLDER_ID, userId: OWNER_ID, parentId: null, name: 'Private Folder', deletedAt: null },
    ];
    mockState.files = [
      {
        id: FILE_ID,
        userId: OWNER_ID,
        folderId: FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-secret-1',
        name: 'existing-secret.pdf',
        mimeType: 'application/pdf',
        extension: 'pdf',
        sizeBytes: 1200,
        checksum: null,
        providerEtag: null,
        providerModifiedAt: null,
        status: 'active',
        createdAt: new Date(),
      },
    ];
    mockState.uploads = [];
    mockState.accounts = [
      {
        id: ACCOUNT_ID,
        userId: OWNER_ID,
        provider: 'google_drive',
        displayName: 'Primary Drive',
        status: 'connected',
        credentialsEncrypted: 'enc',
        rootFolderId: 'root-1',
      },
    ];
    mockState.folderContentQueries = 0;
    mockState.initiateUploadImpl = null;
    mockState.processUploadChunkImpl = null;
    mockState.adapterDownloadImpl = null;
    mockState.adapterAbortImpl = null;
    mockState.recordedActivities = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should block GET /api/public/shares/:token/content and hide folder contents on upload-mode token (Review Focus #3)', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 5_000_000,
      maxTotalBytes: 10_000_000,
      uploadedTotalBytes: 2_000_000,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();

    const metaRes = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}`,
    });
    expect(metaRes.status).toBe(200);
    const meta = metaRes.json().data;
    expect(meta.mode).toBe('upload');
    expect(meta.maxFileSizeBytes).toBe(5_000_000);
    expect(meta.remainingTotalBytes).toBe(8_000_000);
    expect(meta.files).toBeUndefined();
    expect(meta.folders).toBeUndefined();
    expect(mockState.folderContentQueries).toBe(0);

    const contentRes = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content?fileId=${FILE_ID}`,
    });
    expect(contentRes.status).toBe(403);
    expect(contentRes.json().error.code).toBe('FORBIDDEN');
  });

  it('should reject upload-mode creation on a file and return analytics fields on GET /api/shares', async () => {
    const app = buildApp();

    const invalidRes = await req(app, {
      method: 'POST',
      url: '/api/shares',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: { fileId: FILE_ID, mode: 'upload' },
    });
    expect(invalidRes.status).toBe(400);

    const createRes = await req(app, {
      method: 'POST',
      url: '/api/shares',
      cookies: { akd_session: 'session-token' },
      headers: { origin: 'http://localhost:5173' },
      payload: {
        folderId: FOLDER_ID,
        mode: 'upload',
        maxFileSizeBytes: 1024,
        maxTotalBytes: 4096,
      },
    });
    expect(createRes.status).toBe(201);
    expect(createRes.json().data.mode).toBe('upload');
    expect(createRes.json().data.allowDownload).toBe(false);

    const listRes = await req(app, {
      method: 'GET',
      url: '/api/shares',
      cookies: { akd_session: 'session-token' },
    });
    expect(listRes.status).toBe(200);
    const listed = listRes.json().data[0];
    expect(listed).toMatchObject({
      mode: 'upload',
      maxFileSizeBytes: 1024,
      maxTotalBytes: 4096,
      uploadedTotalBytes: 0,
      maxDownloads: null,
      accessCount: 0,
    });
    expect('lastAccessedAt' in listed).toBe(true);
  });

  it('should require password unlock cookie before public request init, chunk, and cancel', async () => {
    const pwHash = await hashPassword('secret1234');
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: pwHash,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 10_000,
      maxTotalBytes: 20_000,
      uploadedTotalBytes: 0,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();

    const noCookieInit = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'a.txt', mimeType: 'text/plain', sizeBytes: 100 },
    });
    expect(noCookieInit.status).toBe(403);
    expect(noCookieInit.json().error.code).toBe('LOCKED');

    const noCookieChunk = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1' },
      body: new Uint8Array(5),
    });
    expect(noCookieChunk.status).toBe(403);
    expect(noCookieChunk.json().error.code).toBe('LOCKED');

    const noCookieCancel = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/cancel/${UPLOAD_ID}`,
    });
    expect(noCookieCancel.status).toBe(403);
    expect(noCookieCancel.json().error.code).toBe('LOCKED');

    const cookieVal = await signShareUnlockCookie(SHARE_ID, pwHash);
    const unlockedInit = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      cookies: { [`akd_share_${SHARE_ID}`]: cookieVal },
      payload: { fileName: 'a.txt', mimeType: 'text/plain', sizeBytes: 100 },
    });
    expect(unlockedInit.status).toBe(201);
    expect(unlockedInit.json().data.uploadId).toBe(UPLOAD_ID);
  });

  it('should reject init when file exceeds maxFileSizeBytes or remaining maxTotalBytes', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 500,
      maxTotalBytes: 800,
      uploadedTotalBytes: 500,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();

    const tooBigFile = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'big.bin', sizeBytes: 501 },
    });
    expect(tooBigFile.status).toBe(413);
    expect(tooBigFile.json().error.code).toBe('FILE_TOO_LARGE');

    const overBudget = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'fits-file-not-budget.bin', sizeBytes: 301 },
    });
    expect(overBudget.status).toBe(409);
    expect(overBudget.json().error.code).toBe('REQUEST_BUDGET_EXCEEDED');
    expect(mockState.shares[0].uploadedTotalBytes).toBe(500);

    const exactFit = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'exact.bin', sizeBytes: 300 },
    });
    expect(exactFit.status).toBe(201);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(800);
  });

  it('should refund reserved uploadedTotalBytes when initiateUpload throws', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 1000,
      maxTotalBytes: 1000,
      uploadedTotalBytes: 200,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });
    mockState.initiateUploadImpl = async () => {
      throw new RoutingError('PROVIDER_UNAVAILABLE', 'Drive down');
    };

    const app = buildApp();
    const res = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'a.bin', sizeBytes: 400 },
    });
    expect(res.status).toBe(503);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(200);
  });

  it('should reject wrong-folder uploads, reject oversized chunks, and refund budget only once on cancel or permanent failure', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 1000,
      maxTotalBytes: 1000,
      uploadedTotalBytes: 500,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });
    mockState.uploads.push({
      id: UPLOAD_ID,
      userId: OWNER_ID,
      folderId: OTHER_FOLDER_ID,
      storageAccountId: ACCOUNT_ID,
      fileName: 'other.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 200,
      uploadedBytes: 0,
      reservedBytes: 200,
      providerUploadId: 'prov-1',
      providerKey: null,
      partsJson: [],
      status: 'queued',
      errorCode: null,
      errorMessage: null,
      fileId: null,
      idempotencyKey: null,
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = buildApp();

    // Wrong folder must be rejected
    const wrongFolderChunk = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1' },
      body: new Uint8Array(10),
    });
    expect(wrongFolderChunk.status).toBe(404);

    // Move upload into the drop-zone folder
    mockState.uploads[0].folderId = FOLDER_ID;
    mockState.uploads[0].expectedSizeBytes = 200;

    // Chunk exceeding declared expectedSizeBytes must be rejected before calling processUploadChunk
    const oversizedChunk = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1', 'content-length': '201' },
      body: new Uint8Array(201),
    });
    expect(oversizedChunk.status).toBe(413);
    expect(oversizedChunk.json().error.code).toBe('FILE_TOO_LARGE');

    // Permanent failure refunds once
    mockState.processUploadChunkImpl = async () => {
      mockState.uploads[0].status = 'failed';
      mockState.uploads[0].reservedBytes = 0;
      throw new UploadChunkError(502, 'PROVIDER_UNAVAILABLE', 'Drive uploadChunk failed (400)');
    };
    const failChunk = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1', 'content-length': '10' },
      body: new Uint8Array(10),
    });
    expect(failChunk.status).toBe(502);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(300);

    // Calling cancel on already-failed upload must NOT double-refund
    const cancelAfterFail = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/cancel/${UPLOAD_ID}`,
    });
    expect(cancelAfterFail.status).toBe(200);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(300);

    // Replaying an oversized PUT /chunk/:uploadId after failure must NOT refund a second time
    const replayOversizedAfterFail = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1', 'content-length': '201' },
      body: new Uint8Array(201),
    });
    expect(replayOversizedAfterFail.status).toBe(413);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(300);

    // Replaying a normal-sized PUT /chunk/:uploadId after failure must NOT refund a second time
    const replayAfterFail = await req(app, {
      method: 'PUT',
      url: `/api/public/requests/${RAW_TOKEN}/chunk/${UPLOAD_ID}`,
      headers: { 'x-chunk-start': '0', 'x-chunk-final': '1', 'content-length': '10' },
      body: new Uint8Array(10),
    });
    expect(replayAfterFail.status).toBe(502);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(300);

    // Fresh queued upload cancelled twice refunds only once
    const upload2Id = '88888888-8888-4888-8888-888888888888';
    mockState.uploads.push({
      ...mockState.uploads[0],
      id: upload2Id,
      status: 'queued',
      expectedSizeBytes: 250,
      reservedBytes: 250,
    });
    const cancel1 = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/cancel/${upload2Id}`,
    });
    expect(cancel1.status).toBe(200);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(50);

    const cancel2 = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/cancel/${upload2Id}`,
    });
    expect(cancel2.status).toBe(200);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(50);
  });

  it('should enforce maxDownloads atomically and return 410 once exhausted without counting previews', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: FILE_ID,
      folderId: null,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: true,
      mode: 'view',
      maxFileSizeBytes: null,
      maxTotalBytes: null,
      uploadedTotalBytes: 0,
      maxDownloads: 2,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();

    // Inline preview must NOT burn maxDownloads
    const previewRes = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content`,
    });
    expect(previewRes.status).toBe(200);
    expect(mockState.shares[0].accessCount).toBe(0);

    // 1st and 2nd downloads succeed
    const dl1 = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content?download=1`,
    });
    expect(dl1.status).toBe(200);
    expect(mockState.shares[0].accessCount).toBe(1);

    const dl2 = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content?download=1`,
    });
    expect(dl2.status).toBe(200);
    expect(mockState.shares[0].accessCount).toBe(2);

    // 3rd download returns 410 GONE
    const dl3 = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content?download=1`,
    });
    expect(dl3.status).toBe(410);
    expect(dl3.json().error.code).toBe('GONE');
    expect(mockState.shares[0].accessCount).toBe(2);
  });

  it('should rate-limit POST /api/public/requests/:token/init to 30 requests per 5 minutes', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('caches', {
      default: {
        match: async (key: Request) => {
          const val = store.get(key.url);
          return val !== undefined ? new Response(val) : undefined;
        },
        put: async (key: Request, res: Response) => {
          store.set(key.url, await res.text());
        },
      },
    });

    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 1000,
      maxTotalBytes: 100_000,
      uploadedTotalBytes: 0,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();
    let lastStatus = 0;
    for (let idx = 0; idx < 31; idx += 1) {
      const res = await req(app, {
        method: 'POST',
        url: `/api/public/requests/${RAW_TOKEN}/init`,
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        payload: { fileName: `f-${idx}.txt`, sizeBytes: 1 },
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it('should ignore ?folderId on upload-mode shares and return zero files/subfolders', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 5_000_000,
      maxTotalBytes: 10_000_000,
      uploadedTotalBytes: 0,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();
    const res = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}?folderId=${OTHER_FOLDER_ID}`,
    });
    expect(res.status).toBe(200);
    const data = res.json().data;
    expect(data.mode).toBe('upload');
    expect(data.files).toBeUndefined();
    expect(data.folders).toBeUndefined();
    expect(mockState.folderContentQueries).toBe(0);
  });

  it('should count non-previewable files against maxDownloads even without ?download=1', async () => {
    const zipFileId = '77777777-7777-4777-8777-777777777777';
    mockState.files.push({
      id: zipFileId,
      userId: OWNER_ID,
      folderId: FOLDER_ID,
      storageAccountId: ACCOUNT_ID,
      providerFileId: 'drv-zip-1',
      name: 'archive.zip',
      mimeType: 'application/zip',
      extension: 'zip',
      sizeBytes: 2048,
      checksum: null,
      providerEtag: null,
      providerModifiedAt: null,
      status: 'active',
      createdAt: new Date(),
    });
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: zipFileId,
      folderId: null,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: true,
      mode: 'view',
      maxFileSizeBytes: null,
      maxTotalBytes: null,
      uploadedTotalBytes: 0,
      maxDownloads: 1,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });

    const app = buildApp();
    const first = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content`,
    });
    expect(first.status).toBe(200);
    expect(mockState.shares[0].accessCount).toBe(1);

    const second = await req(app, {
      method: 'GET',
      url: `/api/public/shares/${RAW_TOKEN}/content`,
    });
    expect(second.status).toBe(410);
    expect(second.json().error.code).toBe('GONE');
    expect(mockState.shares[0].accessCount).toBe(1);
  });

  it('should refund duplicate reservation and return 200 when initiateUpload deduplicates', async () => {
    mockState.shares.push({
      id: SHARE_ID,
      ownerId: OWNER_ID,
      fileId: null,
      folderId: FOLDER_ID,
      tokenHash: await sha256Hex(RAW_TOKEN),
      tokenPrefix: RAW_TOKEN.slice(0, 14),
      passwordHash: null,
      allowDownload: false,
      mode: 'upload',
      maxFileSizeBytes: 1000,
      maxTotalBytes: 1000,
      uploadedTotalBytes: 200,
      maxDownloads: null,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
      createdAt: new Date(),
    });
    mockState.initiateUploadImpl = async () => ({
      upload: {
        id: UPLOAD_ID,
        status: 'queued',
      },
      account: {
        id: ACCOUNT_ID,
        displayName: 'Primary Drive',
        provider: 'google_drive',
      },
      deduplicated: true,
    });

    const app = buildApp();
    const res = await req(app, {
      method: 'POST',
      url: `/api/public/requests/${RAW_TOKEN}/init`,
      payload: { fileName: 'dup.bin', sizeBytes: 300, idempotencyKey: 'same-key' },
    });
    expect(res.status).toBe(200);
    expect(res.json().data.uploadId).toBe(UPLOAD_ID);
    expect(mockState.shares[0].uploadedTotalBytes).toBe(200);
  });
});
