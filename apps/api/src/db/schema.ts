import type {
  ApiKeyScope,
  MigrationJobStatus,
  RoutingPolicy,
  ShareMode,
  WebhookEventType,
} from '@akaidrive/shared';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const uuidId = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

const nowDate = (column: string) =>
  integer(column, { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());

const nullableDate = (column: string) => integer(column, { mode: 'timestamp_ms' });

export const users = sqliteTable('users', {
  id: uuidId(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  role: text('role').$type<'admin' | 'user'>().notNull().default('user'),
  driveAccessStatus: text('drive_access_status')
    .$type<'none' | 'pending' | 'approved' | 'rejected'>()
    .notNull()
    .default('none'),
  driveAccessEmail: text('drive_access_email'),
  driveAccessRequestedAt: nullableDate('drive_access_requested_at'),
  driveAccessReviewedAt: nullableDate('drive_access_reviewed_at'),
  emailVerifiedAt: nullableDate('email_verified_at'),
  emailVerifyTokenHash: text('email_verify_token_hash'),
  googleSubjectId: text('google_subject_id').unique(),
  routingPolicy: text('routing_policy')
    .$type<'most_available' | 'round_robin' | 'priority'>()
    .notNull()
    .default('most_available'),
  minFreeReserveBytes: integer('min_free_reserve_bytes', { mode: 'number' }).notNull().default(0),
  createdAt: nowDate('created_at'),
  updatedAt: nowDate('updated_at'),
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: nowDate('created_at'),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const passwordResetTokens = sqliteTable(
  'password_reset_tokens',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    usedAt: nullableDate('used_at'),
    createdAt: nowDate('created_at'),
  },
  (t) => [index('password_reset_tokens_expires_at_idx').on(t.expiresAt)],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueEncrypted: text('value_encrypted').notNull(),
  isSecret: integer('is_secret', { mode: 'boolean' }).notNull().default(false),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: nowDate('updated_at'),
});

export const storageAccounts = sqliteTable(
  'storage_accounts',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'google_drive'>().notNull(),
    displayName: text('display_name').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    accountEmail: text('account_email'),
    configJson: text('config_json', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    credentialsEncrypted: text('credentials_encrypted').notNull(),
    rootFolderId: text('root_folder_id'),
    isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(true),
    priority: integer('priority', { mode: 'number' }).notNull().default(100),
    status: text('status')
      .$type<'connected' | 'disconnected' | 'auth_expired' | 'error' | 'disabled' | 'syncing'>()
      .notNull()
      .default('connected'),
    lastError: text('last_error'),
    quotaTotalBytes: integer('quota_total_bytes', { mode: 'number' }),
    quotaUsedBytes: integer('quota_used_bytes', { mode: 'number' }),
    quotaAvailableBytes: integer('quota_available_bytes', { mode: 'number' }),
    quotaUpdatedAt: nullableDate('quota_updated_at'),
    syncCursor: text('sync_cursor'),
    lastSyncedAt: nullableDate('last_synced_at'),
    lowSpaceAlertPct: integer('low_space_alert_pct', { mode: 'number' }).notNull().default(90),
    lastAlertedAt: nullableDate('last_alerted_at'),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [
    index('storage_accounts_user_idx').on(t.userId),
    uniqueIndex('storage_accounts_user_provider_acc_idx').on(
      t.userId,
      t.provider,
      t.providerAccountId,
    ),
  ],
);

export const routingState = sqliteTable('routing_state', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  lastRoundRobinAccountId: text('last_round_robin_account_id').references(
    () => storageAccounts.id,
    { onDelete: 'set null' },
  ),
  updatedAt: nowDate('updated_at'),
});

export const folders = sqliteTable(
  'folders',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    color: text('color'),
    icon: text('icon'),
    deletedAt: nullableDate('deleted_at'),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [
    index('folders_user_parent_idx').on(t.userId, t.parentId, t.deletedAt),
    index('folders_deleted_at_idx').on(t.deletedAt),
  ],
);

export const files = sqliteTable(
  'files',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    storageAccountId: text('storage_account_id')
      .notNull()
      .references(() => storageAccounts.id, { onDelete: 'restrict' }),
    providerFileId: text('provider_file_id').notNull(),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull(),
    extension: text('extension').notNull().default(''),
    sizeBytes: integer('size_bytes', { mode: 'number' }).notNull(),
    checksum: text('checksum'),
    providerEtag: text('provider_etag'),
    providerModifiedAt: nullableDate('provider_modified_at'),
    status: text('status')
      .$type<'active' | 'trashed' | 'missing' | 'conflict'>()
      .notNull()
      .default('active'),
    conflictDataJson: text('conflict_data_json', { mode: 'json' }).$type<Record<
      string,
      unknown
    > | null>(),
    originalFolderId: text('original_folder_id'),
    deletedAt: nullableDate('deleted_at'),
    purgeAfterAt: nullableDate('purge_after_at'),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [
    index('files_user_folder_status_idx').on(t.userId, t.folderId, t.status),
    index('files_folder_status_idx').on(t.folderId, t.status),
    index('files_status_purge_idx').on(t.status, t.purgeAfterAt),
    index('files_user_checksum_size_idx').on(t.userId, t.checksum, t.sizeBytes),
    uniqueIndex('files_storage_provider_id_idx').on(t.storageAccountId, t.providerFileId),
  ],
);

export const uploads = sqliteTable(
  'uploads',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    storageAccountId: text('storage_account_id')
      .notNull()
      .references(() => storageAccounts.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    expectedSizeBytes: integer('expected_size_bytes', { mode: 'number' }).notNull(),
    uploadedBytes: integer('uploaded_bytes', { mode: 'number' }).notNull().default(0),
    reservedBytes: integer('reserved_bytes', { mode: 'number' }).notNull().default(0),
    providerUploadId: text('provider_upload_id'),
    providerKey: text('provider_key'),
    partsJson: text('parts_json', { mode: 'json' })
      .$type<Array<{ partNumber: number; eTag: string }>>()
      .notNull()
      .$defaultFn(() => []),
    status: text('status')
      .$type<'queued' | 'preparing' | 'uploading' | 'processing' | 'completed' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    fileId: text('file_id').references(() => files.id, { onDelete: 'set null' }),
    idempotencyKey: text('idempotency_key'),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [
    index('uploads_account_status_expires_idx').on(t.storageAccountId, t.status, t.expiresAt),
    index('uploads_status_expires_idx').on(t.status, t.expiresAt),
    index('uploads_user_idx').on(t.userId, t.createdAt),
    uniqueIndex('uploads_user_idempotency_idx').on(t.userId, t.idempotencyKey),
  ],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopesJson: text('scopes_json', { mode: 'json' })
      .$type<ApiKeyScope[]>()
      .notNull()
      .default(['files:write']),
    scopedFolderId: text('scoped_folder_id').references(() => folders.id, { onDelete: 'set null' }),
    expiresAt: nullableDate('expires_at'),
    revokedAt: nullableDate('revoked_at'),
    lastUsedAt: nullableDate('last_used_at'),
    createdAt: nowDate('created_at'),
  },
  (t) => [index('api_keys_user_idx').on(t.userId)],
);

export const shares = sqliteTable(
  'shares',
  {
    id: uuidId(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileId: text('file_id').references(() => files.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    passwordHash: text('password_hash'),
    allowDownload: integer('allow_download', { mode: 'boolean' }).notNull().default(true),
    mode: text('mode').$type<ShareMode>().notNull().default('view'),
    maxFileSizeBytes: integer('max_file_size_bytes', { mode: 'number' }),
    maxTotalBytes: integer('max_total_bytes', { mode: 'number' }),
    uploadedTotalBytes: integer('uploaded_total_bytes', { mode: 'number' }).notNull().default(0),
    maxDownloads: integer('max_downloads', { mode: 'number' }),
    accessCount: integer('access_count', { mode: 'number' }).notNull().default(0),
    lastAccessedAt: nullableDate('last_accessed_at'),
    expiresAt: nullableDate('expires_at'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: nowDate('created_at'),
  },
  (t) => [index('shares_owner_idx').on(t.ownerId)],
);

export const permissions = sqliteTable(
  'permissions',
  {
    id: uuidId(),
    fileId: text('file_id').references(() => files.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'cascade' }),
    granteeUserId: text('grantee_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    invitedById: text('invited_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<'viewer' | 'editor'>().notNull(),
    allowDownload: integer('allow_download', { mode: 'boolean' }).notNull().default(true),
    allowDelete: integer('allow_delete', { mode: 'boolean' }).notNull().default(false),
    createdAt: nowDate('created_at'),
  },
  (t) => [
    index('permissions_grantee_idx').on(t.granteeUserId),
    index('permissions_invited_by_idx').on(t.invitedById),
    index('permissions_folder_grantee_idx').on(t.folderId, t.granteeUserId),
    index('permissions_file_grantee_idx').on(t.fileId, t.granteeUserId),
  ],
);

export const activities = sqliteTable(
  'activities',
  {
    id: uuidId(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    status: text('status').$type<'success' | 'failure'>().notNull(),
    ip: text('ip'),
    metadata: text('metadata', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: nowDate('created_at'),
  },
  (t) => [index('activities_user_created_idx').on(t.userId, t.createdAt)],
);

export const syncJobs = sqliteTable(
  'sync_jobs',
  {
    id: uuidId(),
    storageAccountId: text('storage_account_id')
      .notNull()
      .references(() => storageAccounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').$type<'running' | 'completed' | 'failed'>().notNull(),
    changesCount: integer('changes_count', { mode: 'number' }).notNull().default(0),
    errorsCount: integer('errors_count', { mode: 'number' }).notNull().default(0),
    failedItemsJson: text('failed_items_json', { mode: 'json' })
      .$type<Array<{ id?: string; name?: string; error: string }>>()
      .notNull()
      .$defaultFn(() => []),
    startedAt: nowDate('started_at'),
    finishedAt: nullableDate('finished_at'),
  },
  (t) => [index('sync_jobs_account_idx').on(t.storageAccountId, t.startedAt)],
);

export const migrationJobs = sqliteTable(
  'migration_jobs',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    sourceAccountId: text('source_account_id')
      .notNull()
      .references(() => storageAccounts.id, { onDelete: 'restrict' }),
    destinationAccountId: text('destination_account_id')
      .notNull()
      .references(() => storageAccounts.id, { onDelete: 'restrict' }),
    status: text('status').$type<MigrationJobStatus>().notNull().default('queued'),
    bytesCopied: integer('bytes_copied', { mode: 'number' }).notNull().default(0),
    totalBytes: integer('total_bytes', { mode: 'number' }).notNull(),
    destUploadId: text('dest_upload_id'),
    destProviderFileId: text('dest_provider_file_id'),
    deleteSourceAfterVerify: integer('delete_source_after_verify', { mode: 'boolean' })
      .notNull()
      .default(true),
    errorMessage: text('error_message'),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
    finishedAt: nullableDate('finished_at'),
  },
  (t) => [
    index('migration_jobs_user_status_idx').on(t.userId, t.status),
    index('migration_jobs_file_status_idx').on(t.fileId, t.status),
  ],
);

export const routingRules = sqliteTable(
  'routing_rules',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    priority: integer('priority', { mode: 'number' }).notNull().default(100),
    isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(true),
    matchFolderId: text('match_folder_id').references(() => folders.id, { onDelete: 'set null' }),
    matchMimePrefix: text('match_mime_prefix'),
    matchExtension: text('match_extension'),
    minSizeBytes: integer('min_size_bytes', { mode: 'number' }),
    maxSizeBytes: integer('max_size_bytes', { mode: 'number' }),
    targetAccountId: text('target_account_id').references(() => storageAccounts.id, {
      onDelete: 'set null',
    }),
    policyOverride: text('policy_override').$type<RoutingPolicy>(),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [index('routing_rules_user_priority_idx').on(t.userId, t.priority)],
);

export const webhooks = sqliteTable(
  'webhooks',
  {
    id: uuidId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    secretEncrypted: text('secret_encrypted').notNull(),
    eventsJson: text('events_json', { mode: 'json' })
      .$type<WebhookEventType[]>()
      .notNull()
      .default([]),
    isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(true),
    lastStatusCode: integer('last_status_code', { mode: 'number' }),
    lastDeliveredAt: nullableDate('last_delivered_at'),
    createdAt: nowDate('created_at'),
    updatedAt: nowDate('updated_at'),
  },
  (t) => [index('webhooks_user_idx').on(t.userId)],
);

export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: uuidId(),
    webhookId: text('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text('event').$type<WebhookEventType>().notNull(),
    status: text('status').$type<'success' | 'failure'>().notNull(),
    responseCode: integer('response_code', { mode: 'number' }),
    errorMessage: text('error_message'),
    durationMs: integer('duration_ms', { mode: 'number' }).notNull().default(0),
    createdAt: nowDate('created_at'),
  },
  (t) => [index('webhook_deliveries_webhook_created_idx').on(t.webhookId, t.createdAt)],
);
