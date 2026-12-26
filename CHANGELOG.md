# Changelog

All notable changes to AkaiDrive are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Release headings reflect the product release versions tracked in `AkaiDrive.md` and git history.

## [Unreleased]

### Added
- **P1 D1 Index Migration `0003_wild_alex_power.sql`**: added 10 indexes covering Cron sweeps, permissions, folder/file lookups, and migrations (`uploads_status_expires_idx`, `files_status_purge_idx`, `files_folder_status_idx`, `folders_deleted_at_idx`, `sessions_expires_at_idx`, `password_reset_tokens_expires_at_idx`, `permissions_invited_by_idx`, `permissions_folder_grantee_idx`, `permissions_file_grantee_idx`, `migration_jobs_file_status_idx`).
- **Hardening Regression Suite** (`apps/api/src/__tests__/hardening.test.ts`): expanded Vitest suite to `19` test files / `185` tests verifying SSRF edge ranges (incl. `192.88.99.0/24`, `2001:db8::/32`, `100::/64`), drop-zone patch/cancel/idempotency protections, `expectedSizeBytes` chunk enforcement, expired drop-zone budget refunds, `cancelUpload` atomicity, duplicate registration `409`, bounded streaming reads, `GET /api/uploads` column projection, `PATCH /api/files/:id` field stripping, non-HTTPS OAuth `redirectUri` rejection, Google Drive `429` retry + `401` refresh-once recovery, global security/`X-Request-Id` headers, unsafe HTML/XML preview exclusion, password-reset TOCTOU rejection, hex validation, and schema indexes.
- **Scheduled Quota & Health Monitoring** (`apps/api/src/services/quota-monitor.ts`): `refreshStaleAccountQuotas` rotates stale Drive quota checks (`6h` staleness, `3` accounts/run, excluding `auth_expired` and backing off recent errors) in the 15-minute Cron trigger, with `24h`-debounced `storage.low_quota` (`lowSpaceAlertPct`, default `90%`) and `storage.auth_expired` alerts.
- **Automatic Upload Failover & Shared Chunk Uploader** (`apps/web/src/lib/chunk-uploader.ts`, `apps/api/src/services/uploads.ts`, `apps/api/src/services/routing.ts`): auto-routed uploads retry on eligible fallback Drive accounts via `excludeAccountIds` while strictly honoring manual destination pins.
- **Checksum Duplicate Detection & Advisor** (`apps/api/src/services/duplicates.ts`): added `GET /api/files/duplicates`, `POST /api/files/check-duplicate`, index `files_user_checksum_size_idx`, and Duplicate Advisor UI in `FilesPage`.
- **Reverse Share Drop-Zones, Download Limits & Share Analytics** (`apps/api/src/routes/shares.ts`, `apps/web/src/pages/PublicSharePage.tsx`): added upload-only `/r/:token` drop-zones (`POST /api/public/requests/:token/init`, `PUT .../chunk/:uploadId`, `POST .../cancel/:uploadId`) with `maxFileSizeBytes` / `maxTotalBytes` atomic budget enforcement, `maxDownloads`, `accessCount`, and `lastAccessedAt`.
- **Scoped API Keys & Chunked CRUD Developer API v1** (`apps/api/src/routes/api-v1.ts`, `apps/web/src/pages/ApiKeysPage.tsx`): added `scopesJson` (`files:read`, `files:write`, `files:delete`), optional `scopedFolderId`, `POST /api/v1/uploads/init`, `PUT /api/v1/uploads/:id/chunk`, `GET /api/v1/files`, `GET /api/v1/files/:id/content`, `DELETE /api/v1/files/:id`, and `POST /api/v1/folders`.
- **Cross-Account Streaming File Migration & Drive Evacuation** (`apps/api/src/services/migrations.ts`, `apps/api/src/routes/migrations.ts`, `apps/api/src/routes/storage.ts`): added `migration_jobs` table, `/api/migrations/*` (`POST /`, `GET /`, `POST /:id/step`, `POST /:id/cancel`), and `POST /api/storage-accounts/:id/evacuate` streaming `16 MiB` chunks with `sizeBytes` verification prior to atomic D1 swap.
- **Folder Uploads & Zero-Buffer ZIP Store Downloads** (`apps/api/src/lib/zip-stream.ts`): added `POST /api/folders/ensure-path`, `GET /api/folders/:id/download`, `POST /api/files/download-zip`, and `GET /api/public/shares/:token/download-zip` using ZIP STORE (method `0`, IEEE 802.3 CRC-32, `200` files / `2 GiB` cap) with D1 `IN` query chunking (`50` IDs/batch).
- **Conditional Routing Rules & Background Drive Sync** (`apps/api/src/services/routing-rules.ts`, `apps/api/src/routes/routing-rules.ts`, `apps/api/src/services/sync.ts`): added `routing_rules` table, `/api/routing-rules/*` (folder/MIME/extension/size overrides), and Cron-rotated `runScheduledSyncs` (`1h` staleness, `1` account/run).
- **Signed Outbound Webhooks** (`apps/api/src/services/webhooks.ts`, `apps/api/src/routes/webhooks.ts`): added `webhooks` and `webhook_deliveries` tables, `/api/webhooks/*` CRUD/test/deliveries endpoints, `HMAC-SHA256` `X-AkaiDrive-Signature` signing, and delivery pruning (`50`/webhook) for `file.uploaded`, `upload.failed`, `sync.conflict`, `storage.auth_expired`, `storage.low_quota`, and `request.uploaded`.
- **Schema Migration `0002_parallel_the_captain.sql`**: added `migration_jobs`, `routing_rules`, `webhooks`, and `webhook_deliveries` (`18` D1 tables total), plus columns on `api_keys`, `shares`, `storage_accounts`, and `files_user_checksum_size_idx`.
- Expanded Vitest suite to `18` test files / `168` tests (including real SQLite recursive CTE verification and Google Drive `login_hint` / missing-`refresh_token` OAuth regression tests in `sharing-and-fixes.test.ts`, independent webhook alert tests in `quota-monitor.test.ts`, and Cron `waitUntil` + D1 `IN` chunking regression tests in `api-v1.test.ts`). Note: Feature #8 (S3-compatible / multi-cloud adapter) is removed from the roadmap (`ProviderType = 'google_drive'`).

### Changed
- **Google Drive Reconnect UX** (`apps/web/src/pages/StorageAccountsPage.tsx`, `apps/api/src/routes/auth.ts`): rendered the **Reconnect** button for both `auth_expired` and `disconnected` Drive accounts, appended `login_hint` with the account email, and forwarded validated `login_hint` values in `GET /api/auth/google/start?mode=connect_drive`.
- Replaced the in-memory folder scan in `getUserAccessForFolder` (`apps/api/src/services/sharing.ts`) with a cycle-safe, depth-32-capped SQLite `WITH RECURSIVE` CTE preserving exact permission inheritance precedence (`owner` > closest non-null grant, `editor` > `viewer`, active owner folders only).
- Dispatched `storage.auth_expired` and `storage.low_quota` webhooks in `quota-monitor.ts` independently of `sendMail` succeeding, returning `false`, throwing, or missing owner email; `dispatchWebhookEvent` now returns the count of matching webhooks attempted so `lastAlertedAt` is stamped when either email or a webhook ran.

### Removed
- **Multi-Cloud / S3-Compatible Provider Roadmap**: removed S3-compatible and non-Google multi-cloud provider adapters from the product roadmap (`ProviderType` remains `'google_drive'`).

### Fixed
- **P0/P1 Security & Reliability Hardening**:
  - **P2 Quality, Security Headers, UX, A11y & Perf**: added global `X-Request-Id`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and production `Strict-Transport-Security` headers plus cached/normalized CORS origins in `app.ts`; logged rejected `scheduleBackground` promises in `config/env.ts`; preserved HTTP `416 RANGE_NOT_SATISFIABLE` on `/api/files/:id/content`, `/api/v1/files/:id/content`, and `/api/public/shares/:token/content`; added `120s` XHR timeout in `chunk-uploader.ts`; memoized `AuthContext`/`UploadContext` values; added `<video>`/`<audio>` `onError` fallbacks and `512 KB` text-truncation notice in `FilePreviewModal.tsx`; added mobile drawer `role="dialog"`, upload dock `role="region"` + per-file `role="progressbar"` + formatted ETA (`h`/`m`/`s`) in `Layout.tsx`, `role="alert"`/`aria-live="assertive"` for error toasts in `ToastContext.tsx`; added Vite `manualChunks` (`vendor-react`, `vendor-motion`, `vendor-icons`); aligned `.env.example`, `apps/web/.dev.vars.example`, and `README.md` (`/api/uploads/*` no longer claims a `retry` route).
  - Included active `migration_jobs` remaining bytes (`totalBytes - bytesCopied`) in destination reservation accounting across both `routing.ts` and `migrations.ts` (chunked `<= 50` IDs); added idempotent `GET`/`HEAD`/`DELETE` `429`/`5xx` retry (respecting `Retry-After` capped at `2s`) and single `401` token refresh-and-retry in `GoogleDriveAdapter.driveFetch`; added best-effort Google OAuth token revocation plus active `uploads` and `migration_jobs` cancellation inside `DELETE /api/storage-accounts/:id`; skipped `share.accessed` activity row inserts on subfolder browse requests in `GET /api/public/shares/:token`.
  - Updated `package.json` `db:migrate:local` D1 ID to match `apps/web/cloudflare.config.ts` (`39ca2c3a-59e4-4d0c-bda1-f304015d8d78`).
  - Added `serializeFileRow` projections on `PATCH /api/files/:id`, `DELETE /api/files/:id`, `POST /api/files/:id/restore`, and `POST /api/files/:id/resolve-conflict` (omitting `providerFileId`, `providerEtag`, `checksum`); enforced HTTPS on `PUT /api/admin/settings/google-oauth` `redirectUri` (allowing localhost HTTP only outside production).
  - Added `rateLimit()` guards to `/api/v1/*`, `POST /api/v1/uploads`, `GET /api/public/shares/:token`, `GET /api/public/shares/:token/content`, `POST /api/storage-accounts/request-access`, `:id/test`, `:id/refresh-quota`, `:id/sync`, `GET /api/folders/:id/download`, `POST /api/files/download-zip`, `GET /api/files/duplicates`, `POST /api/files/check-duplicate`, `POST /api/migrations`, and `GET /api/auth/google/start|callback`.
  - Isolated per-file errors inside `setFilesTrashedOnProvider` (only trashing in D1 files whose remote trash succeeded or whose account is disconnected, returning `failed` count on bulk delete), persisted `lastRoundRobinAccountId` to `routing_state` in `enqueueFileMigrations`, and collapsed `finalizeUploadRecord` into one atomic `db.batch` (`INSERT ... ON CONFLICT DO NOTHING`, conditional `changes() > 0` quota bump, and `uploads` completion) to close the crash window.
  - Projected safe columns only on `GET /api/uploads` (omitting `providerUploadId`, `providerKey`, `partsJson`, `idempotencyKey`); validated hex chars in `hexToBytes`; added `192.88.99.0/24`, `2001:db8::/32`, and `100::/64` SSRF blocks; hardened `sendMail` with HTTPS validation, `10s` timeout, and `redirect: 'manual'` (allowing Apps Script `script.googleusercontent.com` GET follow without forwarding the secret/body).
  - Atomically claimed `passwordResetTokens` (`usedAt IS NULL`) before updating passwords and revoked active `apiKeys` on password reset and password change; suppressed duplicate `request-access` admin emails when already `pending` for the same email.
  - Excluded `text/html`, `text/xml`, and `application/xhtml+xml` from `getPreviewKind`/`isInlinePreviewable` (`'other'`) while keeping `buildFileStreamResponse` rewriting unsafe MIMEs to `text/plain; charset=utf-8` + `CSP: sandbox`.
  - Fixed race conditions and D1 limits: reclaimed stale `verifying` migration leases (`5m` TTL), chunked `inArray` in `routing.ts`/`migrations.ts`, chunked `db.batch` in `DELETE /api/folders/:id` and `refundAccountQuotas`, gated permanent-delete quota refunds on `.returning()` rows, guarded `sync.ts` conflict resolution with `status = 'conflict'` and `storageAccounts` updates against overwriting concurrent states in `sync.ts` and `quota-monitor.ts`, and isolated every Cron task in `worker.ts` inside its own `try/catch`.
  - Hardened Google Drive/OAuth clients with per-account refresh coalescing, `googleapis.com` host allowlisting for resumable upload URLs, truncated upstream error bodies, and timeouts (`15s` OAuth / `30s` Drive metadata, leaving streaming downloads untimed).
  - Fixed frontend P0/P1 bugs: `formatRelativeTime` future dates (no longer `"Expires Just now"`) and invalid/negative guards; `AuthContext` only logs out on `401`; `LoginPage`/`StorageAccountsPage` allowlist `?error=` query strings and strip `?token=` after reset; `ShareModal`/`PublicSharePage` set `autoComplete="new-password"`/`"off"`; `UploadContext`/`FilesPage`/`StorageAccountsPage` warn on `beforeunload` and abort migration/evacuation loops on unmount; `FilesPage` guards stale `loadFiles` responses, surfaces `loadMeta` errors, and ignores paste inside inputs/dialogs.
- **Drop-Zone & Upload Reliability**: refunded `shares.uploadedTotalBytes` when `cleanupExpiredUploads` or `reconcileStaleUploads` expire abandoned `req:<shareId>:*` uploads; validated `fileName`, `expectedSizeBytes`, and `expiresAt` on drop-zone `/init` idempotency reuse (`409 IDEMPOTENCY_CONFLICT`); checked soft-deleted drop-zone folders on `/chunk`; enforced `startByte + chunkLength <= expectedSizeBytes` (`413 FILE_TOO_LARGE`) on authenticated chunk uploads even when `MAX_UPLOAD_SIZE=0`.
- **Upload State Machine Races**: guarded `processUploadChunk` non-final and transient-error updates with `status = 'processing'`, guarded `failUploadSession` with `status != 'completed'`, and claimed `cancelUpload` atomically with `status NOT IN ('processing', 'completed', 'failed', 'cancelled')` before best-effort provider abort (returning `409 UPLOAD_CONFLICT` while processing).
- **Frontend Drop-Zone & Upload Queue Fixes** (`apps/web/src/pages/PublicSharePage.tsx`, `apps/web/src/context/UploadContext.tsx`): added `dragCounterRef` flicker-free drag overlay, directory drop rejection, `MAX_CONCURRENT=3` request upload queue, client-side in-flight budget tracking, stale `uploadId` clearing on failover, eliminated double-POST `/cancel` calls on abort, guarded completion against concurrent cancellation, reset progress on retry, replaced `tasks` closure reads with `tasksRef`, and used `crypto.randomUUID()` for `localId`.
- Rejected Google Drive OAuth callbacks in `apps/api/src/routes/auth.ts` when both `tokens.refresh_token` and the existing account's stored `refreshToken` are empty, redirecting to `/storage?error=...` with instructions to revoke and reconnect instead of silently saving `status: 'connected'`.
- Passed `(promise) => ctx.waitUntil(promise)` into `runWithEnv` in `apps/api/src/worker.ts` `scheduled()` so Cron background work (`sync.conflict` webhooks and other `scheduleBackground` tasks) is retained until completion.
- Chunked `inArray` queries via `chunkIds` (`50` IDs/batch) in `DELETE /api/folders/:id`, `POST /api/files/bulk`, and `fetchAccountMap` (`apps/api/src/routes/files.ts`) to stay below D1's 100-bind-parameter limit.

### Security
- Hardened `POST /api/public/requests/:token/cancel/:uploadId` to return `409 UPLOAD_CONFLICT` while `status === 'processing'` (closing a budget-refund race bypass), clamped `allowDownload` to `false` when patching `mode === 'upload'` shares, bounded unknown-length chunk bodies incrementally via shared `readBodyBounded` (preventing Workers RAM exhaustion when `Content-Length` is omitted), switched OAuth state nonce checks to `timingSafeEqualBytes`, handled concurrent duplicate registration `UNIQUE` errors with `409 CONFLICT`, and extended webhook SSRF blocking to `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `2002::/16` (6to4), and `2001::/32` (Teredo).
- Enforced SSRF validation on outbound webhooks (HTTPS only, no credentials, `redirect: 'manual'`, blocks loopback/private/link-local/metadata IPv4/IPv6 and obfuscated numeric hosts) and encrypted webhook signing secrets at rest with `AES-256-GCM`.
- Restricted upload-mode drop-zone tokens (`mode: 'upload'`) from reading `GET /api/public/shares/:token/content` or `download-zip`, rate-limited public request/ZIP routes, and rejected `..`/absolute path segments in `POST /api/folders/ensure-path` and ZIP entry sanitization.
- Preserved source Drive objects during cross-account migrations until destination `sizeBytes` verification and atomic D1 `db.batch` swap succeed, and cleared/revoked `api_keys` pinned to expired folders before hard deletion in Cron purge.

### Added
- Pre-paint `akaidrive_theme` initialization script with `prefers-color-scheme` fallback in `apps/web/index.html` and surface/utility tokens (`.surface-card`, `.surface-muted`, `.table-head`, `.input-field`, `.safe-pt`, `.safe-pb`) in `apps/web/src/index.css`.
- Shared UI primitives in `apps/web/src/components/ui/` (`Button`, `Badge`, `EmptyState`, `PageHeader`, `SkeletonBlock`, `TableSkeleton`, `CardGridSkeleton`, `DropdownMenu`, `Alert`), SPA `ErrorBoundary`, global `ToastContext` (`z-[60]`, `aria-live="polite"`), and pure helpers in `apps/web/src/lib/ui-helpers.ts` (`formatActivityAction`, `formatActivitySummary`, `buildFolderPathOptions`, `copyToClipboard`).
- Skip-to-content link, `<MotionConfig reducedMotion="user">`, modal focus trapping/scroll lock/ARIA dialog semantics, WAI-ARIA tabs/menus/combobox, `aria-live="polite"` upload status announcements, and `htmlFor`/`id` bindings across `apps/web`.
- `copy()` support on the storage provider interface and `GoogleDriveAdapter` (`apps/api/src/providers/types.ts`, `apps/api/src/providers/google-drive.ts`) for duplicating files on Google Drive.
- Expanded regression test coverage across `audit-fixes.test.ts`, `security-and-recovery.test.ts`, and `sharing-and-fixes.test.ts`, bringing the Vitest suite from `9` files / `41` tests to `9` files / `49` tests.

### Changed
- Unified all 12 web pages and shared components onto the `zinc` + `#09090b` design system, reserving `.glass-panel` blur for floating chrome/modals, using `/logo.png` consistently across shell/auth/public-share/legal pages, and standardizing canonical route labels (`Google Drives`, `Shared`, `Activity`).
- Grouped sidebar navigation (`Workspace`, `Infrastructure`, `Developer & Account`) with `h-14` aligned header/sidebar chrome, moved the floating Upload Dock to `z-[25]` (below mobile sidebar `z-40`, modals `z-50`, and toasts `z-[60]`) with a collapsed aggregate progress bar, and upgraded `CommandPalette` to include `Activity`, Arrow/Enter navigation, and live `/files?q=` sync.
- Consolidated `DashboardPage` to a single `Pool Capacity` hero, 4 KPI cards (`Known Capacity`, `Available Space`, `Managed Files`, `Google Drives`), `Connected Google Drives` grid, and humanized `Recent Activity` feed; removed the SVG donut chart.
- Upgraded `FilesPage` with unified `DropdownMenu` actions (`Move` parity), touch-visible triggers, collapsible mobile filters, `dragCounterRef` flicker-free drag overlay, and `buildFolderPathOptions` Move modal.
- Upgraded `SharedPage` and `PublicSharePage` with `folderTrail` breadcrumbs (scoped per token with stale-load aborts), confirmation dialogs, dark `<pre>` text preview (replacing iframe text previews), and theme toggle.
- Upgraded `StorageAccountsPage` (decluttered cards, `DropdownMenu`, priority hint, sync history loading), `ActivityPage` (humanized labels, expandable formatted JSON details), `ApiKeysPage` (revoke confirmation, empty state, skeleton, `copyToClipboard` fallback), and `SettingsPage` (WAI-ARIA tabs: `Profile & Routing`, `Security`, admin-only `Administration` with pending Drive badge).
- Enforced a minimum `8`-character password (up from `4`) for public share links in both API validation (`apps/api/src/routes/shares.ts`) and `ShareModal.tsx`.
- Changed `files_storage_provider_id_idx` in `apps/api/src/db/schema.ts` to a `uniqueIndex` on `(storage_account_id, provider_file_id)`, generated Drizzle migration `apps/api/drizzle/0001_yummy_speed_demon.sql`, and applied it to local (`11111111-1111-4111-8111-111111111111`) and remote production (`akaidrive`) D1 databases after verifying zero duplicate rows.
- Updated `save_both` conflict resolution in `apps/api/src/services/sync.ts` to create an independent provider copy via `adapter.copy(...)` instead of pointing two DB rows at the same `providerFileId`.
- Added `awaited` Cache API writes in `apps/api/src/lib/rate-limit.ts` (replacing background `scheduleBackground` writes).
- Clarified server-side `DEFAULT_UPLOAD_CHUNK_SIZE = 8 MiB` rationale in `apps/api/src/services/chunker.ts` and removed the redundant `X-File-Size` header from the cURL snippet in `apps/web/src/pages/ApiKeysPage.tsx`.
- Updated `UploadContext.tsx` retry flow to clear `cancelledRef`, reset `uploadId`, and best-effort cancel the previous upload session before re-queueing.

### Fixed
- Handled partial failures in `RecycleBinPage` bulk permanent deletes with clear toast feedback, fixed drag-and-drop overlay flicker on `DashboardPage` and `FilesPage` via `dragCounterRef`, fixed `ToastContext` auto-dismiss timer races on child mount effects, and scoped `PublicSharePage` folder state to the active share token with abortable loads.
- Portaled `Modal` and `FilePreviewModal` into `document.body` so dialogs render above the Upload Dock and sidebar, fixed `autoFocus` focus-restoration capture on `Escape`/close, moved `ToastContext` to top-right below the sticky header (preventing overlap with the Upload Dock), fixed sibling card hover stacking (`hover:z-10 focus-within:z-20`), hid the closed mobile drawer below `lg` (`invisible lg:visible`), added `PublicSharePage` header/theme toggle on error & locked views plus subfolder error recovery, guarded `SharedPage` upload completion refreshes with `browsingFolderIdRef`, enlarged compact mobile touch targets (toast dismiss, Upload Dock controls, public share actions), and eliminated horizontal clipping in the mobile `/api-keys` table.
- Scoped `DELETE /api/folders/:id` provider trashing to the folder owner's files (`eq(files.userId, userId)`) and detached collaborators' files to root (`folderId: null`) inside the same `db.batch` so deleting a folder never trashes or hides another user's Drive file (`apps/api/src/routes/files.ts`).
- Moved the `round_robin` cursor upsert in `reserveDestinationAndCreateUpload` after the oversubscription backoff check so backed-off accounts do not advance `lastRoundRobinAccountId` (`apps/api/src/services/routing.ts`).
- Guarded `finalizeUploadRecord` quota updates with `changes() > 0` inside `db.batch` and skipped quota deduction when a file already exists, preventing double quota subtraction under concurrent finalization (`apps/api/src/services/uploads.ts`).
- Added `.onConflictDoNothing()` on `files` inserts in `syncStorageAccount` and `finalizeUploadRecord` (with refetch on conflict) so concurrent sync/upload races do not fail batches or stall uploads (`apps/api/src/services/sync.ts`, `apps/api/src/services/uploads.ts`).
- Atomically claimed `save_both` conflict rows, batched copy insertion with quota accounting, and rolled back conflict state (plus best-effort remote copy cleanup) on batch failure (`apps/api/src/services/sync.ts`).
- Skipped Google Drive calls in `reconcileStaleUploads` for `disconnected` accounts so empty credentials do not overwrite status to `auth_expired`, and failed expired uploads directly (`apps/api/src/services/uploads.ts`).
- Added a 10-minute stale `syncing` lease in `syncStorageAccount` and a scheduled `recoverStaleSyncs()` pass in the 15-minute Cron trigger so crashed syncs cannot permanently lock an account (`apps/api/src/services/sync.ts`, `apps/api/src/worker.ts`).
- Atomically claimed chunk upload slots (`status: 'processing'`) for both `queued` and `uploading` sessions before calling Google Drive, preventing overlapping retries from racing on the same offset (`apps/api/src/services/uploads.ts`).
- Added regression tests covering all review fixes (`9` test files / `60` tests total).
- Prevented concurrent duplicate sync runs via atomic status claiming (`status !== 'syncing'` and `status !== 'disconnected'`) and cleared `syncCursor` when disconnecting or reconnecting a disconnected Google Drive account (`apps/api/src/services/sync.ts`, `apps/api/src/routes/storage.ts`, `apps/api/src/routes/auth.ts`).
- Prevented remote file deletion and double quota refunds when deleting or cron-purging a `files` row whose `(storage_account_id, provider_file_id)` is still referenced by another row (`apps/api/src/routes/files.ts`, `apps/api/src/worker.ts`).
- Fixed concurrent upload quota reservation ordering in `apps/api/src/services/routing.ts` by scoping overlap checks deterministically by `(createdAt, id)` and hardened `initiateUpload` deduplication when an existing record is still `preparing`.
- Restricted `cleanupExpiredUploads` to zero-byte/queued/preparing rows so partial uploads (`uploadedBytes > 0`) are reconciled solely by `reconcileStaleUploads`, and handled expired auth failures cleanly on stale uploads (`apps/api/src/services/uploads.ts`).
- Filtered `getUserAccessForFolder` queries to non-null folder permissions and non-deleted owner folders (`apps/api/src/services/sharing.ts`).

### Removed
- Removed dead `animate-float-*` animation classes and legacy `slate-*` / `#050816` styling across `apps/web/src/`.
- Removed dead duplicate-file reference checks (`hasOtherFileReference`, `remoteDeletedKeys`, `otherRefs`/`sharedElsewhere`) from single/bulk permanent deletes and cron recycle-bin purge now that `files_storage_provider_id_idx` enforces uniqueness on `(storage_account_id, provider_file_id)` (`apps/api/src/routes/files.ts`, `apps/api/src/worker.ts`).

### Security
- Required Google OAuth `email_verified === true` (rejecting missing/undefined claims) before matching or creating an account (`apps/api/src/routes/auth.ts`).
- Added `rateLimit` to `GET /api/auth/verify-email` (`20` / `5` min) and `POST /api/auth/reset-password` (`10` / `5` min) (`apps/api/src/routes/auth.ts`).
- Added `rateLimit` (`10` requests / `5` min) to `POST /api/auth/change-password` and atomically revoked all other active sessions for the user in the same `db.batch` as the password update (`apps/api/src/routes/auth.ts`).
- Hardened Google OAuth email collision handling in `apps/api/src/routes/auth.ts`: refuse linking to verified password accounts, and when claiming an unverified password account clear `passwordHash`, revoke existing sessions, and mark email verified atomically via `db.batch`.
- Enforced parent folder ownership checks on folder moves and blocked non-owners from moving files to root or into another user's folder (`apps/api/src/routes/files.ts`).
- Expanded unsafe inline MIME detection (including XML/`+xml` types) and added `Content-Security-Policy: sandbox` for non-PDF inline responses in `apps/api/src/services/sharing.ts`, plus `sandbox=""` on text preview iframes in `apps/web/src/pages/PublicSharePage.tsx`.

### Added
- Regression tests covering inline preview MIME/CSP sanitization, Google OAuth account-linking refusal, `save_both` Drive copying, cross-owner file moves, invalid folder `parentId` moves, concurrent/disconnected sync rejection, duplicate `preparing` idempotency keys, and expired `isAuthExpiredError` reconciliation (`9` test files / `49` tests total).

### Changed
- `resolveConflict(..., 'save_both')` now duplicates the remote file via Google Drive's `files.copy` endpoint (`GoogleDriveAdapter.copy`) so both rows own distinct `providerFileId`s.
- Deterministic `(createdAt, id)` tie-breaking in upload quota reservation checks to prevent concurrent double-eviction livelocks.
- `UploadContext.retryTask` now cancels any previous `uploadId` before starting a fresh upload attempt, preventing leaked 1-hour reservations.
- Deduplicated cron recovery logic so `reconcileStaleUploads` owns partial uploads (`uploadedBytes > 0`) and `cleanupExpiredUploads` handles only `queued`/`preparing` or `uploadedBytes = 0`.
- Narrowed `getUserAccessForFolder` to select only folder permissions and non-deleted owner folders (with a `shortcut:` note for a future recursive CTE).
- Raised minimum public share link password length from `4` to `8` characters in `POST /api/shares`, `PATCH /api/shares/:id`, and `ShareModal`.
- Updated `DEFAULT_UPLOAD_CHUNK_SIZE` comment in `chunker.ts` to drop stale S3 references and removed the unused `X-File-Size` header from the `ApiKeysPage` cURL snippet.

### Fixed
- `PATCH /api/folders/:id` now verifies destination `parentId` exists, is not deleted, and belongs to the caller (`404` otherwise).
- `syncStorageAccount` atomically claims sync locks (`status != 'syncing' AND status != 'disconnected'`), and disconnecting/reconnecting a Drive clears `syncCursor` so previously synced files are re-indexed instead of stuck `missing`.
- `files_storage_provider_id_idx` updated to a `uniqueIndex` in `apps/api/src/db/schema.ts` (requires generating and applying a D1 migration after deduplicating any legacy `save_both` rows).
- Cron loops wrap `createProviderAdapter` inside `try/catch` and fail expired uploads on permanent `isAuthExpiredError` so one broken account cannot stall cleanup or recycle-bin purging.
- Duplicate `idempotencyKey` requests received while the first upload is still in `preparing` now return `PROVIDER_UNAVAILABLE` instead of creating a second orphaned Drive upload session.

### Security
- `buildFileStreamResponse` now checks both `resolvedMime` and upstream `result.contentType` against active markup types (`text/html`, `application/xhtml+xml`, `image/svg+xml`, `text/xml`, `application/xml`, `*+xml`), forces `text/plain; charset=utf-8`, adds `Content-Security-Policy: sandbox` on non-PDF inline responses, and `PublicSharePage` sets `sandbox=""` on text iframes.
- Google OAuth login callback no longer silently links a Google identity to an existing verified password account, and clears `passwordHash` and sessions when reclaiming an unverified squatted account.
- `PATCH /api/files/:id` blocks cross-owner moves and forbids non-owner editors from moving files to root (`folderId: null`).
- Single/bulk permanent deletes and cron recycle-bin purge now verify no other `files` row references the same `(storageAccountId, providerFileId)` before deleting remotely or refunding quota (and deduplicate refs in bulk deletes).
- `rateLimit` now awaits `cache.put(...)` directly (with a `shortcut:` comment noting Cache API's per-PoP non-atomic limit).

## [2.1.0] - 2026-12-07

### Added
- Audit regression test suite (`apps/api/src/__tests__/audit-fixes.test.ts`), bringing the verified suite to `9` test files / `41` tests in `README.md` and `AkaiDrive.md`.

### Changed
- Refreshed the web UI to a minimalist zinc glass/bento theme with Tailwind CSS v4, updated `Layout`, `DashboardPage`, `FilesPage`, and `StorageAccountsPage`, and documented the updated visual system.
- Improved mobile layout and responsiveness across web app components and `SharedPage` tabs.
- Updated `README.md` and `AkaiDrive.md` to version 2.1 to match the implemented Cloudflare Workers + D1 architecture.

### Removed
- Removed unused `CloudCore3D.tsx` and `TiltCard.tsx` components and their related frontend dependencies from `apps/web`.

### Security
- Implemented security, Google Drive sync, upload routing, and upload handling audit fixes across `apps/api` and `apps/web` (`auth`, `files`, `shares`, `storage`, `uploads`, `routing`, `sharing`, `sync`, `google-drive` provider, `worker`, `Modal`, `UploadContext`, and `LoginPage`).

## [2.0.0] - 2026-12-04

### Added
- Initial production release of AkaiDrive on **Cloudflare Workers + Static Assets + D1 + Cron** (`https://cloudex.eu.cc`), replacing VPS disk buffering with zero-disk edge streaming.
- **Smart Upload Routing** supporting `most_available`, `round_robin`, and `priority` policies, per-user reserve thresholds (`minFreeReserveBytes`), and live capacity reservations across concurrent uploads.
- **Chunked Resumable Uploads** streaming `16 MiB` (`256 KiB`-aligned) slices through Hono Workers to Google Drive Resumable Uploads (`MAX_UPLOAD_SIZE=0`) with transient retries.
- **Virtual File & Folder Mesh** with nested virtual folders, search/filtering, type-coded file badges, inline media/code/PDF previews, HTTP Range streaming, `⌘K` command palette, bulk actions, and Recycle Bin auto-purge.
- **Authentication & Security** with email/password (`PBKDF2-SHA256`), Google OAuth sign-in, `AES-256-GCM` encrypted OAuth refresh tokens, HTTP-only `SameSite=Lax` sessions, CSRF Origin enforcement, and Cloudflare Cache API rate limiting (`429`).
- **Sharing & RBAC** including public share links (optional password, expiry, download toggle), private folder/file permissions (`viewer` / `editor` with recursive inheritance), admin user management, and Google Drive access approvals.
- **Developer Upload API** with SHA-256 hashed bearer API keys (`akd_live_...`) and `POST /api/v1/uploads`.
- **Sync, Cron & Email** with on-demand Google Drive change-cursor sync, conflict detection, 15-minute Cron Trigger (`*/15 * * * *`) for `reconcileStaleUploads`, `cleanupExpiredUploads`, and `purgeExpiredRecycleBin`, and Google Apps Script transactional email webhook.
- **Database & Shared Workspace** using Cloudflare D1 with Drizzle ORM (`14` tables), `@akaidrive/shared` TypeScript contract, and `cf` CLI deployment workflow.
