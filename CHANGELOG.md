# Changelog

All notable changes to AkaiDrive are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Release headings reflect the product release versions tracked in `AkaiDrive.md` and git history.

## [Unreleased]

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
