import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SQL } from 'drizzle-orm';
import { resetEnvCacheForTest } from '../config/env.js';
import { sha256Hex } from '../lib/crypto.js';
import {
  MAX_ZIP_FILES,
  MAX_ZIP_TOTAL_BYTES,
  buildZipResponseHeaders,
  crc32Update,
  createZipStoreStream,
  sanitizeZipEntryPath,
} from '../lib/zip-stream.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const dialect = new SQLiteSyncDialect();

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

interface ParsedZipEntry {
  name: string;
  data: Uint8Array;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  lfhFlags: number;
  lfhMethod: number;
  lfhVersion: number;
  cdVersionMadeBy: number;
  cdVersionNeeded: number;
  cdFlags: number;
  cdMethod: number;
  cdCrc32: number;
  cdCompressedSize: number;
  cdUncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipStore(bytes: Uint8Array): {
  entries: ParsedZipEntry[];
  eocdEntries: number;
  cdSize: number;
  cdOffset: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = bytes.byteLength - 22;
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);

  const eocdDisk = view.getUint16(eocdOffset + 4, true);
  const eocdCdDisk = view.getUint16(eocdOffset + 6, true);
  const eocdEntriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const eocdEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const commentLen = view.getUint16(eocdOffset + 20, true);

  expect(eocdDisk).toBe(0);
  expect(eocdCdDisk).toBe(0);
  expect(eocdEntriesOnDisk).toBe(eocdEntries);
  expect(commentLen).toBe(0);
  expect(cdOffset + cdSize).toBe(eocdOffset);

  const entries: ParsedZipEntry[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < eocdEntries; i += 1) {
    expect(view.getUint32(cursor, true)).toBe(0x02014b50);
    const cdVersionMadeBy = view.getUint16(cursor + 4, true);
    const cdVersionNeeded = view.getUint16(cursor + 6, true);
    const cdFlags = view.getUint16(cursor + 8, true);
    const cdMethod = view.getUint16(cursor + 10, true);
    const cdCrc32 = view.getUint32(cursor + 16, true);
    const cdCompressedSize = view.getUint32(cursor + 20, true);
    const cdUncompressedSize = view.getUint32(cursor + 24, true);
    const cdNameLen = view.getUint16(cursor + 28, true);
    const cdExtraLen = view.getUint16(cursor + 30, true);
    const cdCommentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const cdName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + cdNameLen));
    cursor += 46 + cdNameLen + cdExtraLen + cdCommentLen;

    // Validate LFH at localHeaderOffset
    expect(view.getUint32(localHeaderOffset, true)).toBe(0x04034b50);
    const lfhVersion = view.getUint16(localHeaderOffset + 4, true);
    const lfhFlags = view.getUint16(localHeaderOffset + 6, true);
    const lfhMethod = view.getUint16(localHeaderOffset + 8, true);
    expect(view.getUint32(localHeaderOffset + 14, true)).toBe(0);
    expect(view.getUint32(localHeaderOffset + 18, true)).toBe(0);
    expect(view.getUint32(localHeaderOffset + 22, true)).toBe(0);
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const lfhName = decoder.decode(
      bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen),
    );
    expect(lfhName).toBe(cdName);

    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + cdUncompressedSize;
    const data = bytes.subarray(dataStart, dataEnd);

    // Validate Data Descriptor immediately after payload
    expect(view.getUint32(dataEnd, true)).toBe(0x08074b50);
    const ddCrc32 = view.getUint32(dataEnd + 4, true);
    const ddCompressedSize = view.getUint32(dataEnd + 8, true);
    const ddUncompressedSize = view.getUint32(dataEnd + 12, true);

    entries.push({
      name: cdName,
      data,
      crc32: ddCrc32,
      compressedSize: ddCompressedSize,
      uncompressedSize: ddUncompressedSize,
      lfhFlags,
      lfhMethod,
      lfhVersion,
      cdVersionMadeBy,
      cdVersionNeeded,
      cdFlags,
      cdMethod,
      cdCrc32,
      cdCompressedSize,
      cdUncompressedSize,
      localHeaderOffset,
    });
  }
  expect(cursor).toBe(eocdOffset);

  return { entries, eocdEntries, cdSize, cdOffset };
}

// ---------------------------------------------------------------------------
// Mocked DB + provider state for route tests
// ---------------------------------------------------------------------------

interface MockFolderRow {
  id: string;
  userId: string;
  parentId: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  deletedAt: Date | null;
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
  status: 'active' | 'trashed' | 'missing' | 'conflict';
  createdAt: Date;
  updatedAt: Date;
}

interface MockAccountRow {
  id: string;
  userId: string;
  provider: 'google_drive';
  displayName: string;
  status: 'connected' | 'disconnected' | 'auth_expired' | 'error' | 'disabled' | 'syncing';
}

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
  maxDownloads: number | null;
  accessCount: number;
  lastAccessedAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
}

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOT_FOLDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUB_FOLDER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DELETED_FOLDER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FILE_1_ID = '10000000-0000-4000-8000-000000000001';
const FILE_2_ID = '10000000-0000-4000-8000-000000000002';

const mockState = vi.hoisted(() => ({
  sessionUser: {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Alice',
    email: 'alice@example.com',
    role: 'user' as const,
    driveAccessStatus: 'approved' as const,
    driveAccessEmail: null as string | null,
    driveAccessRequestedAt: null as Date | null,
    driveAccessReviewedAt: null as Date | null,
    routingPolicy: 'most_available' as const,
    minFreeReserveBytes: 0,
    emailVerifiedAt: new Date(),
  } as Record<string, unknown> | null,
  folders: [] as MockFolderRow[],
  files: [] as MockFileRow[],
  accounts: [] as MockAccountRow[],
  shares: [] as MockShareRow[],
  permissions: [] as Array<Record<string, unknown>>,
  downloadPayloads: new Map<string, Uint8Array>(),
  downloadCalls: [] as string[],
  downloadErrors: new Map<string, Error>(),
  inParamCounts: [] as number[],
}));

let nextUuidCounter = 1;
function makeUuid(): string {
  const hex = String(nextUuidCounter++).padStart(12, '0');
  return `90000000-0000-4000-8000-${hex}`;
}

function getTableName(table: unknown): string {
  const symbols = Object.getOwnPropertySymbols(table as object);
  for (const sym of symbols) {
    if (String(sym) === 'Symbol(drizzle:Name)') {
      return (table as Record<symbol, string>)[sym];
    }
  }
  return '';
}

function matchSimpleWhere(
  row: Record<string, unknown>,
  whereSql: string,
  params: unknown[],
): boolean {
  const unwrapped = whereSql.trim().replace(/^\((.*)\)$/s, '$1');
  if (!unwrapped) return true;

  // Handle OR clause used by consumeShareDownload:
  // ("shares"."max_downloads" is null or "shares"."access_count" < "shares"."max_downloads")
  const normalized = unwrapped.replace(
    /\("shares"\."max_downloads"\s+is\s+null\s+or\s+"shares"\."access_count"\s*<\s*"shares"\."max_downloads"\)/i,
    '__SHARE_LIMIT_OK__',
  );

  const clauses = normalized.split(/\s+and\s+/i);
  let paramIdx = 0;

  const colMap: Record<string, string> = {
    id: 'id',
    user_id: 'userId',
    owner_id: 'ownerId',
    parent_id: 'parentId',
    folder_id: 'folderId',
    file_id: 'fileId',
    storage_account_id: 'storageAccountId',
    token_hash: 'tokenHash',
    status: 'status',
    name: 'name',
    deleted_at: 'deletedAt',
    is_active: 'isActive',
    grantee_user_id: 'granteeUserId',
  };

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    if (clause === '__SHARE_LIMIT_OK__') {
      const maxD = row.maxDownloads as number | null;
      const count = row.accessCount as number;
      if (maxD !== null && !(count < maxD)) return false;
      continue;
    }

    const isNullMatch = clause.match(/"([^"]+)"\s+is\s+null$/i);
    if (isNullMatch) {
      const key = colMap[isNullMatch[1]] ?? isNullMatch[1];
      if (row[key] !== null && row[key] !== undefined) return false;
      continue;
    }
    const isNotNullMatch = clause.match(/"([^"]+)"\s+is\s+not\s+null$/i);
    if (isNotNullMatch) {
      const key = colMap[isNotNullMatch[1]] ?? isNotNullMatch[1];
      if (row[key] === null || row[key] === undefined) return false;
      continue;
    }
    const inMatch = clause.match(/"([^"]+)"\s+in\s*\(([^)]*)\)$/i);
    if (inMatch) {
      const key = colMap[inMatch[1]] ?? inMatch[1];
      const count = inMatch[2].split(',').filter((p) => p.trim() === '?').length;
      const values = params.slice(paramIdx, paramIdx + count);
      paramIdx += count;
      if (!values.includes(row[key])) return false;
      continue;
    }
    const eqMatch = clause.match(/"([^"]+)"\s*=\s*\?$/i);
    if (eqMatch) {
      const key = colMap[eqMatch[1]] ?? eqMatch[1];
      const expected = params[paramIdx++];
      if (key === 'isActive') {
        const expectedBool = expected === true || expected === 1;
        if (Boolean(row[key]) !== expectedBool) return false;
      } else if (row[key] !== expected) {
        return false;
      }
      continue;
    }
    throw new Error(`Unsupported WHERE clause in zip-stream test mock: ${clause}`);
  }
  return true;
}

function getRowsForTable(tableName: string): Array<Record<string, unknown>> {
  switch (tableName) {
    case 'folders':
      return mockState.folders as unknown as Array<Record<string, unknown>>;
    case 'files':
      return mockState.files as unknown as Array<Record<string, unknown>>;
    case 'storage_accounts':
      return mockState.accounts as unknown as Array<Record<string, unknown>>;
    case 'shares':
      return mockState.shares as unknown as Array<Record<string, unknown>>;
    case 'permissions':
      return mockState.permissions;
    default:
      return [];
  }
}

function createMockDb() {
  return {
    select: vi.fn((shape?: Record<string, unknown>) => {
      let tableName = '';
      let whereSql = '';
      let params: unknown[] = [];
      let limitArg: number | undefined;

      const execute = () => {
        const rows = getRowsForTable(tableName).filter((row) =>
          whereSql ? matchSimpleWhere(row, whereSql, params) : true,
        );
        const projected = shape
          ? rows.map((row) => {
              const out: Record<string, unknown> = {};
              for (const k of Object.keys(shape)) {
                out[k] = row[k];
              }
              return out;
            })
          : rows;
        return typeof limitArg === 'number' ? projected.slice(0, limitArg) : projected;
      };

      const chain: Record<string, unknown> = {
        from: vi.fn((table: unknown) => {
          tableName = getTableName(table);
          return chain;
        }),
        where: vi.fn((expr: SQL) => {
          const compiled = dialect.sqlToQuery(expr);
          whereSql = compiled.sql;
          params = compiled.params;
          const inMatches = compiled.sql.match(/"[^"]+"\s+in\s*\(([^)]*)\)/gi) ?? [];
          for (const m of inMatches) {
            const count = (m.match(/\?/g) ?? []).length;
            mockState.inParamCounts.push(count);
          }
          return chain;
        }),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(async (n: number) => {
          limitArg = n;
          return execute();
        }),
        then: (resolve: (v: unknown[]) => void, reject?: (e: unknown) => void) =>
          Promise.resolve(execute()).then(resolve, reject),
      };
      return chain;
    }),
    insert: vi.fn((table: unknown) => {
      const tableName = getTableName(table);
      return {
        values: vi.fn((vals: Record<string, unknown>) => {
          const now = new Date();
          const row: Record<string, unknown> = {
            id: makeUuid(),
            color: null,
            icon: null,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            ...vals,
          };
          if (tableName === 'folders') {
            mockState.folders.push(row as unknown as MockFolderRow);
          }
          return {
            returning: vi.fn(async () => [row]),
            then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
              Promise.resolve([row]).then(resolve, reject),
          };
        }),
      };
    }),
    update: vi.fn((table: unknown) => {
      const tableName = getTableName(table);
      return {
        set: vi.fn((patch: Record<string, unknown>) => ({
          where: vi.fn((expr: SQL) => {
            const compiled = dialect.sqlToQuery(expr);
            const updated: Array<Record<string, unknown>> = [];
            for (const row of getRowsForTable(tableName)) {
              if (!matchSimpleWhere(row, compiled.sql, compiled.params)) continue;
              if (tableName === 'shares' && 'accessCount' in patch) {
                const rawVal = patch.accessCount;
                const exprSql =
                  rawVal && typeof rawVal === 'object'
                    ? dialect.sqlToQuery(rawVal as SQL).sql
                    : '';
                if (/max\s*\(\s*0/i.test(exprSql)) {
                  row.accessCount = Math.max(0, Number(row.accessCount) - 1);
                } else {
                  row.accessCount = Number(row.accessCount) + 1;
                }
              }
              if ('lastAccessedAt' in patch) {
                row.lastAccessedAt = patch.lastAccessedAt;
              }
              updated.push(row);
            }
            return {
              returning: vi.fn(async () => updated),
              then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
                Promise.resolve(updated).then(resolve, reject),
            };
          }),
        })),
      };
    }),
  };
}

vi.mock('../db/index.js', () => ({
  getDb: vi.fn(() => createMockDb()),
}));

vi.mock('../middleware/auth.js', () => ({
  requireSession: vi.fn(async (c, next) => {
    if (!mockState.sessionUser) {
      return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Login required' } }, 401);
    }
    c.set('authUser', mockState.sessionUser);
    await next();
  }),
}));

vi.mock('../lib/rate-limit.js', () => ({
  rateLimit: vi.fn(() => async (_c: unknown, next: () => Promise<void>) => {
    await next();
  }),
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: vi.fn(async () => ({
    download: vi.fn(async (providerFileId: string) => {
      mockState.downloadCalls.push(providerFileId);
      const injectedErr = mockState.downloadErrors.get(providerFileId);
      if (injectedErr) {
        throw injectedErr;
      }
      const data = mockState.downloadPayloads.get(providerFileId) ?? encoder.encode(`data:${providerFileId}`);
      return {
        status: 200,
        stream: streamFromChunks([data]),
        contentLength: data.byteLength,
      };
    }),
  })),
}));

import { registerFileRoutes } from '../routes/files.js';
import { registerSharesRoutes } from '../routes/shares.js';
import type { HonoAppEnv } from '../types/hono.js';

function createApp() {
  const app = new Hono<HonoAppEnv>();
  registerFileRoutes(app);
  registerSharesRoutes(app);
  return app;
}

describe('ZIP store streaming & ensure-path', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.NODE_ENV = 'test';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    nextUuidCounter = 1;
    mockState.sessionUser = {
      id: USER_ID,
      name: 'Alice',
      email: 'alice@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: null,
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: null,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: new Date(),
    };
    const now = new Date();
    mockState.accounts = [
      {
        id: ACCOUNT_ID,
        userId: USER_ID,
        provider: 'google_drive',
        displayName: 'Primary Drive',
        status: 'connected',
      },
    ];
    mockState.folders = [
      {
        id: ROOT_FOLDER_ID,
        userId: USER_ID,
        parentId: null,
        name: 'Project Docs',
        color: null,
        icon: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: SUB_FOLDER_ID,
        userId: USER_ID,
        parentId: ROOT_FOLDER_ID,
        name: 'Specs',
        color: null,
        icon: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: DELETED_FOLDER_ID,
        userId: USER_ID,
        parentId: null,
        name: 'Old',
        color: null,
        icon: null,
        deletedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ];
    mockState.files = [
      {
        id: FILE_1_ID,
        userId: USER_ID,
        folderId: ROOT_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-1',
        name: 'readme.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 11,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: FILE_2_ID,
        userId: USER_ID,
        folderId: SUB_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-2',
        name: 'notes.md',
        mimeType: 'text/markdown',
        extension: 'md',
        sizeBytes: 12,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    ];
    mockState.shares = [];
    mockState.permissions = [];
    mockState.downloadPayloads = new Map([
      ['drv-1', encoder.encode('hello world')],
      ['drv-2', encoder.encode('# spec notes')],
    ]);
    mockState.downloadCalls = [];
    mockState.downloadErrors = new Map();
    mockState.inParamCounts = [];
  });

  it('should compute standard IEEE 802.3 CRC-32 across single and multiple chunks', () => {
    expect(crc32Update(0, new Uint8Array(0))).toBe(0);
    expect(crc32Update(0, encoder.encode('123456789'))).toBe(0xcbf43926);

    const part1 = crc32Update(0, encoder.encode('1234'));
    const part2 = crc32Update(part1, encoder.encode('56789'));
    expect(part2).toBe(0xcbf43926);
  });

  it('should emit valid ZIP STORE headers, CRC-32, Central Directory, and EOCD for multi-file stream', async () => {
    const fileAData = encoder.encode('123456789');
    const fileBChunk1 = encoder.encode('hello ');
    const fileBChunk2 = encoder.encode('AkaiDrive ZIP 🌍');
    const fileBData = new Uint8Array(fileBChunk1.byteLength + fileBChunk2.byteLength);
    fileBData.set(fileBChunk1, 0);
    fileBData.set(fileBChunk2, fileBChunk1.byteLength);

    const zipBytes = await collectStream(
      createZipStoreStream([
        { path: 'docs/check.txt', openStream: async () => streamFromChunks([fileAData]) },
        { path: 'docs/résumé.txt', openStream: async () => streamFromChunks([fileBChunk1, fileBChunk2]) },
        { path: 'empty.bin', openStream: async () => streamFromChunks([]) },
      ]),
    );

    const parsed = parseZipStore(zipBytes);
    expect(parsed.eocdEntries).toBe(3);
    expect(parsed.entries).toHaveLength(3);

    for (const entry of parsed.entries) {
      expect(entry.lfhVersion).toBe(20);
      expect(entry.cdVersionMadeBy).toBe(20);
      expect(entry.cdVersionNeeded).toBe(20);
      expect(entry.lfhFlags).toBe(0x0808);
      expect(entry.cdFlags).toBe(0x0808);
      expect(entry.lfhMethod).toBe(0);
      expect(entry.cdMethod).toBe(0);
      expect(entry.crc32).toBe(entry.cdCrc32);
      expect(entry.compressedSize).toBe(entry.uncompressedSize);
      expect(entry.cdCompressedSize).toBe(entry.cdUncompressedSize);
      expect(entry.uncompressedSize).toBe(entry.data.byteLength);
    }

    expect(parsed.entries[0].name).toBe('docs/check.txt');
    expect(parsed.entries[0].data).toEqual(fileAData);
    expect(parsed.entries[0].crc32).toBe(0xcbf43926);

    expect(parsed.entries[1].name).toBe('docs/résumé.txt');
    expect(parsed.entries[1].data).toEqual(fileBData);
    expect(parsed.entries[1].crc32).toBe(crc32Update(0, fileBData));

    expect(parsed.entries[2].name).toBe('empty.bin');
    expect(parsed.entries[2].data.byteLength).toBe(0);
    expect(parsed.entries[2].crc32).toBe(0);
  });

  it('should emit a valid empty archive when entry list is empty', async () => {
    const zipBytes = await collectStream(createZipStoreStream([]));
    expect(zipBytes.byteLength).toBe(22);
    const parsed = parseZipStore(zipBytes);
    expect(parsed.eocdEntries).toBe(0);
    expect(parsed.entries).toEqual([]);
  });

  it('should deduplicate colliding entry paths inside a ZIP archive', async () => {
    const zipBytes = await collectStream(
      createZipStoreStream([
        { path: 'docs/a.txt', openStream: async () => streamFromChunks([encoder.encode('1')]) },
        { path: 'docs/a.txt', openStream: async () => streamFromChunks([encoder.encode('2')]) },
        { path: 'docs/A.txt', openStream: async () => streamFromChunks([encoder.encode('3')]) },
        { path: 'README', openStream: async () => streamFromChunks([encoder.encode('4')]) },
        { path: 'README', openStream: async () => streamFromChunks([encoder.encode('5')]) },
      ]),
    );
    const parsed = parseZipStore(zipBytes);
    expect(parsed.entries.map((e) => e.name)).toEqual([
      'docs/a.txt',
      'docs/a (1).txt',
      'docs/A (2).txt',
      'README',
      'README (1)',
    ]);
    expect(parsed.entries.map((e) => decoder.decode(e.data))).toEqual(['1', '2', '3', '4', '5']);
  });

  it('should error the stream instead of emitting a truncated archive when openStream fails', async () => {
    const stream = createZipStoreStream([
      { path: 'ok.txt', openStream: async () => streamFromChunks([encoder.encode('ok')]) },
      {
        path: 'boom.txt',
        openStream: async () => {
          throw new Error('Upstream Drive failure');
        },
      },
    ]);

    await expect(collectStream(stream)).rejects.toThrow('Upstream Drive failure');
  });

  it('should sanitize path traversal segments (Review Focus #5)', () => {
    expect(sanitizeZipEntryPath('/docs\\a.txt')).toBe('docs/a.txt');
    expect(sanitizeZipEntryPath('///My Folder/sub\\file name.pdf')).toBe('My Folder/sub/file name.pdf');

    expect(() => sanitizeZipEntryPath('../secret.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('docs/../../secret.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('.')).toThrow();
    expect(() => sanitizeZipEntryPath('./a.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('docs/./a.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('')).toThrow();
    expect(() => sanitizeZipEntryPath('/')).toThrow();
    expect(() => sanitizeZipEntryPath('docs//a.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('docs/')).toThrow();
    expect(() => sanitizeZipEntryPath('docs/a\0.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('docs/a\nb.txt')).toThrow();
    expect(() => sanitizeZipEntryPath('C:/Windows/win.ini')).toThrow();
    expect(() => sanitizeZipEntryPath('d:\\secret.txt')).toThrow();
  });

  it('should reject ensure-path containing .. or absolute segments and deduplicate overlapping prefixes', async () => {
    const app = createApp();

    const badPaths = [
      '../outside',
      'a/../b',
      './here',
      '/absolute/path',
      '\\absolute\\path',
      'C:/Windows/System32',
      ' C:/Windows/System32',
      'docs//empty',
      'docs/',
      'docs/bad\0name',
      '',
    ];
    for (const badPath of badPaths) {
      const res = await app.request('/api/folders/ensure-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: [badPath] }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { success: boolean; error: { code: string } };
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    }

    // Deleted baseFolderId returns 404
    const deletedBaseRes = await app.request('/api/folders/ensure-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseFolderId: DELETED_FOLDER_ID, paths: ['a'] }),
    });
    expect(deletedBaseRes.status).toBe(404);

    // Non-owned baseFolderId returns 404
    const foreignFolderId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    mockState.folders.push({
      id: foreignFolderId,
      userId: OTHER_USER_ID,
      parentId: null,
      name: 'Foreign',
      color: null,
      icon: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const foreignBaseRes = await app.request('/api/folders/ensure-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseFolderId: foreignFolderId, paths: ['a'] }),
    });
    expect(foreignBaseRes.status).toBe(404);

    // Valid overlapping prefixes + reusing existing 'Specs' folder under ROOT_FOLDER_ID
    const initialCount = mockState.folders.length;
    const okRes = await app.request('/api/folders/ensure-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseFolderId: ROOT_FOLDER_ID,
        paths: ['Specs', 'Specs/2026', 'Specs/2026/Q1', 'Assets/Images', 'Assets/Videos'],
      }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      success: boolean;
      data: { pathToFolderId: Record<string, string> };
    };
    expect(okBody.success).toBe(true);
    expect(okBody.data.pathToFolderId['Specs']).toBe(SUB_FOLDER_ID);
    // Created only: 2026, Q1, Assets, Images, Videos = 5 new folders (reused Specs, deduplicated Specs/2026 and Assets)
    expect(mockState.folders.length - initialCount).toBe(5);
    expect(okBody.data.pathToFolderId['Specs/2026']).toBeTruthy();
    expect(okBody.data.pathToFolderId['Specs/2026/Q1']).toBeTruthy();
    expect(okBody.data.pathToFolderId['Assets/Images']).toBeTruthy();
    expect(okBody.data.pathToFolderId['Assets/Videos']).toBeTruthy();
  });

  it('should stream recursive folder ZIP on GET /api/folders/:id/download and enforce 413 limits before streaming', async () => {
    const app = createApp();
    const res = await app.request(`/api/folders/${ROOT_FOLDER_ID}/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('attachment;');
    expect(res.headers.get('content-disposition')).toContain('.zip');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const zipBytes = new Uint8Array(await res.arrayBuffer());
    const parsed = parseZipStore(zipBytes);
    expect(parsed.entries.map((e) => e.name).sort()).toEqual(['Specs/notes.md', 'readme.txt']);
    expect(mockState.downloadCalls).toHaveLength(2);

    // Enforce MAX_ZIP_TOTAL_BYTES -> 413 before opening any stream
    mockState.downloadCalls = [];
    mockState.files[0].sizeBytes = MAX_ZIP_TOTAL_BYTES + 1;
    const tooBigRes = await app.request(`/api/folders/${ROOT_FOLDER_ID}/download`);
    expect(tooBigRes.status).toBe(413);
    expect(mockState.downloadCalls).toHaveLength(0);

    // Enforce MAX_ZIP_FILES -> 413 before opening any stream
    mockState.files[0].sizeBytes = 10;
    for (let i = 0; i < MAX_ZIP_FILES; i += 1) {
      mockState.files.push({
        id: makeUuid(),
        userId: USER_ID,
        folderId: ROOT_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: `drv-extra-${i}`,
        name: `f${i}.txt`,
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 1,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    const tooManyRes = await app.request(`/api/folders/${ROOT_FOLDER_ID}/download`);
    expect(tooManyRes.status).toBe(413);
    expect(mockState.downloadCalls).toHaveLength(0);
  });

  it('should stream selected files on POST /api/files/download-zip and enforce 413 limits', async () => {
    const app = createApp();
    const res = await app.request('/api/files/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_1_ID, FILE_2_ID] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const parsed = parseZipStore(new Uint8Array(await res.arrayBuffer()));
    expect(parsed.entries.map((e) => e.name).sort()).toEqual(['notes.md', 'readme.txt']);

    // Exceeding MAX_ZIP_FILES returns 413 before opening any stream
    mockState.downloadCalls = [];
    const manyIds = Array.from({ length: MAX_ZIP_FILES + 1 }, () => makeUuid());
    const tooManyRes = await app.request('/api/files/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: manyIds }),
    });
    expect(tooManyRes.status).toBe(413);
    expect(mockState.downloadCalls).toHaveLength(0);
  });

  it('should enforce public share ZIP rules (upload mode, allowDownload, password, single-file, maxDownloads)', async () => {
    const app = createApp();

    const makeShare = async (rawToken: string, overrides: Partial<MockShareRow>) => {
      mockState.shares.push({
        id: makeUuid(),
        ownerId: USER_ID,
        fileId: null,
        folderId: ROOT_FOLDER_ID,
        tokenHash: await sha256Hex(rawToken),
        tokenPrefix: rawToken.slice(0, 14),
        passwordHash: null,
        allowDownload: true,
        mode: 'view',
        maxDownloads: null,
        accessCount: 0,
        lastAccessedAt: null,
        expiresAt: null,
        isActive: true,
        ...overrides,
      });
    };

    await makeShare('tok_upload', { mode: 'upload', allowDownload: false });
    await makeShare('tok_nodownload', { mode: 'view', allowDownload: false });
    await makeShare('tok_locked', { mode: 'view', allowDownload: true, passwordHash: 'salt:hash' });
    await makeShare('tok_file', { fileId: FILE_1_ID, folderId: null, mode: 'view', allowDownload: true });
    await makeShare('tok_limited', { mode: 'view', allowDownload: true, maxDownloads: 1 });

    expect((await app.request('/api/public/shares/tok_upload/download-zip')).status).toBe(403);
    expect((await app.request('/api/public/shares/tok_nodownload/download-zip')).status).toBe(403);
    expect((await app.request('/api/public/shares/tok_locked/download-zip')).status).toBe(403);
    expect((await app.request('/api/public/shares/tok_file/download-zip')).status).toBe(400);

    // Limited folder share: first succeeds, second returns 410
    const first = await app.request('/api/public/shares/tok_limited/download-zip');
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('application/zip');
    const parsed = parseZipStore(new Uint8Array(await first.arrayBuffer()));
    expect(parsed.entries.map((e) => e.name).sort()).toEqual(['Specs/notes.md', 'readme.txt']);

    const second = await app.request('/api/public/shares/tok_limited/download-zip');
    expect(second.status).toBe(410);

    // Oversized folder share returns 413 without consuming maxDownloads or opening provider streams
    await makeShare('tok_oversized', { mode: 'view', allowDownload: true, maxDownloads: 1 });
    const oversizedShare = mockState.shares[mockState.shares.length - 1];
    mockState.downloadCalls = [];
    mockState.files[0].sizeBytes = MAX_ZIP_TOTAL_BYTES + 1;
    const oversizedRes = await app.request('/api/public/shares/tok_oversized/download-zip');
    expect(oversizedRes.status).toBe(413);
    expect(oversizedShare.accessCount).toBe(0);
    expect(mockState.downloadCalls).toHaveLength(0);
  });

  it('should handle non-ASCII archive names in buildZipResponseHeaders without throwing', () => {
    const headers = buildZipResponseHeaders('日本語-Photos');
    expect(headers.get('content-type')).toBe('application/zip');
    const disp = headers.get('content-disposition') ?? '';
    expect(disp).toContain('filename="___-Photos.zip"');
    expect(disp).toContain(`filename*=UTF-8''${encodeURIComponent('日本語-Photos.zip')}`);
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('cache-control')).toBe('no-store');
  });

  it('should chunk D1 IN clauses to <= 60 parameters for 150 files and 120 folders', async () => {
    const app = createApp();

    // 150 selected files via POST /api/files/download-zip
    const bulkFileIds: string[] = [];
    for (let i = 0; i < 150; i += 1) {
      const id = makeUuid();
      bulkFileIds.push(id);
      mockState.files.push({
        id,
        userId: USER_ID,
        folderId: ROOT_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: `drv-bulk-${i}`,
        name: `bulk-${i}.txt`,
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 4,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    mockState.inParamCounts = [];
    const bulkRes = await app.request('/api/files/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: bulkFileIds }),
    });
    expect(bulkRes.status).toBe(200);
    const parsedBulk = parseZipStore(new Uint8Array(await bulkRes.arrayBuffer()));
    expect(parsedBulk.entries).toHaveLength(150);
    expect(mockState.inParamCounts.length).toBeGreaterThanOrEqual(3);
    for (const count of mockState.inParamCounts) {
      expect(count).toBeLessThanOrEqual(60);
    }

    // 120 nested/sibling folders via GET /api/folders/:id/download
    const treeRootId = makeUuid();
    mockState.folders.push({
      id: treeRootId,
      userId: USER_ID,
      parentId: null,
      name: 'ManyFolders',
      color: null,
      icon: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    let parentId = treeRootId;
    for (let i = 0; i < 120; i += 1) {
      const fid = makeUuid();
      // Mix siblings and nesting
      const nextParent = i % 3 === 0 ? treeRootId : parentId;
      mockState.folders.push({
        id: fid,
        userId: USER_ID,
        parentId: nextParent,
        name: `sub-${i}`,
        color: null,
        icon: null,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      parentId = fid;
    }
    mockState.files.push({
      id: makeUuid(),
      userId: USER_ID,
      folderId: parentId,
      storageAccountId: ACCOUNT_ID,
      providerFileId: 'drv-deep',
      name: 'deep.txt',
      mimeType: 'text/plain',
      extension: 'txt',
      sizeBytes: 4,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    mockState.inParamCounts = [];
    const folderRes = await app.request(`/api/folders/${treeRootId}/download`);
    expect(folderRes.status).toBe(200);
    const parsedFolder = parseZipStore(new Uint8Array(await folderRes.arrayBuffer()));
    expect(parsedFolder.entries).toHaveLength(1);
    expect(mockState.inParamCounts.length).toBeGreaterThanOrEqual(3);
    for (const count of mockState.inParamCounts) {
      expect(count).toBeLessThanOrEqual(60);
    }

    // Over 1000 fileIds rejected with 400 VALIDATION_ERROR
    const hugeIds = Array.from({ length: 1001 }, () => makeUuid());
    const hugeRes = await app.request('/api/files/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: hugeIds }),
    });
    expect(hugeRes.status).toBe(400);
  });

  it('should refund public share maxDownloads when the first entry openStream fails', async () => {
    const app = createApp();
    const shareId = makeUuid();
    mockState.shares.push({
      id: shareId,
      ownerId: USER_ID,
      fileId: null,
      folderId: ROOT_FOLDER_ID,
      tokenHash: await sha256Hex('tok_refund'),
      tokenPrefix: 'tok_refund',
      passwordHash: null,
      allowDownload: true,
      mode: 'view',
      maxDownloads: 1,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: null,
      isActive: true,
    });
    const shareRow = mockState.shares[0];

    mockState.downloadErrors.set('drv-1', new Error('Drive temporarily unavailable'));
    const res = await app.request('/api/public/shares/tok_refund/download-zip');
    expect(res.status).toBe(200);
    await expect(collectStream(res.body!)).rejects.toThrow('Drive temporarily unavailable');
    expect(shareRow.accessCount).toBe(0);
  });
});
