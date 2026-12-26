import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { sql, type SQL } from 'drizzle-orm';
import type { ApiKeyScope } from '@akaidrive/shared';
import { resetEnvCacheForTest, scheduleBackground } from '../config/env.js';
import {
  apiKeys as apiKeysTable,
  files as filesTable,
  folders as foldersTable,
  passwordResetTokens as passwordResetTokensTable,
  sessions as sessionsTable,
  storageAccounts as accountsTable,
  uploads as uploadsTable,
  users as usersTable,
} from '../db/schema.js';
import { sha256Hex } from '../lib/crypto.js';

interface MockUserRow {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  driveAccessStatus: 'none' | 'pending' | 'approved' | 'rejected';
  driveAccessEmail: string | null;
  driveAccessRequestedAt: Date | null;
  driveAccessReviewedAt: Date | null;
  routingPolicy: 'most_available' | 'round_robin' | 'priority';
  minFreeReserveBytes: number;
  emailVerifiedAt: Date | null;
}

interface MockSessionRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

interface MockApiKeyRow {
  id: string;
  userId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopesJson: ApiKeyScope[] | undefined;
  scopedFolderId: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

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
  checksum: string | null;
  status: 'active' | 'trashed' | 'missing' | 'conflict';
  originalFolderId: string | null;
  deletedAt: Date | null;
  purgeAfterAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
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
  fileId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockAccountRow {
  id: string;
  userId: string;
  provider: 'google_drive';
  displayName: string;
  status: 'connected' | 'disconnected' | 'auth_expired' | 'error' | 'disabled' | 'syncing';
  credentialsEncrypted: string;
}

const mockState = vi.hoisted(() => ({
  users: [] as MockUserRow[],
  sessions: [] as MockSessionRow[],
  apiKeys: [] as MockApiKeyRow[],
  folders: [] as MockFolderRow[],
  files: [] as MockFileRow[],
  uploads: [] as MockUploadRow[],
  accounts: [] as MockAccountRow[],
  passwordResetTokens: [] as Array<Record<string, unknown>>,
  dbOps: [] as Array<{ op: 'update' | 'delete'; table: string }>,
  compiledWheres: [] as Array<{ sql: string; params: unknown[] }>,
  onRunScheduledSyncs: null as null | (() => Promise<void>),
  initiateUploadCalls: [] as Array<Record<string, unknown>>,
  processUploadStreamCalls: [] as Array<{ uploadId: string; userId: string }>,
  processUploadChunkCalls: [] as Array<Record<string, unknown>>,
  adapterSetTrashedCalls: [] as Array<{ providerFileId: string; trashed: boolean }>,
  adapterDownloadImpl: null as null | ((providerFileId: string) => Promise<unknown>),
  adapterSetTrashedImpl: null as null | ((providerFileId: string, trashed: boolean) => Promise<void>),
  recordedActivities: [] as Array<Record<string, unknown>>,
}));

const dialect = new SQLiteSyncDialect();

function compileQuery(arg: unknown): { sql: string; params: unknown[] } {
  if (!arg) return { sql: '', params: [] };
  const compiled = dialect.sqlToQuery(arg as SQL);
  mockState.compiledWheres.push({ sql: compiled.sql, params: compiled.params });
  return { sql: compiled.sql, params: compiled.params };
}

function splitTopLevelAnd(sqlStr: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sqlStr.length; i += 1) {
    const ch = sqlStr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && sqlStr.slice(i, i + 5).toLowerCase() === ' and ') {
      result.push(sqlStr.slice(start, i).trim());
      start = i + 5;
      i += 4;
    }
  }
  result.push(sqlStr.slice(start).trim());
  return result.filter(Boolean);
}

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelOr(sqlStr: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sqlStr.length; i += 1) {
    const ch = sqlStr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && sqlStr.slice(i, i + 4).toLowerCase() === ' or ') {
      result.push(sqlStr.slice(start, i).trim());
      start = i + 4;
      i += 3;
    }
  }
  result.push(sqlStr.slice(start).trim());
  return result.filter(Boolean);
}

function countPlaceholders(fragment: string): number {
  return (fragment.match(/\?/g) ?? []).length;
}

function camelFromSnake(name: string): string {
  return name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function evalPredicate(row: Record<string, unknown>, rawExpr: string, params: unknown[], offset: { i: number }): boolean {
  const expr = stripOuterParens(rawExpr);
  if (!expr) return true;

  const orParts = splitTopLevelOr(expr);
  if (orParts.length > 1) {
    return orParts.reduce((acc, part) => {
      const matched = evalPredicate(row, part, params, offset);
      return acc || matched;
    }, false);
  }

  const andParts = splitTopLevelAnd(expr);
  if (andParts.length > 1) {
    return andParts.reduce((acc, part) => {
      const matched = evalPredicate(row, part, params, offset);
      return acc && matched;
    }, true);
  }

  const isNullMatch = expr.match(/^(?:"[^"]+"\.)?"([^"]+)"\s+is\s+null$/i);
  if (isNullMatch) {
    const key = camelFromSnake(isNullMatch[1]);
    return row[key] === null || row[key] === undefined;
  }

  const isNotNullMatch = expr.match(/^(?:"[^"]+"\.)?"([^"]+)"\s+is\s+not\s+null$/i);
  if (isNotNullMatch) {
    const key = camelFromSnake(isNotNullMatch[1]);
    return row[key] !== null && row[key] !== undefined;
  }

  const subInMatch = expr.match(
    /^(?:"[^"]+"\.)?"([^"]+)"\s+in\s*\(\s*select\s+"id"\s+from\s+"folders"\s+where\s+([\s\S]+)\)$/i,
  );
  if (subInMatch) {
    const key = camelFromSnake(subInMatch[1]);
    const subWhere = subInMatch[2];
    const subStart = offset.i;
    const subPlaceholders = countPlaceholders(subWhere);
    const matchingIds = mockState.folders
      .filter((f) => evalPredicate(f as unknown as Record<string, unknown>, subWhere, params, { i: subStart }))
      .map((f) => f.id);
    offset.i = subStart + subPlaceholders;
    return row[key] !== null && row[key] !== undefined && matchingIds.includes(String(row[key]));
  }

  const inMatch = expr.match(/^(?:"[^"]+"\.)?"([^"]+)"\s+in\s*\(([^)]*)\)$/i);
  if (inMatch) {
    const key = camelFromSnake(inMatch[1]);
    const placeholders = countPlaceholders(inMatch[2]);
    const vals = params.slice(offset.i, offset.i + placeholders);
    offset.i += placeholders;
    return vals.includes(row[key]);
  }

  const cmpMatch = expr.match(/^(?:"[^"]+"\.)?"([^"]+)"\s*(=|<>|!=|>|<|>=|<=)\s*\?$/i);
  if (cmpMatch) {
    const key = camelFromSnake(cmpMatch[1]);
    const op = cmpMatch[2];
    const target = params[offset.i];
    offset.i += 1;
    const rawVal = row[key];
    const left = rawVal instanceof Date ? rawVal.getTime() : rawVal;
    const right = target instanceof Date ? target.getTime() : target;
    if (op === '=') return left === right;
    if (op === '<>' || op === '!=') return left !== right;
    if (left === null || left === undefined || right === null || right === undefined) return false;
    if (op === '>') return Number(left) > Number(right);
    if (op === '<') return Number(left) < Number(right);
    if (op === '>=') return Number(left) >= Number(right);
    if (op === '<=') return Number(left) <= Number(right);
  }

  offset.i += countPlaceholders(expr);
  return true;
}

function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
  if (table === usersTable) return mockState.users as unknown as Array<Record<string, unknown>>;
  if (table === sessionsTable) return mockState.sessions as unknown as Array<Record<string, unknown>>;
  if (table === apiKeysTable) return mockState.apiKeys as unknown as Array<Record<string, unknown>>;
  if (table === foldersTable) return mockState.folders as unknown as Array<Record<string, unknown>>;
  if (table === filesTable) return mockState.files as unknown as Array<Record<string, unknown>>;
  if (table === uploadsTable) return mockState.uploads as unknown as Array<Record<string, unknown>>;
  if (table === accountsTable) return mockState.accounts as unknown as Array<Record<string, unknown>>;
  if (table === passwordResetTokensTable) return mockState.passwordResetTokens;
  return [];
}

function getTableName(table: unknown): string {
  if (table === usersTable) return 'users';
  if (table === sessionsTable) return 'sessions';
  if (table === apiKeysTable) return 'api_keys';
  if (table === foldersTable) return 'folders';
  if (table === filesTable) return 'files';
  if (table === uploadsTable) return 'uploads';
  if (table === accountsTable) return 'storage_accounts';
  if (table === passwordResetTokensTable) return 'password_reset_tokens';
  return 'unknown';
}

function projectRow(row: Record<string, unknown>, shape: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!shape) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [alias, col] of Object.entries(shape)) {
    if (col && typeof col === 'object' && 'name' in (col as Record<string, unknown>)) {
      const key = camelFromSnake(String((col as { name: string }).name));
      out[alias] = row[key];
    } else if (col && typeof col === 'object' && 'queryChunks' in (col as Record<string, unknown>)) {
      out[alias] = undefined;
    } else {
      out[alias] = row[alias];
    }
  }
  return out;
}

function makeSelectBuilder(shape?: Record<string, unknown>) {
  let table: unknown = null;
  let joinedTable: unknown = null;
  let whereArg: unknown = null;
  let limitVal: number | undefined;
  let offsetVal = 0;

  const isCountQuery =
    Boolean(shape) && Object.keys(shape!).length === 1 && 'count' in shape!;

  const execute = () => {
    const baseRows = getRowsForTable(table);
    const compiled = compileQuery(whereArg);

    if (table === apiKeysTable && joinedTable === usersTable) {
      const joined: Array<Record<string, unknown>> = [];
      for (const keyRow of baseRows) {
        const userRow = mockState.users.find((u) => u.id === keyRow.userId);
        if (!userRow) continue;
        const offset = { i: 0 };
        if (evalPredicate(keyRow, compiled.sql, compiled.params, offset)) {
          joined.push({
            apiKeyId: keyRow.id,
            userId: userRow.id,
            name: userRow.name,
            email: userRow.email,
            role: userRow.role,
            driveAccessStatus: userRow.driveAccessStatus,
            driveAccessEmail: userRow.driveAccessEmail,
            driveAccessRequestedAt: userRow.driveAccessRequestedAt,
            driveAccessReviewedAt: userRow.driveAccessReviewedAt,
            routingPolicy: userRow.routingPolicy,
            minFreeReserveBytes: userRow.minFreeReserveBytes,
            emailVerifiedAt: userRow.emailVerifiedAt,
            scopesJson: keyRow.scopesJson,
            scopedFolderId: keyRow.scopedFolderId,
          });
        }
      }
      return limitVal !== undefined ? joined.slice(offsetVal, offsetVal + limitVal) : joined;
    }

    if (table === sessionsTable && joinedTable === usersTable) {
      const joined: Array<Record<string, unknown>> = [];
      for (const sessionRow of baseRows) {
        const userRow = mockState.users.find((u) => u.id === sessionRow.userId);
        if (!userRow) continue;
        const offset = { i: 0 };
        if (evalPredicate(sessionRow, compiled.sql, compiled.params, offset)) {
          joined.push({
            userId: userRow.id,
            name: userRow.name,
            email: userRow.email,
            role: userRow.role,
            driveAccessStatus: userRow.driveAccessStatus,
            driveAccessEmail: userRow.driveAccessEmail,
            driveAccessRequestedAt: userRow.driveAccessRequestedAt,
            driveAccessReviewedAt: userRow.driveAccessReviewedAt,
            routingPolicy: userRow.routingPolicy,
            minFreeReserveBytes: userRow.minFreeReserveBytes,
            emailVerifiedAt: userRow.emailVerifiedAt,
          });
        }
      }
      return limitVal !== undefined ? joined.slice(offsetVal, offsetVal + limitVal) : joined;
    }

    const filtered = baseRows.filter((row) =>
      evalPredicate(row, compiled.sql, compiled.params, { i: 0 }),
    );
    if (isCountQuery) {
      return [{ count: filtered.length }];
    }
    const sliced =
      limitVal !== undefined ? filtered.slice(offsetVal, offsetVal + limitVal) : filtered.slice(offsetVal);
    return sliced.map((r) => projectRow(r, shape));
  };

  const builder = {
    from(t: unknown) {
      table = t;
      return builder;
    },
    innerJoin(t: unknown) {
      joinedTable = t;
      return builder;
    },
    where(w: unknown) {
      whereArg = w;
      return builder;
    },
    orderBy() {
      return builder;
    },
    limit(n: number) {
      limitVal = n;
      return builder;
    },
    offset(n: number) {
      offsetVal = n;
      return builder;
    },
    getSQL() {
      const tableName = getTableName(table);
      return whereArg
        ? sql`select "id" from ${sql.raw(`"${tableName}"`)} where ${whereArg}`
        : sql`select "id" from ${sql.raw(`"${tableName}"`)}`;
    },
    then(onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

function resolveSetValue(val: unknown, currentVal: unknown): unknown {
  if (val && typeof val === 'object' && 'queryChunks' in (val as Record<string, unknown>)) {
    const compiled = dialect.sqlToQuery(val as SQL);
    if (/coalesce\((?:"api_keys"\.)?"revoked_at",\s*\?\)/i.test(compiled.sql)) {
      expect(typeof compiled.params[0]).toBe('number');
      return currentVal ?? new Date(compiled.params[0] as number);
    }
    if (/coalesce\((?:"files"\.)?"original_folder_id",\s*(?:"files"\.)?"folder_id"\)/i.test(compiled.sql)) {
      return currentVal;
    }
  }
  return val;
}

function makeUpdateBuilder(table: unknown) {
  let setValues: Record<string, unknown> = {};
  let whereArg: unknown = null;
  let wantsReturning = false;

  const execute = () => {
    mockState.dbOps.push({ op: 'update', table: getTableName(table) });
    const rows = getRowsForTable(table);
    const compiled = compileQuery(whereArg);
    const updated: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      if (!evalPredicate(row, compiled.sql, compiled.params, { i: 0 })) continue;
      for (const [k, v] of Object.entries(setValues)) {
        row[k] = resolveSetValue(v, row[k]);
      }
      updated.push({ ...row });
    }
    return wantsReturning ? updated : undefined;
  };

  const builder = {
    set(values: Record<string, unknown>) {
      setValues = values;
      return builder;
    },
    where(w: unknown) {
      whereArg = w;
      return builder;
    },
    returning() {
      wantsReturning = true;
      return builder;
    },
    then(onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

function makeInsertBuilder(table: unknown) {
  let valuesObj: Record<string, unknown> = {};
  let wantsReturning = false;

  const execute = () => {
    const now = new Date();
    const id = String(valuesObj.id ?? crypto.randomUUID());
    const row: Record<string, unknown> = {
      id,
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
      expiresAt: null,
      deletedAt: null,
      color: null,
      icon: null,
      ...valuesObj,
    };
    if (table === apiKeysTable && row.scopesJson === undefined) {
      row.scopesJson = ['files:write'];
    }
    if (table === apiKeysTable && row.scopedFolderId === undefined) {
      row.scopedFolderId = null;
    }
    getRowsForTable(table).push(row);
    return wantsReturning ? [{ ...row }] : undefined;
  };

  const builder = {
    values(vals: Record<string, unknown>) {
      valuesObj = vals;
      return builder;
    },
    returning() {
      wantsReturning = true;
      return builder;
    },
    then(onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

function makeDeleteBuilder(table: unknown) {
  let whereArg: unknown = null;
  let wantsReturning = false;

  const execute = () => {
    mockState.dbOps.push({ op: 'delete', table: getTableName(table) });
    const rows = getRowsForTable(table);
    const compiled = compileQuery(whereArg);
    const deleted: Array<Record<string, unknown>> = [];
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!evalPredicate(row, compiled.sql, compiled.params, { i: 0 })) continue;
      if (
        table === foldersTable &&
        mockState.apiKeys.some((k) => k.scopedFolderId === row.id)
      ) {
        throw new Error('FOREIGN KEY constraint failed');
      }
      rows.splice(i, 1);
      deleted.push({ ...row });
    }
    deleted.reverse();
    return wantsReturning ? deleted : undefined;
  };

  const builder = {
    where(w: unknown) {
      whereArg = w;
      return builder;
    },
    returning() {
      wantsReturning = true;
      return builder;
    },
    then(onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

vi.mock('../db/index.js', () => ({
  getDb: () => ({
    select: (shape?: Record<string, unknown>) => makeSelectBuilder(shape),
    update: (table: unknown) => makeUpdateBuilder(table),
    insert: (table: unknown) => makeInsertBuilder(table),
    delete: (table: unknown) => makeDeleteBuilder(table),
    batch: async (stmts: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const stmt of stmts) {
        results.push(await stmt);
      }
      return results;
    },
  }),
  runWithDb: async (_db: unknown, fn: () => Promise<unknown>) => fn(),
}));

vi.mock('../services/uploads.js', async () => {
  const actual = await vi.importActual<typeof import('../services/uploads.js')>('../services/uploads.js');
  return {
    ...actual,
    reconcileStaleUploads: vi.fn(async () => undefined),
    cleanupExpiredUploads: vi.fn(async () => undefined),
    refundAccountQuotas: vi.fn(async () => undefined),
    initiateUpload: vi.fn(async (input: Record<string, unknown>) => {
      mockState.initiateUploadCalls.push(input);
      const id = crypto.randomUUID();
      const upload: MockUploadRow = {
        id,
        userId: String(input.userId),
        folderId: (input.folderId as string | null) ?? null,
        storageAccountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        fileName: String(input.fileName),
        mimeType: String(input.mimeType || 'application/octet-stream'),
        expectedSizeBytes: Number(input.expectedSizeBytes),
        uploadedBytes: 0,
        reservedBytes: Number(input.expectedSizeBytes),
        providerUploadId: 'https://drive.example/session',
        providerKey: null,
        partsJson: [],
        status: 'queued',
        fileId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockState.uploads.push(upload);
      return {
        upload,
        account: {
          id: upload.storageAccountId,
          displayName: 'Primary Drive',
          provider: 'google_drive',
        },
        deduplicated: false,
      };
    }),
    processUploadStream: vi.fn(async (uploadId: string, userId: string) => {
      mockState.processUploadStreamCalls.push({ uploadId, userId });
      const upload = mockState.uploads.find((u) => u.id === uploadId);
      const file: MockFileRow = {
        id: crypto.randomUUID(),
        userId,
        folderId: upload?.folderId ?? null,
        storageAccountId: upload?.storageAccountId ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        providerFileId: `drive-${uploadId}`,
        name: upload?.fileName ?? 'upload.bin',
        mimeType: upload?.mimeType ?? 'application/octet-stream',
        extension: 'txt',
        sizeBytes: upload?.expectedSizeBytes ?? 5,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockState.files.push(file);
      return { upload, file };
    }),
    processUploadChunk: vi.fn(async (input: Record<string, unknown>) => {
      mockState.processUploadChunkCalls.push(input);
      const upload = mockState.uploads.find((u) => u.id === input.uploadId)!;
      const nextBytes = Number(input.startByte) + Number(input.chunkLength);
      upload.uploadedBytes = nextBytes;
      if (input.isFinal) {
        const file: MockFileRow = {
          id: crypto.randomUUID(),
          userId: String(input.userId),
          folderId: upload.folderId,
          storageAccountId: upload.storageAccountId,
          providerFileId: `drive-${upload.id}`,
          name: upload.fileName,
          mimeType: upload.mimeType,
          extension: 'bin',
          sizeBytes: nextBytes,
          checksum: null,
          status: 'active',
          originalFolderId: null,
          deletedAt: null,
          purgeAfterAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mockState.files.push(file);
        upload.status = 'completed';
        upload.fileId = file.id;
        return { upload, file, completed: true as const };
      }
      upload.status = 'uploading';
      return { upload, completed: false as const };
    }),
  };
});

vi.mock('../services/settings.js', () => ({
  getRecycleRetentionDays: vi.fn(async () => 30),
}));

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async (entry: Record<string, unknown>) => {
    mockState.recordedActivities.push(entry);
  }),
}));

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: vi.fn(async () => ({
    download: async (providerFileId: string) => {
      if (mockState.adapterDownloadImpl) {
        return mockState.adapterDownloadImpl(providerFileId);
      }
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`content:${providerFileId}`));
            controller.close();
          },
        }),
        status: 200,
        contentType: 'text/plain',
        contentLength: `content:${providerFileId}`.length,
      };
    },
    setTrashed: async (providerFileId: string, trashed: boolean) => {
      mockState.adapterSetTrashedCalls.push({ providerFileId, trashed });
      if (mockState.adapterSetTrashedImpl) {
        await mockState.adapterSetTrashedImpl(providerFileId, trashed);
      }
    },
    delete: async () => undefined,
  })),
}));

vi.mock('../services/sync.js', async () => {
  const actual = await vi.importActual<typeof import('../services/sync.js')>('../services/sync.js');
  return {
    ...actual,
    recoverStaleSyncs: vi.fn(async () => undefined),
    runScheduledSyncs: vi.fn(async () => {
      if (mockState.onRunScheduledSyncs) {
        await mockState.onRunScheduledSyncs();
      }
    }),
  };
});

vi.mock('../services/quota-monitor.js', async () => {
  const actual = await vi.importActual<typeof import('../services/quota-monitor.js')>(
    '../services/quota-monitor.js',
  );
  return {
    ...actual,
    refreshStaleAccountQuotas: vi.fn(async () => undefined),
  };
});

import { buildApp } from '../app.js';
import type { WorkerBindings } from '../types/hono.js';
import worker, { purgeExpiredRecycleBin } from '../worker.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SCOPED_FOLDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHILD_FOLDER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OUTSIDE_FOLDER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OTHER_USER_FOLDER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SESSION_TOKEN = 'session-raw-token';

async function seedApiKey(opts: {
  rawKey: string;
  userId?: string;
  scopesJson?: ApiKeyScope[] | undefined;
  scopedFolderId?: string | null;
}) {
  const row: MockApiKeyRow = {
    id: crypto.randomUUID(),
    userId: opts.userId ?? OWNER_ID,
    name: 'Test Key',
    keyPrefix: opts.rawKey.slice(0, 16),
    keyHash: await sha256Hex(opts.rawKey),
    scopesJson: opts.scopesJson,
    scopedFolderId: opts.scopedFolderId ?? null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
  };
  mockState.apiKeys.push(row);
  return row;
}

describe('Developer API v1', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'https://cloudex.eu.cc';
    process.env.API_URL = 'https://cloudex.eu.cc';
    process.env.SESSION_SECRET = 's'.repeat(40);
    process.env.ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.MAX_UPLOAD_SIZE = '1048576000';
    resetEnvCacheForTest();
  });

  beforeEach(async () => {
    const now = new Date();
    mockState.users = [
      {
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
        emailVerifiedAt: now,
      },
      {
        id: OTHER_USER_ID,
        name: 'Other',
        email: 'other@example.com',
        role: 'user',
        driveAccessStatus: 'approved',
        driveAccessEmail: null,
        driveAccessRequestedAt: null,
        driveAccessReviewedAt: null,
        routingPolicy: 'most_available',
        minFreeReserveBytes: 0,
        emailVerifiedAt: now,
      },
    ];
    mockState.sessions = [
      {
        id: crypto.randomUUID(),
        userId: OWNER_ID,
        tokenHash: await sha256Hex(SESSION_TOKEN),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    ];
    mockState.apiKeys = [];
    mockState.folders = [
      { id: SCOPED_FOLDER_ID, userId: OWNER_ID, parentId: null, name: 'Scoped', color: null, icon: null, deletedAt: null, createdAt: now, updatedAt: now },
      { id: CHILD_FOLDER_ID, userId: OWNER_ID, parentId: SCOPED_FOLDER_ID, name: 'Nested', color: null, icon: null, deletedAt: null, createdAt: now, updatedAt: now },
      { id: OUTSIDE_FOLDER_ID, userId: OWNER_ID, parentId: null, name: 'Outside', color: null, icon: null, deletedAt: null, createdAt: now, updatedAt: now },
      { id: OTHER_USER_FOLDER_ID, userId: OTHER_USER_ID, parentId: null, name: 'Foreign', color: null, icon: null, deletedAt: null, createdAt: now, updatedAt: now },
    ];
    mockState.files = [];
    mockState.uploads = [];
    mockState.accounts = [
      {
        id: ACCOUNT_ID,
        userId: OWNER_ID,
        provider: 'google_drive',
        displayName: 'Primary Drive',
        status: 'connected',
        credentialsEncrypted: 'enc',
      },
    ];
    mockState.initiateUploadCalls = [];
    mockState.processUploadStreamCalls = [];
    mockState.processUploadChunkCalls = [];
    mockState.adapterSetTrashedCalls = [];
    mockState.adapterDownloadImpl = null;
    mockState.adapterSetTrashedImpl = null;
    mockState.recordedActivities = [];
    mockState.passwordResetTokens = [];
    mockState.dbOps = [];
    mockState.compiledWheres = [];
    mockState.onRunScheduledSyncs = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should reject GET /api/v1/files with 403 for a write-only key', async () => {
    const rawKey = 'akd_live_writeonlykey0000000001';
    await seedApiKey({ rawKey, scopesJson: ['files:write'] });
    const app = buildApp();

    const res = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/files', {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('FORBIDDEN');
    expect(mockState.apiKeys[0]?.lastUsedAt).toBeNull();
  });

  it('should reject DELETE /api/v1/files/:id outside scopedFolderId with 403', async () => {
    const rawKey = 'akd_live_deletekey000000000002';
    await seedApiKey({
      rawKey,
      scopesJson: ['files:delete'],
      scopedFolderId: SCOPED_FOLDER_ID,
    });
    const outsideFileId = 'f1111111-1111-4111-8111-111111111111';
    const nestedFileId = 'f2222222-2222-4222-8222-222222222222';
    const now = new Date();
    mockState.files.push(
      {
        id: outsideFileId,
        userId: OWNER_ID,
        folderId: OUTSIDE_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-outside',
        name: 'outside.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 10,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: nestedFileId,
        userId: OWNER_ID,
        folderId: CHILD_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-nested',
        name: 'nested.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 20,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      },
    );

    const app = buildApp();
    const denied = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files/${outsideFileId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(denied.status).toBe(403);
    expect(mockState.files.find((f) => f.id === outsideFileId)?.status).toBe('active');

    mockState.adapterSetTrashedImpl = async () => {
      throw new Error('transient provider failure');
    };
    const allowed = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files/${nestedFileId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(allowed.status).toBe(200);
    const updated = mockState.files.find((f) => f.id === nestedFileId)!;
    expect(updated.status).toBe('trashed');
    expect(updated.deletedAt).toBeInstanceOf(Date);
    expect(updated.purgeAfterAt).toBeInstanceOf(Date);
    expect(mockState.adapterSetTrashedCalls).toEqual([{ providerFileId: 'drv-nested', trashed: true }]);
  });

  it('should allow chunked init + PUT chunk upload via Bearer key and enforce folder containment', async () => {
    const rawKey = 'akd_live_chunkkey0000000000003';
    await seedApiKey({
      rawKey,
      scopesJson: ['files:write'],
      scopedFolderId: SCOPED_FOLDER_ID,
    });
    const app = buildApp();

    const outsideInit = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads/init', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          fileName: 'big.bin',
          mimeType: 'application/octet-stream',
          sizeBytes: 1024,
          folderId: OUTSIDE_FOLDER_ID,
        }),
      }),
    );
    expect(outsideInit.status).toBe(403);

    const initRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads/init', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          fileName: 'big.bin',
          mimeType: 'application/octet-stream',
          sizeBytes: 5,
        }),
      }),
    );
    expect(initRes.status).toBe(201);
    const initJson = (await initRes.json()) as { success: boolean; data: { uploadId: string } };
    expect(initJson.success).toBe(true);
    expect(mockState.initiateUploadCalls[0]?.folderId).toBe(SCOPED_FOLDER_ID);

    const chunkRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/uploads/${initJson.data.uploadId}/chunk`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'x-chunk-start': '0',
          'x-chunk-final': '1',
          'content-length': '5',
        },
        body: 'hello',
      }),
    );
    expect(chunkRes.status).toBe(200);
    const chunkJson = (await chunkRes.json()) as {
      success: boolean;
      data: { completed: boolean; uploadedBytes: number; file?: { folderId: string | null } };
    };
    expect(chunkJson.data.completed).toBe(true);
    expect(chunkJson.data.uploadedBytes).toBe(5);
    expect(chunkJson.data.file?.folderId).toBe(SCOPED_FOLDER_ID);

    const outsideUploadId = '99999999-9999-4999-8999-999999999999';
    mockState.uploads.push({
      id: outsideUploadId,
      userId: OWNER_ID,
      folderId: OUTSIDE_FOLDER_ID,
      storageAccountId: ACCOUNT_ID,
      fileName: 'escape.bin',
      mimeType: 'application/octet-stream',
      expectedSizeBytes: 5,
      uploadedBytes: 0,
      reservedBytes: 5,
      providerUploadId: 'https://drive.example/other',
      providerKey: null,
      partsJson: [],
      status: 'queued',
      fileId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const deniedChunk = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/uploads/${outsideUploadId}/chunk`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${rawKey}`,
          'x-chunk-start': '0',
          'x-chunk-final': '1',
          'content-length': '5',
        },
        body: 'hello',
      }),
    );
    expect(deniedChunk.status).toBe(403);
  });

  it('should treat legacy keys with default ["files:write"] as write-capable on POST /api/v1/uploads and enforce folder pin', async () => {
    const legacyKey = 'akd_live_legacykey000000000004';
    await seedApiKey({ rawKey: legacyKey, scopesJson: undefined, scopedFolderId: null });
    const pinnedWriteKey = 'akd_live_pinnedwrite0000000005';
    await seedApiKey({
      rawKey: pinnedWriteKey,
      scopesJson: ['files:write'],
      scopedFolderId: SCOPED_FOLDER_ID,
    });
    const app = buildApp();

    const legacyForm = new FormData();
    legacyForm.append('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }));
    const legacyRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads', {
        method: 'POST',
        headers: { Authorization: `Bearer ${legacyKey}` },
        body: legacyForm,
      }),
    );
    expect(legacyRes.status).toBe(201);

    const outsideForm = new FormData();
    outsideForm.append('file', new File(['nope'], 'nope.txt', { type: 'text/plain' }));
    outsideForm.append('folder_id', OUTSIDE_FOLDER_ID);
    const outsideRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads', {
        method: 'POST',
        headers: { Authorization: `Bearer ${pinnedWriteKey}` },
        body: outsideForm,
      }),
    );
    expect(outsideRes.status).toBe(403);

    const defaultPinnedForm = new FormData();
    defaultPinnedForm.append('file', new File(['ok'], 'ok.txt', { type: 'text/plain' }));
    const pinnedRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/uploads', {
        method: 'POST',
        headers: { Authorization: `Bearer ${pinnedWriteKey}` },
        body: defaultPinnedForm,
      }),
    );
    expect(pinnedRes.status).toBe(201);
    expect(mockState.initiateUploadCalls.at(-1)?.folderId).toBe(SCOPED_FOLDER_ID);
  });

  it('should restrict GET /api/v1/files and GET /api/v1/files/:id/content to scopedFolderId', async () => {
    const rawKey = 'akd_live_readkey00000000000006';
    await seedApiKey({
      rawKey,
      scopesJson: ['files:read'],
      scopedFolderId: SCOPED_FOLDER_ID,
    });
    const now = new Date();
    const scopedFileId = 'f3333333-3333-4333-8333-333333333333';
    const childFileId = 'f4444444-4444-4444-8444-444444444444';
    const outsideFileId = 'f5555555-5555-4555-8555-555555555555';
    mockState.files.push(
      {
        id: scopedFileId,
        userId: OWNER_ID,
        folderId: SCOPED_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-scoped',
        name: 'scoped.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 10,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: childFileId,
        userId: OWNER_ID,
        folderId: CHILD_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-child',
        name: 'child.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 12,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: outsideFileId,
        userId: OWNER_ID,
        folderId: OUTSIDE_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: 'drv-out',
        name: 'out.txt',
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 14,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      },
    );

    const app = buildApp();

    const listRoot = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/files', {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(listRoot.status).toBe(200);
    const listRootBody = (await listRoot.json()) as { data: { files: Array<{ id: string }> } };
    expect(listRootBody.data.files.map((f) => f.id)).toEqual([scopedFileId]);

    const listEmptyQuery = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/files?folderId=', {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(listEmptyQuery.status).toBe(200);
    const listEmptyQueryBody = (await listEmptyQuery.json()) as { data: { files: Array<{ id: string }> } };
    expect(listEmptyQueryBody.data.files.map((f) => f.id)).toEqual([scopedFileId]);

    const listChild = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files?folderId=${CHILD_FOLDER_ID}`, {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(listChild.status).toBe(200);
    const listChildBody = (await listChild.json()) as { data: { files: Array<{ id: string }> } };
    expect(listChildBody.data.files.map((f) => f.id)).toEqual([childFileId]);

    const listOutside = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files?folderId=${OUTSIDE_FOLDER_ID}`, {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(listOutside.status).toBe(403);

    const deniedContent = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files/${outsideFileId}/content`, {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(deniedContent.status).toBe(403);

    const allowedContent = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/v1/files/${childFileId}/content`, {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
    );
    expect(allowedContent.status).toBe(200);
    expect(await allowedContent.text()).toBe('content:drv-child');
  });

  it('should enforce ownership and scopedFolderId containment on POST /api/v1/folders', async () => {
    const pinnedKey = 'akd_live_folderkey000000000007';
    await seedApiKey({
      rawKey: pinnedKey,
      scopesJson: ['files:write'],
      scopedFolderId: SCOPED_FOLDER_ID,
    });
    const unscopedKey = 'akd_live_unscopedfolder0000008';
    await seedApiKey({
      rawKey: unscopedKey,
      scopesJson: ['files:write'],
      scopedFolderId: null,
    });
    const app = buildApp();

    const defaultRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/folders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pinnedKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Releases' }),
      }),
    );
    expect(defaultRes.status).toBe(201);
    const defaultBody = (await defaultRes.json()) as { data: { parentId: string | null } };
    expect(defaultBody.data.parentId).toBe(SCOPED_FOLDER_ID);

    const outsideRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/folders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pinnedKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Escape', parentId: OUTSIDE_FOLDER_ID }),
      }),
    );
    expect(outsideRes.status).toBe(403);

    const foreignRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/v1/folders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${unscopedKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Steal', parentId: OTHER_USER_FOLDER_ID }),
      }),
    );
    expect(foreignRes.status).toBe(404);
  });

  it('should validate scopes and scopedFolderId on POST /api/api-keys and return them in GET /api/api-keys', async () => {
    const app = buildApp();
    const sessionHeaders = {
      cookie: `akd_session=${SESSION_TOKEN}`,
      origin: 'https://cloudex.eu.cc',
      'content-type': 'application/json',
    };

    const emptyScopes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/api-keys', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ name: 'Bad', scopes: [] }),
      }),
    );
    expect(emptyScopes.status).toBe(400);

    const foreignPin = await app.fetch(
      new Request('https://cloudex.eu.cc/api/api-keys', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({
          name: 'BadPin',
          scopes: ['files:read'],
          scopedFolderId: OTHER_USER_FOLDER_ID,
        }),
      }),
    );
    expect(foreignPin.status).toBe(404);

    const createdRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/api-keys', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({
          name: 'CI Reader',
          scopes: ['files:read', 'files:write'],
          scopedFolderId: SCOPED_FOLDER_ID,
        }),
      }),
    );
    expect(createdRes.status).toBe(201);
    const createdBody = (await createdRes.json()) as {
      data: { scopesJson: ApiKeyScope[]; scopedFolderId: string | null };
    };
    expect(createdBody.data.scopesJson).toEqual(['files:read', 'files:write']);
    expect(createdBody.data.scopedFolderId).toBe(SCOPED_FOLDER_ID);

    const listRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/api-keys', {
        headers: { cookie: `akd_session=${SESSION_TOKEN}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: Array<{ name: string; scopesJson: ApiKeyScope[]; scopedFolderId: string | null }>;
    };
    expect(listBody.data[0]?.scopesJson).toEqual(['files:read', 'files:write']);
    expect(listBody.data[0]?.scopedFolderId).toBe(SCOPED_FOLDER_ID);
  });

  it('should clear scopedFolderId and revoke pinned api keys on DELETE /api/folders/:id', async () => {
    const pinnedKey = await seedApiKey({
      rawKey: 'akd_live_pinneddel000000000009',
      scopesJson: ['files:read', 'files:write'],
      scopedFolderId: CHILD_FOLDER_ID,
    });
    const app = buildApp();

    const delRes = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/folders/${SCOPED_FOLDER_ID}`, {
        method: 'DELETE',
        headers: {
          cookie: `akd_session=${SESSION_TOKEN}`,
          origin: 'https://cloudex.eu.cc',
        },
      }),
    );
    expect(delRes.status).toBe(200);

    const updatedKey = mockState.apiKeys.find((k) => k.id === pinnedKey.id)!;
    expect(updatedKey.scopedFolderId).toBeNull();
    expect(updatedKey.revokedAt).toBeInstanceOf(Date);
  });

  it('should clear scopedFolderId, bind numeric revokedAt, and delete expired folders in order during purgeExpiredRecycleBin', async () => {
    const expiredFolderId = 'f6666666-6666-4666-8666-666666666666';
    const recentTrashedFolderId = 'f7777777-7777-4777-8777-777777777777';
    const expiredAt = new Date(Date.now() - 40 * 86_400_000);
    const recentAt = new Date(Date.now() - 2 * 86_400_000);
    mockState.folders.push(
      {
        id: expiredFolderId,
        userId: OWNER_ID,
        parentId: null,
        name: 'Expired Folder',
        color: null,
        icon: null,
        deletedAt: expiredAt,
        createdAt: expiredAt,
        updatedAt: expiredAt,
      },
      {
        id: recentTrashedFolderId,
        userId: OWNER_ID,
        parentId: null,
        name: 'Recent Folder',
        color: null,
        icon: null,
        deletedAt: recentAt,
        createdAt: recentAt,
        updatedAt: recentAt,
      },
    );

    const pinnedToExpired = await seedApiKey({
      rawKey: 'akd_live_expiredpin0000000010',
      scopesJson: ['files:read'],
      scopedFolderId: expiredFolderId,
    });
    const pinnedToRecent = await seedApiKey({
      rawKey: 'akd_live_recentpin00000000011',
      scopesJson: ['files:read'],
      scopedFolderId: recentTrashedFolderId,
    });

    await purgeExpiredRecycleBin();

    const clearedKey = mockState.apiKeys.find((k) => k.id === pinnedToExpired.id)!;
    expect(clearedKey.scopedFolderId).toBeNull();
    expect(clearedKey.revokedAt).toBeInstanceOf(Date);

    const untouchedKey = mockState.apiKeys.find((k) => k.id === pinnedToRecent.id)!;
    expect(untouchedKey.scopedFolderId).toBe(recentTrashedFolderId);
    expect(untouchedKey.revokedAt).toBeNull();

    expect(mockState.folders.some((f) => f.id === expiredFolderId)).toBe(false);
    expect(mockState.folders.some((f) => f.id === recentTrashedFolderId)).toBe(true);
    expect(mockState.folders.some((f) => f.id === SCOPED_FOLDER_ID)).toBe(true);

    const apiKeyUpdateIdx = mockState.dbOps.findIndex(
      (op) => op.op === 'update' && op.table === 'api_keys',
    );
    const folderDeleteIdx = mockState.dbOps.findIndex(
      (op) => op.op === 'delete' && op.table === 'folders',
    );
    expect(apiKeyUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(folderDeleteIdx).toBeGreaterThan(apiKeyUpdateIdx);
  });

  it('should register scheduleBackground promises with ctx.waitUntil in worker.scheduled', async () => {
    const waitUntilPromises: Array<Promise<unknown>> = [];
    const ctx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    let backgroundCompleted = false;
    mockState.onRunScheduledSyncs = async () => {
      scheduleBackground(
        Promise.resolve().then(() => {
          backgroundCompleted = true;
        }),
      );
    };

    const env = {
      NODE_ENV: 'test',
      APP_URL: 'https://cloudex.eu.cc',
      API_URL: 'https://cloudex.eu.cc',
      SESSION_SECRET: 's'.repeat(40),
      ENCRYPTION_KEY: 'a'.repeat(64),
      DB: {} as D1Database,
    } as unknown as WorkerBindings;

    await worker.scheduled({} as ScheduledController, env, ctx);

    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(waitUntilPromises);
    expect(backgroundCompleted).toBe(true);
  });

  it('should chunk D1 IN queries and clear scopedFolderId with numeric revokedAt on DELETE /api/folders/:id with 120 subfolders and 120 files', async () => {
    const now = new Date();
    const rootFolderId = crypto.randomUUID();
    mockState.folders.push({
      id: rootFolderId,
      userId: OWNER_ID,
      parentId: null,
      name: 'Large Root',
      color: null,
      icon: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const subfolderIds: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      const subId = crypto.randomUUID();
      subfolderIds.push(subId);
      mockState.folders.push({
        id: subId,
        userId: OWNER_ID,
        parentId: rootFolderId,
        name: `Sub-${i}`,
        color: null,
        icon: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      mockState.files.push({
        id: crypto.randomUUID(),
        userId: OWNER_ID,
        folderId: subId,
        storageAccountId: ACCOUNT_ID,
        providerFileId: `drive-sub-${i}`,
        name: `file-${i}.txt`,
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 100,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const collaboratorFileId = crypto.randomUUID();
    mockState.files.push({
      id: collaboratorFileId,
      userId: OTHER_USER_ID,
      folderId: subfolderIds[119],
      storageAccountId: ACCOUNT_ID,
      providerFileId: 'drive-collab-file',
      name: 'collab.txt',
      mimeType: 'text/plain',
      extension: 'txt',
      sizeBytes: 50,
      checksum: null,
      status: 'active',
      originalFolderId: null,
      deletedAt: null,
      purgeAfterAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const pinnedKey = await seedApiKey({
      rawKey: 'akd_live_largefolderpin000001',
      scopesJson: ['files:read'],
      scopedFolderId: subfolderIds[119],
    });

    mockState.compiledWheres = [];
    const app = buildApp();
    const res = await app.fetch(
      new Request(`https://cloudex.eu.cc/api/folders/${rootFolderId}`, {
        method: 'DELETE',
        headers: {
          cookie: `akd_session=${SESSION_TOKEN}`,
          origin: 'https://cloudex.eu.cc',
        },
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { deletedFolderIds: string[] } };
    expect(body.success).toBe(true);
    expect(body.data.deletedFolderIds).toHaveLength(121);

    let maxInParams = 0;
    for (const q of mockState.compiledWheres) {
      for (const match of q.sql.matchAll(/\bin\s*\(([^)]*)\)/gi)) {
        const count = countPlaceholders(match[1]);
        if (count > maxInParams) maxInParams = count;
      }
    }
    expect(maxInParams).toBeGreaterThan(0);
    expect(maxInParams).toBeLessThanOrEqual(60);

    const updatedKey = mockState.apiKeys.find((k) => k.id === pinnedKey.id)!;
    expect(updatedKey.scopedFolderId).toBeNull();
    expect(updatedKey.revokedAt).toBeInstanceOf(Date);

    const collabFile = mockState.files.find((f) => f.id === collaboratorFileId)!;
    expect(collabFile.folderId).toBeNull();
    expect(collabFile.status).toBe('active');
  });

  it('should chunk D1 IN queries on POST /api/files/bulk with 150 fileIds', async () => {
    const now = new Date();
    const fileIds: string[] = [];
    for (let i = 0; i < 150; i += 1) {
      const id = crypto.randomUUID();
      fileIds.push(id);
      mockState.files.push({
        id,
        userId: OWNER_ID,
        folderId: SCOPED_FOLDER_ID,
        storageAccountId: ACCOUNT_ID,
        providerFileId: `drive-bulk-${i}`,
        name: `bulk-${i}.txt`,
        mimeType: 'text/plain',
        extension: 'txt',
        sizeBytes: 64,
        checksum: null,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const app = buildApp();
    const assertMaxInParams = () => {
      let maxInParams = 0;
      for (const q of mockState.compiledWheres) {
        for (const match of q.sql.matchAll(/\bin\s*\(([^)]*)\)/gi)) {
          const count = countPlaceholders(match[1]);
          if (count > maxInParams) maxInParams = count;
        }
      }
      expect(maxInParams).toBeGreaterThan(0);
      expect(maxInParams).toBeLessThanOrEqual(60);
    };

    mockState.compiledWheres = [];
    const moveRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/files/bulk', {
        method: 'POST',
        headers: {
          cookie: `akd_session=${SESSION_TOKEN}`,
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'move', fileIds, folderId: OUTSIDE_FOLDER_ID }),
      }),
    );
    expect(moveRes.status).toBe(200);
    expect(((await moveRes.json()) as { data: { affected: number } }).data.affected).toBe(150);
    assertMaxInParams();

    mockState.compiledWheres = [];
    const deleteRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/files/bulk', {
        method: 'POST',
        headers: {
          cookie: `akd_session=${SESSION_TOKEN}`,
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'delete', fileIds }),
      }),
    );
    expect(deleteRes.status).toBe(200);
    expect(((await deleteRes.json()) as { data: { affected: number } }).data.affected).toBe(150);
    assertMaxInParams();

    mockState.compiledWheres = [];
    const permDeleteRes = await app.fetch(
      new Request('https://cloudex.eu.cc/api/files/bulk', {
        method: 'POST',
        headers: {
          cookie: `akd_session=${SESSION_TOKEN}`,
          origin: 'https://cloudex.eu.cc',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'permanent_delete', fileIds }),
      }),
    );
    expect(permDeleteRes.status).toBe(200);
    expect(((await permDeleteRes.json()) as { data: { affected: number } }).data.affected).toBe(150);
    assertMaxInParams();
    expect(mockState.files).toHaveLength(0);
  });
});
