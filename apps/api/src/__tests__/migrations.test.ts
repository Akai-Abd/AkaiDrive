import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName, type SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { MigrationJobStatus } from '@akaidrive/shared';
import { resetEnvCacheForTest } from '../config/env.js';
import {
  files as filesTable,
  migrationJobs as migrationJobsTable,
  storageAccounts as accountsTable,
  uploads as uploadsTable,
  users as usersTable,
} from '../db/schema.js';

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

interface MockAccountRow {
  id: string;
  userId: string;
  provider: 'google_drive';
  displayName: string;
  providerAccountId: string;
  accountEmail: string | null;
  configJson: Record<string, unknown>;
  credentialsEncrypted: string;
  rootFolderId: string | null;
  isEnabled: boolean;
  priority: number;
  status: 'connected' | 'disconnected' | 'auth_expired' | 'error' | 'disabled' | 'syncing';
  lastError: string | null;
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
  quotaAvailableBytes: number | null;
  quotaUpdatedAt: Date | null;
  syncCursor: string | null;
  lastSyncedAt: Date | null;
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
  originalFolderId: string | null;
  deletedAt: Date | null;
  purgeAfterAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockMigrationJobRow {
  id: string;
  userId: string;
  fileId: string;
  sourceAccountId: string;
  destinationAccountId: string;
  status: MigrationJobStatus;
  bytesCopied: number;
  totalBytes: number;
  destUploadId: string | null;
  destProviderFileId: string | null;
  deleteSourceAfterVerify: boolean;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
}

interface AdapterCallLog {
  accountId: string;
  method: string;
  args: unknown[];
}

const dialect = new SQLiteSyncDialect();

function sqlToTextAndParams(expr: unknown): { sql: string; params: unknown[] } {
  if (!expr || typeof expr !== 'object') return { sql: '', params: [] };
  if ('queryChunks' in expr) {
    try {
      return dialect.sqlToQuery(expr as SQL);
    } catch {
      return { sql: '', params: [] };
    }
  }
  return { sql: '', params: [] };
}

function assertNoRawDateParams(expr: unknown) {
  const { params } = sqlToTextAndParams(expr);
  for (const param of params) {
    if (param instanceof Date) {
      throw new Error(`Raw Date object bound inside sql template literal: ${param.toISOString()}`);
    }
  }
}

const store = vi.hoisted(() => ({
  users: [] as MockUserRow[],
  accounts: [] as MockAccountRow[],
  files: [] as MockFileRow[],
  migrationJobs: [] as MockMigrationJobRow[],
  uploads: [] as Array<{ id: string; storageAccountId: string; status: string; reservedBytes: number; expiresAt: Date }>,
  adapterCalls: [] as AdapterCallLog[],
  eventOrder: [] as string[],
  batchError: null as Error | null,
  nextIdCounter: 1,
  selectQueue: null as Array<unknown[]> | null,
  maxWhereParamsSeen: 0,
  sourceDownloadBytes: null as Uint8Array | null,
  sourceDownloadHandler: null as ((providerFileId: string, rangeHeader?: string) => {
    stream: ReadableStream<Uint8Array>;
    status: number;
    contentLength?: number;
    contentRange?: string;
  }) | null,
  destUploadChunkHandler: null as ((accountId: string, input: {
    providerUploadId: string;
    partNumber: number;
    startByte: number;
    totalBytes: number | null;
    chunk: Uint8Array | ReadableStream<Uint8Array>;
    chunkLength?: number;
    isFinal: boolean;
  }) => { eTag?: string; completedProviderFile?: {
    providerFileId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    checksum?: string;
    eTag?: string;
    modifiedAt?: Date;
  } }) | null,
  sourceDeleteError: null as Error | null,
}));

function makeId(prefix: string) {
  const n = String(store.nextIdCounter++).padStart(12, '0');
  return `${prefix}-0000-4000-8000-${n}`;
}

function cloneRow<T>(row: T): T {
  return { ...row };
}

function makeStreamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) {
        controller.enqueue(bytes);
      }
      controller.close();
    },
  });
}

vi.mock('../db/index.js', () => {
  type AnyTable =
    | typeof usersTable
    | typeof accountsTable
    | typeof filesTable
    | typeof migrationJobsTable
    | typeof uploadsTable;

  function rowsForTable(table: AnyTable): Array<Record<string, unknown>> {
    const name = getTableName(table);
    if (name === 'users') return store.users as unknown as Array<Record<string, unknown>>;
    if (name === 'storage_accounts') return store.accounts as unknown as Array<Record<string, unknown>>;
    if (name === 'files') return store.files as unknown as Array<Record<string, unknown>>;
    if (name === 'migration_jobs') return store.migrationJobs as unknown as Array<Record<string, unknown>>;
    if (name === 'uploads') return store.uploads as unknown as Array<Record<string, unknown>>;
    if (name === 'sessions') {
      return store.users.map((u) => ({
        userId: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        driveAccessStatus: u.driveAccessStatus,
        driveAccessEmail: u.driveAccessEmail,
        driveAccessRequestedAt: u.driveAccessRequestedAt,
        driveAccessReviewedAt: u.driveAccessReviewedAt,
        routingPolicy: u.routingPolicy,
        minFreeReserveBytes: u.minFreeReserveBytes,
        emailVerifiedAt: u.emailVerifiedAt,
      })) as unknown as Array<Record<string, unknown>>;
    }
    return [];
  }

  function evalWhere(rows: Array<Record<string, unknown>>, whereExpr: unknown): Array<Record<string, unknown>> {
    if (!whereExpr) return rows;
    assertNoRawDateParams(whereExpr);
    const { sql: query, params } = sqlToTextAndParams(whereExpr);
    if (params.length > store.maxWhereParamsSeen) {
      store.maxWhereParamsSeen = params.length;
    }
    if (!query) return rows;

    // Simple deterministic evaluator supporting the exact conditions generated by Drizzle in migrations.ts
    const colMap: Record<string, string> = {
      id: 'id',
      user_id: 'userId',
      file_id: 'fileId',
      source_account_id: 'sourceAccountId',
      destination_account_id: 'destinationAccountId',
      storage_account_id: 'storageAccountId',
      provider_file_id: 'providerFileId',
      bytes_copied: 'bytesCopied',
      status: 'status',
      expires_at: 'expiresAt',
      token_hash: 'tokenHash',
    };

    const clauses: Array<{ field: string; op: 'eq' | 'in' | 'gt'; values: unknown[] }> = [];
    // Match column comparisons in order against params without stripping inner closing parens of IN (...)
    let paramIdx = 0;
    const regex = /"([^"]+)"\s*(=|in|>)\s*(\?|\([^)]*\))/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(query)) !== null) {
      const col = m[1];
      const opRaw = m[2].toLowerCase();
      const rhs = m[3];
      const field = colMap[col] ?? col;
      if (opRaw === '=') {
        clauses.push({ field, op: 'eq', values: [params[paramIdx++]] });
      } else if (opRaw === '>') {
        clauses.push({ field, op: 'gt', values: [params[paramIdx++]] });
      } else if (opRaw === 'in') {
        const count = (rhs.match(/\?/g) ?? []).length;
        const vals = params.slice(paramIdx, paramIdx + count);
        paramIdx += count;
        clauses.push({ field, op: 'in', values: vals });
      }
    }

    if (clauses.length === 0) return rows;
    return rows.filter((row) =>
      clauses.every((cl) => {
        const rawVal = row[cl.field];
        const comparable = rawVal instanceof Date ? rawVal.getTime() : rawVal;
        if (cl.op === 'eq') {
          return comparable === cl.values[0];
        }
        if (cl.op === 'gt') {
          return typeof comparable === 'number' && typeof cl.values[0] === 'number' && comparable > cl.values[0];
        }
        return cl.values.includes(comparable);
      }),
    );
  }

  function applyAccountQuotaUpdate(row: MockAccountRow, vals: Record<string, unknown>) {
    for (const [k, v] of Object.entries(vals)) {
      if (k === 'quotaUsedBytes' || k === 'quotaAvailableBytes') {
        assertNoRawDateParams(v);
        const { sql: exprSql, params } = sqlToTextAndParams(v);
        if (k === 'quotaUsedBytes' && exprSql.includes('coalesce')) {
          const delta = Number(params[0] ?? 0);
          row.quotaUsedBytes = (row.quotaUsedBytes ?? 0) + delta;
        } else if (k === 'quotaUsedBytes' && exprSql.includes('max(0')) {
          const delta = Number(params[0] ?? 0);
          row.quotaUsedBytes = row.quotaUsedBytes !== null ? Math.max(0, row.quotaUsedBytes - delta) : null;
        } else if (k === 'quotaAvailableBytes' && exprSql.includes('max(0')) {
          const delta = Number(params[0] ?? 0);
          row.quotaAvailableBytes =
            row.quotaAvailableBytes !== null ? Math.max(0, row.quotaAvailableBytes - delta) : null;
        } else if (k === 'quotaAvailableBytes' && exprSql.includes('min(')) {
          const delta = Number(params[0] ?? 0);
          if (row.quotaAvailableBytes === null) {
            row.quotaAvailableBytes = null;
          } else if (row.quotaTotalBytes !== null) {
            row.quotaAvailableBytes = Math.min(row.quotaTotalBytes, row.quotaAvailableBytes + delta);
          } else {
            row.quotaAvailableBytes = row.quotaAvailableBytes + delta;
          }
        } else {
          (row as unknown as Record<string, unknown>)[k] = v;
        }
      } else {
        (row as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }

  function makeSelectBuilder(projection?: Record<string, unknown>) {
    let targetTable: AnyTable | null = null;
    let joinedFiles = false;
    let whereExpr: unknown = null;
    let limitCount: number | null = null;
    let isGrouped = false;

    const execute = () => {
      if (store.selectQueue) {
        return store.selectQueue.shift() ?? [];
      }
      if (!targetTable) return [];
      const tableName = getTableName(targetTable) as string;
      if (tableName === 'sessions') {
        return rowsForTable(targetTable);
      }
      let rows = rowsForTable(targetTable).map((r) => cloneRow(r));
      if (whereExpr) {
        rows = evalWhere(rows, whereExpr);
      }
      if (joinedFiles && tableName === 'migration_jobs') {
        rows = rows.map((r) => {
          const file = store.files.find((f) => f.id === r.fileId);
          return {
            ...r,
            fileName: file?.name ?? null,
          };
        });
      }
      if (isGrouped && tableName === 'uploads') {
        const grouped = new Map<string, number>();
        for (const r of rows) {
          const key = String(r.storageAccountId);
          grouped.set(key, (grouped.get(key) ?? 0) + Number(r.reservedBytes ?? 0));
        }
        return Array.from(grouped.entries()).map(([storageAccountId, totalReserved]) => ({
          storageAccountId,
          totalReserved,
        }));
      }
      if (projection) {
        rows = rows.map((r) => {
          const out: Record<string, unknown> = {};
          for (const key of Object.keys(projection)) {
            out[key] = r[key];
          }
          return out;
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return rows;
    };

    const chain: Record<string, unknown> = {
      from: vi.fn((table: AnyTable) => {
        targetTable = table;
        return chain;
      }),
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn((table: AnyTable) => {
        if (getTableName(table) === 'files') joinedFiles = true;
        return chain;
      }),
      where: vi.fn((expr: unknown) => {
        whereExpr = expr;
        return chain;
      }),
      groupBy: vi.fn(() => {
        isGrouped = true;
        return chain;
      }),
      orderBy: vi.fn(() => chain),
      limit: vi.fn((n: number) => {
        limitCount = n;
        return Promise.resolve(execute());
      }),
      then: (resolve: (v: unknown[]) => void, reject?: (e: unknown) => void) =>
        Promise.resolve().then(execute).then(resolve, reject),
    };
    return chain;
  }

  function makeUpdateOp(table: AnyTable, vals: Record<string, unknown>, whereExpr: unknown) {
    let wantReturning = false;
    const execute = (lastChanges: number) => {
      const tableName = getTableName(table);
      const { sql: whereSql } = sqlToTextAndParams(whereExpr);
      if (whereSql.includes('changes() > 0') && lastChanges <= 0) {
        return { rows: [], changes: 0 };
      }

      const tableRows = rowsForTable(table);
      const matched = evalWhere(tableRows, whereExpr);
      if (tableName === 'storage_accounts') {
        for (const row of matched) {
          applyAccountQuotaUpdate(row as unknown as MockAccountRow, vals);
        }
      } else {
        for (const row of matched) {
          Object.assign(row, vals);
        }
      }
      return { rows: matched.map((r) => cloneRow(r)), changes: matched.length };
    };

    const op = {
      __exec: execute,
      returning: vi.fn(() => {
        wantReturning = true;
        return op;
      }),
      then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
        Promise.resolve()
          .then(() => {
            const res = execute(1);
            return wantReturning ? res.rows : undefined;
          })
          .then(resolve, reject),
    };
    return op;
  }

  function makeInsertOp(table: AnyTable, vals: Record<string, unknown> | Array<Record<string, unknown>>) {
    let wantReturning = false;
    const execute = () => {
      const list = Array.isArray(vals) ? vals : [vals];
      const tableName = getTableName(table);
      const inserted: Array<Record<string, unknown>> = [];
      for (const item of list) {
        const now = new Date();
        if (tableName === 'migration_jobs') {
          const row: MockMigrationJobRow = {
            id: (item.id as string) ?? makeId('44444444'),
            userId: item.userId as string,
            fileId: item.fileId as string,
            sourceAccountId: item.sourceAccountId as string,
            destinationAccountId: item.destinationAccountId as string,
            status: (item.status as MigrationJobStatus) ?? 'queued',
            bytesCopied: (item.bytesCopied as number) ?? 0,
            totalBytes: item.totalBytes as number,
            destUploadId: (item.destUploadId as string | null) ?? null,
            destProviderFileId: (item.destProviderFileId as string | null) ?? null,
            deleteSourceAfterVerify: (item.deleteSourceAfterVerify as boolean) ?? true,
            errorMessage: (item.errorMessage as string | null) ?? null,
            createdAt: (item.createdAt as Date) ?? now,
            updatedAt: (item.updatedAt as Date) ?? now,
            finishedAt: (item.finishedAt as Date | null) ?? null,
          };
          store.migrationJobs.push(row);
          inserted.push(cloneRow(row) as unknown as Record<string, unknown>);
        }
      }
      return { rows: inserted, changes: inserted.length };
    };

    const op = {
      __exec: execute,
      returning: vi.fn(() => {
        wantReturning = true;
        return op;
      }),
      then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
        Promise.resolve()
          .then(() => {
            const res = execute();
            return wantReturning ? res.rows : undefined;
          })
          .then(resolve, reject),
    };
    return op;
  }

  const db = {
    select: vi.fn((projection?: Record<string, unknown>) => makeSelectBuilder(projection)),
    insert: vi.fn((table: AnyTable) => ({
      values: vi.fn((vals: Record<string, unknown> | Array<Record<string, unknown>>) =>
        makeInsertOp(table, vals),
      ),
    })),
    update: vi.fn((table: AnyTable) => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn((whereExpr: unknown) => makeUpdateOp(table, vals, whereExpr)),
      })),
    })),
    batch: vi.fn(async (ops: Array<{ __exec?: (lastChanges: number) => { rows: unknown[]; changes: number } }>) => {
      store.eventOrder.push('db.batch');
      if (store.batchError) {
        throw store.batchError;
      }
      const results: unknown[] = [];
      let lastChanges = 1;
      for (const op of ops) {
        if (op && typeof op.__exec === 'function') {
          const r = op.__exec(lastChanges);
          lastChanges = r.changes;
          results.push(r.rows);
        } else {
          results.push(await (op as unknown as Promise<unknown>));
        }
      }
      return results;
    }),
  };

  return {
    getDb: () => db,
    ensureOldestAdmin: vi.fn(async () => undefined),
  };
});

vi.mock('../lib/activity.js', () => ({
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('../providers/factory.js', () => ({
  createProviderAdapter: async (account: MockAccountRow) => ({
    capabilities: {
      resumableUploads: true,
      multipartUploads: false,
      nativeFolders: true,
      nativeTrash: true,
      supportsQuota: true,
    },
    initUpload: vi.fn(async (input: unknown) => {
      store.adapterCalls.push({ accountId: account.id, method: 'initUpload', args: [input] });
      return { providerUploadId: `https://upload.example/${account.id}/${store.nextIdCounter++}` };
    }),
    download: vi.fn(async (providerFileId: string, rangeHeader?: string) => {
      store.adapterCalls.push({
        accountId: account.id,
        method: 'download',
        args: [providerFileId, rangeHeader],
      });
      if (store.sourceDownloadHandler) {
        return store.sourceDownloadHandler(providerFileId, rangeHeader);
      }
      const bytes = store.sourceDownloadBytes ?? new Uint8Array(0);
      if (rangeHeader) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        if (m) {
          const start = Number(m[1]);
          const end = Number(m[2]);
          const slice = bytes.slice(start, end + 1);
          return {
            stream: makeStreamFromBytes(slice),
            status: 206,
            contentLength: slice.byteLength,
            contentRange: `bytes ${start}-${end}/${bytes.byteLength}`,
          };
        }
      }
      return {
        stream: makeStreamFromBytes(bytes),
        status: 200,
        contentLength: bytes.byteLength,
      };
    }),
    uploadChunk: vi.fn(async (input: {
      providerUploadId: string;
      partNumber: number;
      startByte: number;
      totalBytes: number | null;
      chunk: Uint8Array | ReadableStream<Uint8Array>;
      chunkLength?: number;
      isFinal: boolean;
    }) => {
      store.adapterCalls.push({
        accountId: account.id,
        method: 'uploadChunk',
        args: [
          {
            providerUploadId: input.providerUploadId,
            partNumber: input.partNumber,
            startByte: input.startByte,
            totalBytes: input.totalBytes,
            chunkLength: input.chunk instanceof Uint8Array ? input.chunk.byteLength : input.chunkLength,
            isFinal: input.isFinal,
          },
        ],
      });
      if (store.destUploadChunkHandler) {
        return store.destUploadChunkHandler(account.id, input);
      }
      if (input.isFinal) {
        return {
          completedProviderFile: {
            providerFileId: `dest-file-${account.id}`,
            name: 'migrated.bin',
            mimeType: 'application/octet-stream',
            sizeBytes: input.totalBytes ?? input.startByte + (input.chunkLength ?? 0),
            checksum: 'md5-match',
            eTag: 'etag-dest',
            modifiedAt: new Date('2026-06-01T00:00:00Z'),
          },
        };
      }
      return { eTag: `etag-${input.partNumber}` };
    }),
    completeUpload: vi.fn(async () => {
      throw new Error('Google Drive finalizes on last chunk');
    }),
    abortUpload: vi.fn(async (providerUploadId: string) => {
      store.adapterCalls.push({
        accountId: account.id,
        method: 'abortUpload',
        args: [providerUploadId],
      });
    }),
    delete: vi.fn(async (providerFileId: string) => {
      store.eventOrder.push(`delete:${account.id}:${providerFileId}`);
      store.adapterCalls.push({
        accountId: account.id,
        method: 'delete',
        args: [providerFileId],
      });
      if (store.sourceDeleteError && account.id === ACC_A_ID) {
        throw store.sourceDeleteError;
      }
    }),
  }),
}));

import { buildApp } from '../app.js';
import {
  cancelMigrationJob,
  enqueueAccountEvacuation,
  enqueueFileMigrations,
  MIGRATION_CHUNK_BYTES,
  MigrationError,
  stepMigrationJob,
} from '../services/migrations.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACC_A_ID = '22222222-2222-4222-8222-222222222221';
const ACC_B_ID = '22222222-2222-4222-8222-222222222222';
const ACC_C_ID = '22222222-2222-4222-8222-222222222223';
const FILE_1_ID = '33333333-3333-4333-8333-333333333301';
const FILE_2_ID = '33333333-3333-4333-8333-333333333302';
const FILE_3_ID = '33333333-3333-4333-8333-333333333303';
const FILE_4_ID = '33333333-3333-4333-8333-333333333304';

const SESSION_HEADERS = {
  cookie: 'akd_session=test-session-token',
  origin: 'http://localhost:5173',
};

function seedBase() {
  const now = new Date('2026-01-01T00:00:00Z');
  store.users = [
    {
      id: USER_ID,
      name: 'Tester',
      email: 'tester@example.com',
      role: 'user',
      driveAccessStatus: 'approved',
      driveAccessEmail: 'tester@gmail.com',
      driveAccessRequestedAt: null,
      driveAccessReviewedAt: now,
      routingPolicy: 'most_available',
      minFreeReserveBytes: 0,
      emailVerifiedAt: now,
    },
  ];
  store.accounts = [
    {
      id: ACC_A_ID,
      userId: USER_ID,
      provider: 'google_drive',
      displayName: 'Drive A',
      providerAccountId: 'ga',
      accountEmail: 'a@gmail.com',
      configJson: {},
      credentialsEncrypted: 'enc-a',
      rootFolderId: 'root-a',
      isEnabled: true,
      priority: 1,
      status: 'connected',
      lastError: null,
      quotaTotalBytes: 100_000_000,
      quotaUsedBytes: 50_000_000,
      quotaAvailableBytes: 50_000_000,
      quotaUpdatedAt: now,
      syncCursor: null,
      lastSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: ACC_B_ID,
      userId: USER_ID,
      provider: 'google_drive',
      displayName: 'Drive B',
      providerAccountId: 'gb',
      accountEmail: 'b@gmail.com',
      configJson: {},
      credentialsEncrypted: 'enc-b',
      rootFolderId: 'root-b',
      isEnabled: true,
      priority: 2,
      status: 'connected',
      lastError: null,
      quotaTotalBytes: 100_000_000,
      quotaUsedBytes: 10_000_000,
      quotaAvailableBytes: 90_000_000,
      quotaUpdatedAt: now,
      syncCursor: null,
      lastSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: ACC_C_ID,
      userId: USER_ID,
      provider: 'google_drive',
      displayName: 'Drive C',
      providerAccountId: 'gc',
      accountEmail: 'c@gmail.com',
      configJson: {},
      credentialsEncrypted: 'enc-c',
      rootFolderId: 'root-c',
      isEnabled: true,
      priority: 3,
      status: 'connected',
      lastError: null,
      quotaTotalBytes: 100_000_000,
      quotaUsedBytes: 60_000_000,
      quotaAvailableBytes: 40_000_000,
      quotaUpdatedAt: now,
      syncCursor: null,
      lastSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
  store.files = [
    {
      id: FILE_1_ID,
      userId: USER_ID,
      folderId: null,
      storageAccountId: ACC_A_ID,
      providerFileId: 'drive-src-1',
      name: 'large.bin',
      mimeType: 'application/octet-stream',
      extension: 'bin',
      sizeBytes: MIGRATION_CHUNK_BYTES + 1024,
      checksum: 'md5-match',
      providerEtag: 'etag-src',
      providerModifiedAt: now,
      status: 'active',
      originalFolderId: null,
      deletedAt: null,
      purgeAfterAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
  store.migrationJobs = [];
  store.uploads = [];
  store.adapterCalls = [];
  store.eventOrder = [];
  store.batchError = null;
  store.selectQueue = null;
  store.maxWhereParamsSeen = 0;
  store.sourceDownloadBytes = null;
  store.sourceDownloadHandler = null;
  store.destUploadChunkHandler = null;
  store.sourceDeleteError = null;
}

describe('Cross-account migrations', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.API_URL = 'http://localhost:3000';
    process.env.MAX_UPLOAD_SIZE = '0';
    resetEnvCacheForTest();
  });

  beforeEach(() => {
    seedBase();
  });

  it('should reject destination equal to source account', async () => {
    await expect(
      enqueueFileMigrations({
        userId: USER_ID,
        fileIds: [FILE_1_ID],
        destinationAccountId: ACC_A_ID,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_DESTINATION' });

    expect(store.migrationJobs).toHaveLength(0);
  });

  it('should stream 16 MiB chunks, verify size, atomically swap DB row + quotas, then delete source', async () => {
    const totalSize = MIGRATION_CHUNK_BYTES + 1024;
    const payload = new Uint8Array(totalSize);
    payload[0] = 1;
    payload[MIGRATION_CHUNK_BYTES] = 2;
    store.sourceDownloadBytes = payload;

    const [enqueued] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
      deleteSourceAfterVerify: true,
    });
    expect(enqueued.status).toBe('queued');
    expect(enqueued.totalBytes).toBe(totalSize);

    // Step 1: first 16 MiB chunk
    const afterStep1 = await stepMigrationJob(enqueued.id, USER_ID);
    expect(afterStep1.status).toBe('copying');
    expect(afterStep1.bytesCopied).toBe(MIGRATION_CHUNK_BYTES);
    expect(afterStep1.destUploadId).toBeTruthy();

    const dl1 = store.adapterCalls.find((c) => c.method === 'download');
    expect(dl1?.args).toEqual(['drive-src-1', `bytes=0-${MIGRATION_CHUNK_BYTES - 1}`]);
    expect(store.adapterCalls.some((c) => c.method === 'delete')).toBe(false);

    // Step 2: remaining 1024 bytes (final)
    const afterStep2 = await stepMigrationJob(enqueued.id, USER_ID);
    expect(afterStep2.status).toBe('completed');
    expect(afterStep2.bytesCopied).toBe(totalSize);
    expect(afterStep2.finishedAt).toBeTruthy();

    const dls = store.adapterCalls.filter((c) => c.method === 'download');
    expect(dls[1].args).toEqual([
      'drive-src-1',
      `bytes=${MIGRATION_CHUNK_BYTES}-${totalSize - 1}`,
    ]);

    // DB batch MUST happen before source delete!
    const batchIdx = store.eventOrder.indexOf('db.batch');
    const sourceDeleteIdx = store.eventOrder.indexOf(`delete:${ACC_A_ID}:drive-src-1`);
    expect(batchIdx).toBeGreaterThanOrEqual(0);
    expect(sourceDeleteIdx).toBeGreaterThan(batchIdx);

    // File row updated to destination
    const updatedFile = store.files.find((f) => f.id === FILE_1_ID)!;
    expect(updatedFile.storageAccountId).toBe(ACC_B_ID);
    expect(updatedFile.providerFileId).toBe(`dest-file-${ACC_B_ID}`);
    expect(updatedFile.checksum).toBe('md5-match');

    // Source quota refunded, destination quota debited
    const accA = store.accounts.find((a) => a.id === ACC_A_ID)!;
    const accB = store.accounts.find((a) => a.id === ACC_B_ID)!;
    expect(accA.quotaUsedBytes).toBe(50_000_000 - totalSize);
    expect(accA.quotaAvailableBytes).toBe(50_000_000 + totalSize);
    expect(accB.quotaUsedBytes).toBe(10_000_000 + totalSize);
    expect(accB.quotaAvailableBytes).toBe(90_000_000 - totalSize);
  });

  it('should NOT delete source file if size verification fails (Review Focus #4)', async () => {
    store.files[0].sizeBytes = 1024;
    store.sourceDownloadBytes = new Uint8Array(1024);
    store.destUploadChunkHandler = (accountId) => ({
      completedProviderFile: {
        providerFileId: `bad-dest-${accountId}`,
        name: 'large.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 1014, // original - 10!
        checksum: 'md5-match',
      },
    });

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/size mismatch/i);

    // Source MUST remain untouched!
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_A_ID),
    ).toBe(false);
    // Incomplete/mismatched destination copy should be cleaned up best-effort
    expect(
      store.adapterCalls.some(
        (c) => c.method === 'delete' && c.accountId === ACC_B_ID && c.args[0] === `bad-dest-${ACC_B_ID}`,
      ),
    ).toBe(true);
    // DB row & quotas unchanged
    expect(store.files[0].storageAccountId).toBe(ACC_A_ID);
    expect(store.files[0].providerFileId).toBe('drive-src-1');
    expect(store.accounts.find((a) => a.id === ACC_A_ID)!.quotaUsedBytes).toBe(50_000_000);
    expect(store.accounts.find((a) => a.id === ACC_B_ID)!.quotaUsedBytes).toBe(10_000_000);
  });

  it('should NOT delete source file if both checksums exist and mismatch (Review Focus #4)', async () => {
    store.files[0].sizeBytes = 512;
    store.files[0].checksum = 'md5-expected';
    store.sourceDownloadBytes = new Uint8Array(512);
    store.destUploadChunkHandler = (accountId) => ({
      completedProviderFile: {
        providerFileId: `bad-csum-${accountId}`,
        name: 'large.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 512,
        checksum: 'md5-corrupted',
      },
    });

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/checksum mismatch/i);
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_A_ID),
    ).toBe(false);
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_B_ID),
    ).toBe(true);
    expect(store.files[0].storageAccountId).toBe(ACC_A_ID);
  });

  it('should skip checksum check when destination checksum is absent', async () => {
    store.files[0].sizeBytes = 256;
    store.files[0].checksum = 'md5-source-only';
    store.sourceDownloadBytes = new Uint8Array(256);
    store.destUploadChunkHandler = (accountId) => ({
      completedProviderFile: {
        providerFileId: `dest-nocsum-${accountId}`,
        name: 'large.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 256,
        // checksum omitted
      },
    });

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('completed');
    expect(store.files[0].storageAccountId).toBe(ACC_B_ID);
    expect(store.files[0].checksum).toBe('md5-source-only');
  });

  it('should NOT delete source file if db.batch throws during swap (Review Focus #4)', async () => {
    store.files[0].sizeBytes = 128;
    store.sourceDownloadBytes = new Uint8Array(128);

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    store.batchError = new Error('D1 batch conflict');
    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('D1 batch conflict');
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_A_ID),
    ).toBe(false);
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_B_ID),
    ).toBe(true);
    expect(store.files[0].storageAccountId).toBe(ACC_A_ID);
  });

  it('should handle 0-byte files cleanly without sending invalid Range header', async () => {
    store.files[0].sizeBytes = 0;
    store.files[0].checksum = null;
    store.destUploadChunkHandler = (accountId) => ({
      completedProviderFile: {
        providerFileId: `dest-empty-${accountId}`,
        name: 'empty.txt',
        mimeType: 'text/plain',
        sizeBytes: 0,
      },
    });

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('completed');
    expect(store.adapterCalls.some((c) => c.method === 'download')).toBe(false);
    expect(store.files[0].storageAccountId).toBe(ACC_B_ID);
    expect(store.files[0].providerFileId).toBe(`dest-empty-${ACC_B_ID}`);
  });

  it('should reject concurrent step on a job already in verifying state with 409', async () => {
    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });
    store.migrationJobs[0].status = 'verifying';

    await expect(stepMigrationJob(job.id, USER_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: 'MIGRATION_CONFLICT',
    });
  });

  it('should keep source file when deleteSourceAfterVerify is false', async () => {
    store.files[0].sizeBytes = 64;
    store.sourceDownloadBytes = new Uint8Array(64);

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
      deleteSourceAfterVerify: false,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('completed');
    expect(store.files[0].storageAccountId).toBe(ACC_B_ID);
    expect(store.adapterCalls.some((c) => c.method === 'delete')).toBe(false);
  });

  it('should cancel queued/copying job and abort destination upload session', async () => {
    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });
    store.migrationJobs[0].status = 'copying';
    store.migrationJobs[0].destUploadId = 'https://upload.example/abort-me';

    await cancelMigrationJob(job.id, USER_ID);

    expect(store.migrationJobs[0].status).toBe('cancelled');
    expect(store.migrationJobs[0].finishedAt).toBeTruthy();
    expect(store.adapterCalls).toContainEqual({
      accountId: ACC_B_ID,
      method: 'abortUpload',
      args: ['https://upload.example/abort-me'],
    });
  });

  it('should enqueue all active, trashed, and conflict files on account evacuation and skip missing/already-queued', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    store.files = [
      { ...store.files[0], id: FILE_1_ID, status: 'active', sizeBytes: 1000 },
      { ...store.files[0], id: FILE_2_ID, providerFileId: 'drive-src-2', status: 'trashed', sizeBytes: 2000 },
      { ...store.files[0], id: FILE_3_ID, providerFileId: 'drive-src-3', status: 'conflict', sizeBytes: 3000 },
      { ...store.files[0], id: FILE_4_ID, providerFileId: 'drive-src-4', status: 'missing', sizeBytes: 4000 },
    ];
    // Pre-existing active job for FILE_1_ID should be skipped
    store.migrationJobs.push({
      id: '44444444-4444-4444-8444-444444444499',
      userId: USER_ID,
      fileId: FILE_1_ID,
      sourceAccountId: ACC_A_ID,
      destinationAccountId: ACC_B_ID,
      status: 'queued',
      bytesCopied: 0,
      totalBytes: 1000,
      destUploadId: null,
      destProviderFileId: null,
      deleteSourceAfterVerify: true,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    });

    const jobs = await enqueueAccountEvacuation(USER_ID, ACC_A_ID, null);
    expect(jobs.map((j) => j.fileId).sort()).toEqual([FILE_2_ID, FILE_3_ID]);
    // Auto-route picks ACC_B_ID (90 MB free) over ACC_C_ID (40 MB free), never ACC_A_ID
    expect(jobs.every((j) => j.destinationAccountId === ACC_B_ID)).toBe(true);
  });

  it('should expose HTTP routes for creating, listing, stepping, cancelling, and evacuating migrations', async () => {
    store.files[0].sizeBytes = 64;
    store.sourceDownloadBytes = new Uint8Array(64);
    const app = buildApp();

    // Create migration
    const createRes = await app.request('/api/migrations', {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_1_ID], destinationAccountId: ACC_B_ID }),
    });
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as { success: boolean; data: Array<{ id: string }> };
    expect(createJson.success).toBe(true);
    expect(createJson.data).toHaveLength(1);
    const jobId = createJson.data[0].id;

    // List migrations
    const listRes = await app.request('/api/migrations', { headers: SESSION_HEADERS });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { success: boolean; data: Array<{ id: string; fileName: string }> };
    expect(listJson.data).toHaveLength(1);
    expect(listJson.data[0].fileName).toBe('large.bin');

    // Step migration to completion
    const stepRes = await app.request(`/api/migrations/${jobId}/step`, {
      method: 'POST',
      headers: SESSION_HEADERS,
    });
    expect(stepRes.status).toBe(200);
    const stepJson = (await stepRes.json()) as { success: boolean; data: { status: string } };
    expect(stepJson.data.status).toBe('completed');

    // Evacuate now-empty source returns []
    const evacRes = await app.request(`/api/storage-accounts/${ACC_A_ID}/evacuate`, {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ destinationAccountId: ACC_B_ID }),
    });
    expect(evacRes.status).toBe(201);
    const evacJson = (await evacRes.json()) as { success: boolean; data: unknown[] };
    expect(evacJson.data).toEqual([]);

    // Reject self-migration via HTTP with 400
    const badRes = await app.request('/api/migrations', {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_1_ID], destinationAccountId: ACC_B_ID }),
    });
    expect(badRes.status).toBe(400);
    await expect(
      cancelMigrationJob('99999999-9999-4999-8999-999999999999', USER_ID),
    ).rejects.toBeInstanceOf(MigrationError);
  });

  it('should chunk inArray queries by 50 when enqueueing >100 file IDs', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const manyIds: string[] = [];
    store.files = [];
    for (let i = 1; i <= 120; i++) {
      const id = `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`;
      manyIds.push(id);
      store.files.push({
        id,
        userId: USER_ID,
        folderId: null,
        storageAccountId: ACC_A_ID,
        providerFileId: `drive-many-${i}`,
        name: `file-${i}.bin`,
        mimeType: 'application/octet-stream',
        extension: 'bin',
        sizeBytes: 100,
        checksum: null,
        providerEtag: null,
        providerModifiedAt: now,
        status: 'active',
        originalFolderId: null,
        deletedAt: null,
        purgeAfterAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const jobs = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: manyIds,
      destinationAccountId: ACC_B_ID,
    });

    expect(jobs).toHaveLength(120);
    // Chunk size is 50; with userId + status filters max params stay well under D1's 100-param cap
    expect(store.maxWhereParamsSeen).toBeLessThanOrEqual(55);
  });

  it('should omit destUploadId and destProviderFileId from POST /api/migrations, /step, and /evacuate responses', async () => {
    store.files[0].sizeBytes = 64;
    store.sourceDownloadBytes = new Uint8Array(64);
    const app = buildApp();

    const createRes = await app.request('/api/migrations', {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_1_ID], destinationAccountId: ACC_B_ID }),
    });
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as { data: Array<Record<string, unknown>> };
    expect(createJson.data[0]).not.toHaveProperty('destUploadId');
    expect(createJson.data[0]).not.toHaveProperty('destProviderFileId');

    const jobId = String(createJson.data[0].id);
    const stepRes = await app.request(`/api/migrations/${jobId}/step`, {
      method: 'POST',
      headers: SESSION_HEADERS,
    });
    expect(stepRes.status).toBe(200);
    const stepJson = (await stepRes.json()) as { data: Record<string, unknown> };
    expect(stepJson.data).not.toHaveProperty('destUploadId');
    expect(stepJson.data).not.toHaveProperty('destProviderFileId');

    // Add a file on ACC_C_ID to test non-empty evacuate response
    const now = new Date('2026-01-01T00:00:00Z');
    store.files.push({
      ...store.files[0],
      id: FILE_2_ID,
      storageAccountId: ACC_C_ID,
      providerFileId: 'drive-src-evac',
      sizeBytes: 32,
      createdAt: now,
      updatedAt: now,
    });
    const evacRes = await app.request(`/api/storage-accounts/${ACC_C_ID}/evacuate`, {
      method: 'POST',
      headers: { ...SESSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ destinationAccountId: ACC_B_ID }),
    });
    expect(evacRes.status).toBe(201);
    const evacJson = (await evacRes.json()) as { data: Array<Record<string, unknown>> };
    expect(evacJson.data).toHaveLength(1);
    expect(evacJson.data[0]).not.toHaveProperty('destUploadId');
    expect(evacJson.data[0]).not.toHaveProperty('destProviderFileId');
  });

  it('should filter GET /api/migrations by sourceAccountId and activeOnly=1 and reject invalid UUID', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    store.migrationJobs = [
      {
        id: '44444444-4444-4444-8444-444444444401',
        userId: USER_ID,
        fileId: FILE_1_ID,
        sourceAccountId: ACC_A_ID,
        destinationAccountId: ACC_B_ID,
        status: 'copying',
        bytesCopied: 100,
        totalBytes: 200,
        destUploadId: 'secret-upload-uri',
        destProviderFileId: null,
        deleteSourceAfterVerify: true,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      },
      {
        id: '44444444-4444-4444-8444-444444444402',
        userId: USER_ID,
        fileId: FILE_2_ID,
        sourceAccountId: ACC_A_ID,
        destinationAccountId: ACC_B_ID,
        status: 'completed',
        bytesCopied: 200,
        totalBytes: 200,
        destUploadId: null,
        destProviderFileId: 'dest-done',
        deleteSourceAfterVerify: true,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: now,
      },
      {
        id: '44444444-4444-4444-8444-444444444403',
        userId: USER_ID,
        fileId: FILE_3_ID,
        sourceAccountId: ACC_C_ID,
        destinationAccountId: ACC_B_ID,
        status: 'queued',
        bytesCopied: 0,
        totalBytes: 200,
        destUploadId: null,
        destProviderFileId: null,
        deleteSourceAfterVerify: true,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      },
    ];

    const app = buildApp();
    const res = await app.request(`/api/migrations?sourceAccountId=${ACC_A_ID}&activeOnly=1`, {
      headers: SESSION_HEADERS,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<Record<string, unknown>> };
    expect(json.data.map((j) => j.id)).toEqual(['44444444-4444-4444-8444-444444444401']);
    expect(json.data[0]).not.toHaveProperty('destUploadId');

    const badRes = await app.request('/api/migrations?sourceAccountId=not-a-uuid', {
      headers: SESSION_HEADERS,
    });
    expect(badRes.status).toBe(400);
  });

  it('should fail cleanly without deleting source when Content-Range total mismatches', async () => {
    store.files[0].sizeBytes = 512;
    store.sourceDownloadHandler = () => ({
      stream: makeStreamFromBytes(new Uint8Array(512)),
      status: 206,
      contentLength: 512,
      contentRange: 'bytes 0-511/999',
    });

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/Content-Range/i);
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_A_ID),
    ).toBe(false);
    expect(store.files[0].storageAccountId).toBe(ACC_A_ID);
  });

  it('should fail cleanly without deleting source when file size changed after enqueue', async () => {
    store.files[0].sizeBytes = 512;
    store.sourceDownloadBytes = new Uint8Array(512);

    const [job] = await enqueueFileMigrations({
      userId: USER_ID,
      fileIds: [FILE_1_ID],
      destinationAccountId: ACC_B_ID,
    });

    store.files[0].sizeBytes = 1024;
    const result = await stepMigrationJob(job.id, USER_ID);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/size changed/i);
    expect(
      store.adapterCalls.some((c) => c.method === 'delete' && c.accountId === ACC_A_ID),
    ).toBe(false);
    expect(store.files[0].storageAccountId).toBe(ACC_A_ID);
  });
});
