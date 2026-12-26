# AkaiDrive Tier 1 & Tier 2 Product Roadmap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Tier 1 (P0/P1) and Tier 2 (P1/P2) enhancements—scheduled quota/health monitoring, automatic upload failover, checksum duplicate detection, reverse share drop-zones, full scoped/chunked Developer API v1, cross-account file migration & evacuation, folder upload + streaming ZIP download, conditional routing rules + background sync, and signed outbound webhooks—while intentionally skipping Feature #8 (S3-Compatible Adapter).

**Architecture:** Preserve AkaiDrive's zero-disk Cloudflare Workers + Hono + D1 (Drizzle ORM) + React 18 SPA architecture with zero new runtime npm dependencies. Land all additive schema changes in a single forward-only Drizzle migration (`0002_*.sql`), implement focused backend services and routes under `apps/api/src/`, expose clean UI workflows reusing `apps/web/src/components/ui/*` primitives and a shared `chunk-uploader.ts` helper, and keep every heavy operation chunked or rotated on Cron to respect Workers Free (`10 ms` CPU, `128 MB` RAM, `100 MB` request cap).

**Tech Stack:** TypeScript 5.7, Hono 4, Drizzle ORM 0.38, Cloudflare Workers + D1 + Cron Triggers (`*/15 * * * *`), WebCrypto (`HMAC-SHA256`, `AES-256-GCM`, `SHA-256`), React 18, Vite 7, Tailwind CSS v4, Vitest 2.

**Spec:** Tier 1 & Tier 2 PM/Architect brainstorming recommendations from this conversation (Features #1, #2, #3, #4, #5, #6, #7, #9; **excluding Feature #8 S3-Compatible Adapter**).

---

## Out of Scope

- **Feature #8 — S3-Compatible Provider Adapter (R2 / Backblaze B2 / MinIO):** Explicitly removed from the roadmap per user instruction. Keep `ProviderType = 'google_drive'`.
- **Virtual ref-counted blob deduplication:** Keep dedupe as safe deletion of redundant physical file rows (preserving the `files_storage_provider_id_idx` unique index).
- **Compressed ZIP archives (DEFLATE):** Use ZIP STORE mode (method `0`) only so Workers CPU stays near zero.
- **New npm dependencies:** Zero additions to `package.json` across all three workspaces.

## Global Constraints

- **Cloudflare Workers limits:** Stay within `100 MB` per-request body cap (`16 MiB` sequential chunks, `256 KiB`-aligned for Google Drive), `128 MB` RAM (zero full-file buffering), and `10 ms` CPU budget on Workers Free (rotate Cron work, avoid heavy compression/crypto).
- **D1 SQLite semantics:** Never use `BEGIN` / `COMMIT` transactions; use `db.batch([...])` and conditional `UPDATE ... WHERE ... RETURNING`. Never edit existing migrations (`0000_nice_ulik.sql`, `0001_yummy_speed_demon.sql`); add one new migration via `npm run db:generate`.
- **Security invariants:**
  - All secrets/webhook signing keys encrypted at rest with `encryptSecret` (`AES-256-GCM`).
  - Public endpoints rate-limited via `rateLimit(...)` and protected by password-unlock cookies where enabled.
  - Outbound webhook URLs must use HTTPS and block loopback/private/link-local/metadata IP ranges (SSRF guard).
  - Never delete a source Drive object during migration until the D1 `db.batch` swap succeeds.
- **Email quota:** Google Apps Script webhook caps at `100` emails/day; all automated alerts must be debounced (`24h` cooldown per account/condition).
- **UI conventions:** Match existing `zinc` + `#09090b` design system, `.surface-card` / `.input-field` / `components/ui/*` primitives, `ToastContext`, `aria-live="polite"`, and mobile responsiveness.
- **Mandatory docs gate (`AGENTS.md`):** Update `README.md`, `AkaiDrive.md`, and `CHANGELOG.md` in Task 11 before declaring completion.
- **Verification commands:** `npm run typecheck`, `npm test`, `npm run build`, and `npm run db:migrate:local`.

## Review Focus

1. **Alert storm on `*/15 * * * *` Cron:** A permanently full or `auth_expired` account must send at most one email per `24h` cooldown window (pinned in Task 2).
2. **Manual destination override during upload failover:** When a user explicitly selects Drive A, failover must **not** silently upload to Drive B without honoring the manual pin (pinned in Task 3).
3. **Upload-mode share token misuse:** A `mode: 'upload'` drop-zone token must reject `GET /api/public/shares/:token/content` and never expose existing files in the target folder (pinned in Task 5).
4. **Partial migration failure / checksum mismatch:** If a cross-account copy finishes with mismatched `sizeBytes` or throws before DB commit, the source Drive file must remain untouched and active (pinned in Task 7).
5. **ZIP path traversal & SSRF:** `ensure-path` must reject `..`/absolute segments and webhook URL validation must reject `http://`, `localhost`, `127.0.0.1`, `10.0.0.0/8`, `169.254.169.254`, `192.168.0.0/16`, `::1`, and credentials-in-URL (pinned in Tasks 8 and 10).

---

## File Structure

- **Modify:** `packages/shared/src/index.ts` — shared enums/types (`ApiKeyScope`, `ShareMode`, `MigrationJobStatus`, `WebhookEventType`, `RoutingRuleMatch`).
- **Modify:** `apps/api/src/db/schema.ts` + generated `apps/api/drizzle/0002_*.sql` — all additive schema columns, index, and 4 new tables (`migration_jobs`, `routing_rules`, `webhooks`, `webhook_deliveries`).
- **Modify:** `apps/api/src/types/hono.ts`, `apps/api/src/app.ts`, `apps/api/src/worker.ts`.
- **Create (API services):**
  - `apps/api/src/services/quota-monitor.ts` (Task 2)
  - `apps/api/src/services/duplicates.ts` (Task 4)
  - `apps/api/src/services/migrations.ts` (Task 7)
  - `apps/api/src/lib/zip-stream.ts` (Task 8)
  - `apps/api/src/services/routing-rules.ts` (Task 9)
  - `apps/api/src/services/webhooks.ts` (Task 10)
- **Create (API routes):**
  - `apps/api/src/routes/api-v1.ts` (Task 6)
  - `apps/api/src/routes/migrations.ts` (Task 7)
  - `apps/api/src/routes/routing-rules.ts` (Task 9)
  - `apps/api/src/routes/webhooks.ts` (Task 10)
- **Modify (API existing):**
  - `apps/api/src/middleware/auth.ts` (Task 6)
  - `apps/api/src/services/routing.ts` (Tasks 3, 9)
  - `apps/api/src/services/uploads.ts` (Tasks 3, 4, 5, 10)
  - `apps/api/src/services/sharing.ts` (Tasks 5, 11)
  - `apps/api/src/services/sync.ts` (Tasks 4, 9, 10)
  - `apps/api/src/routes/uploads.ts` (Task 3)
  - `apps/api/src/routes/files.ts` (Tasks 4, 8)
  - `apps/api/src/routes/shares.ts` (Tasks 5, 8)
  - `apps/api/src/routes/admin.ts` (Task 6)
  - `apps/api/src/routes/storage.ts` (Task 7)
- **Create (Web helper):** `apps/web/src/lib/chunk-uploader.ts` (shared `16 MiB` XHR chunk uploader used by `UploadContext.tsx` and `PublicSharePage.tsx`).
- **Modify (Web):** `UploadContext.tsx`, `FilesPage.tsx`, `ShareModal.tsx`, `SharedPage.tsx`, `PublicSharePage.tsx`, `ApiKeysPage.tsx`, `StorageAccountsPage.tsx`, `SettingsPage.tsx`.
- **Create (Tests):** `quota-monitor.test.ts`, `upload-failover.test.ts`, `duplicates.test.ts`, `file-requests.test.ts`, `api-v1.test.ts`, `migrations.test.ts`, `zip-stream.test.ts`, `routing-rules.test.ts`, `webhooks.test.ts` under `apps/api/src/__tests__/`.
- **Modify (Docs):** `README.md`, `AkaiDrive.md`, `CHANGELOG.md`.

---

### Task 1: Shared Types & Additive D1 Schema Migration

**Files:**
- Modify: `packages/shared/src/index.ts`
- Modify: `apps/api/src/db/schema.ts`
- Create: `apps/api/drizzle/0002_<generated>.sql` (via `npm run db:generate`)

**Interfaces:**
- Produces in `packages/shared/src/index.ts`:
  - `export type ApiKeyScope = 'files:read' | 'files:write' | 'files:delete';`
  - `export type ShareMode = 'view' | 'upload';`
  - `export type MigrationJobStatus = 'queued' | 'copying' | 'verifying' | 'completed' | 'failed' | 'cancelled';`
  - `export type WebhookEventType = 'file.uploaded' | 'upload.failed' | 'sync.conflict' | 'storage.auth_expired' | 'storage.low_quota' | 'request.uploaded';`
- Produces in `apps/api/src/db/schema.ts` (`18` total tables):
  - `storageAccounts`: add `lowSpaceAlertPct: integer('low_space_alert_pct', { mode: 'number' }).notNull().default(90)`, `lastAlertedAt: nullableDate('last_alerted_at')`.
  - `apiKeys`: add `scopesJson: text('scopes_json', { mode: 'json' }).$type<ApiKeyScope[]>().notNull().$defaultFn(() => ['files:write'])`, `scopedFolderId: text('scoped_folder_id').references(() => folders.id, { onDelete: 'set null' })`.
  - `shares`: add `mode: text('mode').$type<'view' | 'upload'>().notNull().default('view')`, `maxFileSizeBytes: integer('max_file_size_bytes', { mode: 'number' })`, `maxTotalBytes: integer('max_total_bytes', { mode: 'number' })`, `uploadedTotalBytes: integer('uploaded_total_bytes', { mode: 'number' }).notNull().default(0)`, `maxDownloads: integer('max_downloads', { mode: 'number' })`, `accessCount: integer('access_count', { mode: 'number' }).notNull().default(0)`, `lastAccessedAt: nullableDate('last_accessed_at')`.
  - `files`: add index `index('files_user_checksum_size_idx').on(t.userId, t.checksum, t.sizeBytes)`.
  - New table `migrationJobs` (`migration_jobs`): `id`, `userId`, `fileId` (FK `files.id` cascade), `sourceAccountId` (FK `storageAccounts.id` restrict), `destinationAccountId` (FK `storageAccounts.id` restrict), `status` (`MigrationJobStatus`), `bytesCopied` (default `0`), `totalBytes`, `destUploadId`, `destProviderFileId`, `deleteSourceAfterVerify` (bool default `true`), `errorMessage`, `createdAt`, `updatedAt`, `finishedAt`; index `(userId, status)`.
  - New table `routingRules` (`routing_rules`): `id`, `userId`, `name`, `priority` (int default `100`), `isEnabled` (bool default `true`), `matchFolderId` (nullable FK `folders.id` set null), `matchMimePrefix` (nullable text), `matchExtension` (nullable text), `minSizeBytes` (nullable int), `maxSizeBytes` (nullable int), `targetAccountId` (nullable FK `storageAccounts.id` set null), `policyOverride` (nullable `'most_available' | 'round_robin' | 'priority'`), `createdAt`, `updatedAt`; index `(userId, priority)`.
  - New table `webhooks`: `id`, `userId`, `name`, `url`, `secretEncrypted`, `eventsJson` (`$type<WebhookEventType[]>()`), `isEnabled` (bool default `true`), `lastStatusCode`, `lastDeliveredAt`, `createdAt`, `updatedAt`; index `(userId)`.
  - New table `webhookDeliveries` (`webhook_deliveries`): `id`, `webhookId` (FK `webhooks.id` cascade), `event`, `status` (`'success' | 'failure'`), `responseCode`, `errorMessage`, `durationMs`, `createdAt`; index `(webhookId, createdAt)`.

- [ ] **Step 1: Add exported union types to `packages/shared/src/index.ts`**
  Add `ApiKeyScope`, `ShareMode`, `MigrationJobStatus`, `WebhookEventType`, and `ALL_API_KEY_SCOPES` / `ALL_WEBHOOK_EVENTS` readonly tuples.
- [ ] **Step 2: Update `apps/api/src/db/schema.ts` with all additive columns, index, and 4 new tables**
  Keep every new column nullable or defaulted so existing rows stay valid with zero data backfill.
- [ ] **Step 3: Build shared package, generate Drizzle migration, and apply locally**
  Run: `npm --workspace=@akaidrive/shared run build && npm run db:generate && npm run db:migrate:local`
  Expected: new `apps/api/drizzle/0002_*.sql` created; local D1 migration succeeds with exit code 0.
- [ ] **Step 4: Typecheck all workspaces**
  Run: `npm run typecheck`
  Expected: exit 0 across `@akaidrive/shared`, `@akaidrive/api`, `@akaidrive/web`.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/shared/src/index.ts apps/api/src/db/schema.ts apps/api/drizzle/
  git commit -m "Add shared types and D1 schema migration for Tier 1-2 roadmap"
  ```

---

### Task 2: Scheduled Quota Refresh, Token Health Checks & Alerts (Feature #1)

**Files:**
- Create: `apps/api/src/services/quota-monitor.ts`
- Modify: `apps/api/src/worker.ts`
- Test: `apps/api/src/__tests__/quota-monitor.test.ts`

**Interfaces:**
- Consumes: `storageAccounts`, `users` from `db/schema.ts`; `createProviderAdapter` from `providers/factory.ts`; `isAuthExpiredError` from `services/google-oauth.ts`; `sendMail` from `lib/mailer.ts`; `recordActivity` from `lib/activity.ts`.
- Produces in `apps/api/src/services/quota-monitor.ts`:
  - `export const DEFAULT_QUOTA_REFRESH_STALE_MS = 6 * 60 * 60 * 1000;`
  - `export const DEFAULT_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;`
  - `export function shouldSendAccountAlert(input: { status: ProviderStatus; quotaTotalBytes: number | null; quotaUsedBytes: number | null; lowSpaceAlertPct: number; lastAlertedAt: Date | null }, now?: Date, cooldownMs?: number): { send: boolean; reason?: 'auth_expired' | 'low_quota' }`
  - `export async function refreshStaleAccountQuotas(options?: { limit?: number; staleMs?: number; now?: Date }, db?: Database): Promise<{ refreshed: number; failed: number; alerted: number }>`

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/quota-monitor.test.ts`**
  ```ts
  describe('quota-monitor', () => {
    it('should trigger low_quota alert when utilization meets threshold and cooldown elapsed', () => {
      const res = shouldSendAccountAlert(
        { status: 'connected', quotaTotalBytes: 1000, quotaUsedBytes: 910, lowSpaceAlertPct: 90, lastAlertedAt: null },
        new Date('2026-12-27T00:00:00Z'),
      );
      expect(res).toEqual({ send: true, reason: 'low_quota' });
    });

    it('should suppress repeat alert inside 24h cooldown window (Review Focus #1)', () => {
      const now = new Date('2026-12-27T00:00:00Z');
      const res = shouldSendAccountAlert(
        { status: 'auth_expired', quotaTotalBytes: 1000, quotaUsedBytes: 950, lowSpaceAlertPct: 90, lastAlertedAt: new Date(now.getTime() - 2 * 3600_000) },
        now,
      );
      expect(res).toEqual({ send: false });
    });

    it('should skip disconnected/disabled accounts and update quota + auth_expired state on refresh', async () => {
      // Seed 1 disconnected, 1 healthy stale, 1 auth-expired stale account; mock createProviderAdapter
      // Assert refreshed === 1, failed === 1, alerted === 1, disconnected untouched
    });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/quota-monitor.test.ts`
  Expected: FAIL (`quota-monitor.ts` not found).
- [ ] **Step 3: Implement `apps/api/src/services/quota-monitor.ts` and invoke from `worker.ts`**
  - Select up to `options.limit ?? 3` accounts where `isEnabled = true`, `status NOT IN ('disconnected', 'disabled', 'syncing')`, and `(quotaUpdatedAt IS NULL OR quotaUpdatedAt < cutoff)`, ordered by `quotaUpdatedAt ASC NULLS FIRST`.
  - Wrap each account call in `try/catch` so one broken token never blocks others.
  - On `isAuthExpiredError`, set `status: 'auth_expired'` and evaluate `shouldSendAccountAlert`.
  - Send email via `sendMail` only when `shouldSendAccountAlert(...).send === true` and stamp `lastAlertedAt = now` (leaves Task 10 a clean hook to also call `dispatchWebhookEvent`).
  - Call `await refreshStaleAccountQuotas()` in `apps/api/src/worker.ts` `scheduled()`.
- [ ] **Step 4: Run test to verify pass**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/quota-monitor.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add apps/api/src/services/quota-monitor.ts apps/api/src/worker.ts apps/api/src/__tests__/quota-monitor.test.ts
  git commit -m "Add scheduled Drive quota refresh and debounced health alerts"
  ```

---

### Task 3: Automatic Provider Failover on Upload Failure (Feature #2)

**Files:**
- Modify: `apps/api/src/services/routing.ts`
- Modify: `apps/api/src/services/uploads.ts`
- Modify: `apps/api/src/routes/uploads.ts`
- Create: `apps/web/src/lib/chunk-uploader.ts`
- Modify: `apps/web/src/context/UploadContext.tsx`
- Test: `apps/api/src/__tests__/upload-failover.test.ts`

**Interfaces:**
- Consumes: `reserveDestinationAndCreateUpload`, `initiateUpload`, `processUploadChunk`, `UploadChunkError` (extended with optional `details?: Record<string, unknown>`).
- Produces:
  - `excludeAccountIds?: string[]` optional param on `reserveDestinationAndCreateUpload` and `initiateUpload`.
  - `export function isFailoverEligibleError(err: unknown): boolean` in `apps/api/src/services/uploads.ts` — returns `true` for Drive `storageQuotaExceeded`, `401`/`invalid_grant`, or exhausted `503` provider failures.
  - API error response on `POST /api/uploads/init` and `PUT /api/uploads/:id/chunk`: HTTP `503`, `code: 'PROVIDER_FAILOVER_ELIGIBLE'`, `message`, plus `details: { failedAccountId: string; reason: 'quota' | 'auth_expired' | 'provider_error' }` — emitted **only** when the upload was **not** manually pinned (`manualAccountId == null`).
  - `apps/web/src/lib/chunk-uploader.ts`: `export async function uploadFileInChunks(input: { file: File; initUrl: string; chunkUrl: (uploadId: string) => string; cancelUrl?: (uploadId: string) => string; initBody: Record<string, unknown>; onProgress: (p: { uploadedBytes: number; speedBps: number; etaSeconds: number | null; destinationName?: string; uploadId?: string }) => void; signal: AbortSignal; maxFailovers?: number }): Promise<{ uploadId: string; file?: unknown }>`.

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/upload-failover.test.ts`**
  ```ts
  describe('Upload provider failover', () => {
    it('should exclude failed account IDs when selecting fallback destination', () => {
      // candidates A (10_000) and B (6_000); excludeAccountIds: ['a'] -> selects 'b'
    });

    it('should classify storageQuotaExceeded and 401/invalid_grant as failover eligible', () => {
      expect(isFailoverEligibleError(new Error('Drive uploadChunk failed (403): storageQuotaExceeded'))).toBe(true);
      expect(isFailoverEligibleError(new Error('Drive initUpload failed (401): invalid_grant'))).toBe(true);
      expect(isFailoverEligibleError(new Error('FILE_TOO_LARGE'))).toBe(false);
    });

    it('should NOT emit PROVIDER_FAILOVER_ELIGIBLE when upload used manual storageAccountId (Review Focus #2)', async () => {
      // Call initiateUpload with manualAccountId='a' when Drive A returns 403 storageQuotaExceeded
      // Expect RoutingError with code 'PROVIDER_UNAVAILABLE', not 'PROVIDER_FAILOVER_ELIGIBLE'
    });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/upload-failover.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement backend failover classification + `excludeAccountIds` + background quota refresh on quota errors**
  - Add `excludeAccountIds` filtering in `reserveDestinationAndCreateUpload`.
  - Track `isManual?: boolean`? Even simpler: store no extra column—pass `manualAccountId` check on `init`, and for `chunk` check `uploads` metadata or emit failover on `chunk` only if request passes header `x-allow-failover: 1` (sent by `chunk-uploader.ts` whenever `storageAccountId === null`).
  - On `storageQuotaExceeded`, schedule a background `adapter.getQuota()` refresh for that account so future uploads avoid it immediately.
- [ ] **Step 4: Extract `apps/web/src/lib/chunk-uploader.ts` and refactor `UploadContext.tsx` to use it**
  - Support `maxFailovers = 2`, retrying `/api/uploads/init` with accumulated `excludeAccountIds` and fresh `idempotencyKey` after best-effort canceling the failed `uploadId`.
  - Emit a toast `"Drive A unavailable — rerouted to Drive B"` via callback when failover occurs.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/upload-failover.test.ts src/__tests__/routing.test.ts src/__tests__/chunked-upload.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/services/routing.ts apps/api/src/services/uploads.ts apps/api/src/routes/uploads.ts apps/api/src/__tests__/upload-failover.test.ts apps/web/src/lib/chunk-uploader.ts apps/web/src/context/UploadContext.tsx
  git commit -m "Add automatic upload provider failover and shared chunk uploader"
  ```

---

### Task 4: Checksum Duplicate Detection & Pre-Upload Dedupe Advisor (Feature #3)

**Files:**
- Create: `apps/api/src/services/duplicates.ts`
- Modify: `apps/api/src/routes/files.ts`
- Modify: `apps/api/src/services/sync.ts` (verify `checksum` is persisted on insert/update)
- Modify: `apps/web/src/pages/FilesPage.tsx`
- Test: `apps/api/src/__tests__/duplicates.test.ts`

**Interfaces:**
- Consumes: `files`, `storageAccounts` from `db/schema.ts`.
- Produces in `apps/api/src/services/duplicates.ts`:
  - `export interface DuplicateGroup { checksum: string; sizeBytes: number; reclaimableBytes: number; files: Array<{ id: string; name: string; folderId: string | null; storageAccountId: string; storageAccountName: string; createdAt: Date }> }`
  - `export async function findDuplicateGroups(userId: string, db?: Database): Promise<{ groups: DuplicateGroup[]; totalReclaimableBytes: number; duplicateFilesCount: number }>`
  - `export async function checkPotentialDuplicates(userId: string, input: { checksum?: string | null; name?: string | null; sizeBytes: number }, db?: Database): Promise<Array<{ id: string; name: string; storageAccountId: string; storageAccountName: string; sizeBytes: number; matchType: 'checksum' | 'name_size' }>>`
- Produces HTTP routes in `apps/api/src/routes/files.ts`:
  - `GET /api/files/duplicates` (session auth)
  - `POST /api/files/check-duplicate` (session auth; body `{ checksum?, name?, sizeBytes }`)

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/duplicates.test.ts`**
  ```ts
  describe('Duplicate detection', () => {
    it('should group active files sharing userId, non-null checksum, and sizeBytes and compute reclaimableBytes', async () => {
      // Seed 3 active copies of 1000 bytes (same checksum), 1 trashed copy, 1 null-checksum copy, 1 other user's copy
      // Expect 1 group, files.length === 3, reclaimableBytes === 2000, totalReclaimableBytes === 2000
    });

    it('should match pre-upload candidates by checksum first, then name+size fallback', async () => {
      // Assert matchType 'checksum' vs 'name_size' and strict user isolation
    });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/duplicates.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `apps/api/src/services/duplicates.ts` and register routes in `apps/api/src/routes/files.ts`**
  Register `/api/files/duplicates` and `/api/files/check-duplicate` **before** any `/api/files/:id` parameterized routes. Ensure `sync.ts` writes `change.file.checksum ?? existing.checksum` when updating metadata.
- [ ] **Step 4: Add Duplicates view tab in `apps/web/src/pages/FilesPage.tsx`**
  Add a compact `Duplicates` toggle pill beside the filter controls showing reclaimable space (`formatBytes(totalReclaimableBytes)`), listing each group with account badges and a `Delete redundant copies` action (keeps oldest or user-selected copy, reuses existing `POST /api/files/bulk` trash/delete).
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/duplicates.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/services/duplicates.ts apps/api/src/services/sync.ts apps/api/src/routes/files.ts apps/api/src/__tests__/duplicates.test.ts apps/web/src/pages/FilesPage.tsx
  git commit -m "Add checksum-based duplicate detection and advisor view"
  ```

---

### Task 5: Reverse Share Drop-Zones & Share Limits/Analytics (Feature #4 + #9 share bonus)

**Files:**
- Modify: `apps/api/src/routes/shares.ts`
- Modify: `apps/api/src/services/sharing.ts`
- Modify: `apps/web/src/components/ShareModal.tsx`
- Modify: `apps/web/src/pages/SharedPage.tsx`
- Modify: `apps/web/src/pages/PublicSharePage.tsx`
- Modify: `apps/web/src/App.tsx` (add `/r/:token` route pointing to `<PublicSharePage />`)
- Test: `apps/api/src/__tests__/file-requests.test.ts`

**Interfaces:**
- Consumes: `shares`, `users`, `folders` from `db/schema.ts`; `initiateUpload`, `processUploadChunk` from `services/uploads.ts`; `uploadFileInChunks` from `apps/web/src/lib/chunk-uploader.ts`; `rateLimit` from `lib/rate-limit.ts`.
- Produces HTTP routes in `apps/api/src/routes/shares.ts`:
  - `POST /api/shares` (extended): accepts `mode?: 'view' | 'upload'` (if `'upload'`, `folderId` required), `maxFileSizeBytes?: number | null`, `maxTotalBytes?: number | null`, `maxDownloads?: number | null`.
  - `GET /api/public/shares/:token`: returns `mode`, `maxFileSizeBytes`, `remainingTotalBytes` (for `'upload'`), and refuses returning folder contents when `mode === 'upload'`.
  - `GET /api/public/shares/:token/content`: returns `403` when `mode === 'upload'`; when `maxDownloads !== null` and `wantsDownload`, atomically executes `UPDATE shares SET access_count = access_count + 1, last_accessed_at = now WHERE id = ? AND (max_downloads IS NULL OR access_count < max_downloads) RETURNING id` and returns `410 GONE` if no row returned.
  - `POST /api/public/requests/:token/init` (rate-limited `30 / 5 min`): validates active `mode === 'upload'` share, password unlock cookie, `sizeBytes <= maxFileSizeBytes`, and atomically reserves `uploadedTotalBytes` budget (`UPDATE shares SET uploaded_total_bytes = uploaded_total_bytes + size WHERE ... AND (max_total_bytes IS NULL OR uploaded_total_bytes + size <= max_total_bytes)`). Calls `initiateUpload` under `share.ownerId` and `share.folderId`.
  - `PUT /api/public/requests/:token/chunk/:uploadId`: verifies password cookie + upload belongs to `share.ownerId` and `share.folderId`, forwards to `processUploadChunk`. On final failure/cancel, refunds `uploadedTotalBytes` budget.

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/file-requests.test.ts`**
  ```ts
  describe('File Drop-Zones & share download limits', () => {
    it('should block GET /api/public/shares/:token/content on upload-mode token (Review Focus #3)', async () => {
      // Expect 403 FORBIDDEN
    });

    it('should reject init when file exceeds maxFileSizeBytes or remaining maxTotalBytes', async () => {
      // Assert 413 FILE_TOO_LARGE / 409 REQUEST_BUDGET_EXCEEDED
    });

    it('should enforce maxDownloads atomically and return 410 once exhausted', async () => {
      // Set maxDownloads: 2; 1st & 2nd downloads succeed; 3rd returns 410
    });

    it('should require password unlock cookie before public request init', async () => {
      // Assert 403 LOCKED without cookie
    });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/file-requests.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement backend share limits, analytics, and `/api/public/requests/:token/*` routes**
  Also wire `uploaded` webhook trigger point comment/call for Task 10 (`action: 'request.uploaded'`).
- [ ] **Step 4: Update `ShareModal.tsx`, `SharedPage.tsx`, `PublicSharePage.tsx`, and `App.tsx`**
  - `ShareModal.tsx`: segmented toggle `View Link` vs `Upload Drop-Zone`; optional `Max downloads` (view) or `Max file size` / `Total upload limit` (upload); display `/r/:token` URL for drop-zones.
  - `SharedPage.tsx`: display `mode` badge, `accessCount` (or `uploadedTotalBytes / maxTotalBytes`), and `lastAccessedAt`.
  - `PublicSharePage.tsx`: render clean drag-and-drop chunked uploader reusing `uploadFileInChunks` when `mode === 'upload'`.
  - `App.tsx`: add `<Route path="/r/:token" element={<PublicSharePage />} />` in both authenticated and unauthenticated trees.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/file-requests.test.ts src/__tests__/sharing-and-fixes.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/routes/shares.ts apps/api/src/services/sharing.ts apps/api/src/__tests__/file-requests.test.ts apps/web/src/components/ShareModal.tsx apps/web/src/pages/SharedPage.tsx apps/web/src/pages/PublicSharePage.tsx apps/web/src/App.tsx
  git commit -m "Add reverse share drop-zones, download limits, and share analytics"
  ```

---

### Task 6: Full Developer API v1 — Chunked > 100 MB Uploads, Scoped Keys & CRUD (Feature #5)

**Files:**
- Modify: `apps/api/src/types/hono.ts`
- Modify: `apps/api/src/middleware/auth.ts`
- Modify: `apps/api/src/routes/admin.ts`
- Create: `apps/api/src/routes/api-v1.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/web/src/pages/ApiKeysPage.tsx`
- Test: `apps/api/src/__tests__/api-v1.test.ts`

**Interfaces:**
- Consumes: `ApiKeyScope`, `apiKeys`, `files`, `folders`, `initiateUpload`, `processUploadChunk`, `isFolderDescendantOf`, `buildFileStreamResponse`.
- Produces:
  - `HonoVariables`: add `apiKeyScopes?: ApiKeyScope[]`, `apiKeyFolderId?: string | null`.
  - `apps/api/src/middleware/auth.ts`: `export function requireApiKeyScope(scope: ApiKeyScope): MiddlewareHandler<HonoAppEnv>` (calls `requireApiKey` logic, checks `scopesJson.includes(scope)`, returns `403 FORBIDDEN` if missing).
  - Routes in `apps/api/src/routes/api-v1.ts` (registered in `app.ts`):
    - `POST /api/v1/uploads/init` (`files:write`)
    - `PUT /api/v1/uploads/:id/chunk` (`files:write`)
    - `GET /api/v1/files` (`files:read`)
    - `GET /api/v1/files/:id/content` (`files:read`)
    - `DELETE /api/v1/files/:id` (`files:delete`) — soft-deletes to recycle bin
    - `POST /api/v1/folders` (`files:write`)
  - Every `/api/v1/*` route enforces `apiKeyFolderId` containment when non-null via `isFolderDescendantOf(targetFolderId, apiKeyFolderId)`.

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/api-v1.test.ts`**
  ```ts
  describe('Developer API v1', () => {
    it('should reject GET /api/v1/files with 403 for a write-only key', async () => { /* ... */ });
    it('should reject DELETE /api/v1/files/:id outside scopedFolderId with 403', async () => { /* ... */ });
    it('should allow chunked init + PUT chunk upload via Bearer key', async () => { /* ... */ });
    it('should treat legacy keys with default ["files:write"] as write-capable on POST /api/v1/uploads', async () => { /* ... */ });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/api-v1.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `requireApiKeyScope`, update `admin.ts` key CRUD, and create `apps/api/src/routes/api-v1.ts`**
  On `POST /api/api-keys`, accept `scopes?: ApiKeyScope[]` (default `['files:write']`, min length 1) and `scopedFolderId?: string | null` (verify folder exists and belongs to caller).
  Register `registerApiV1Routes(app)` in `apps/api/src/app.ts`.
- [ ] **Step 4: Update `apps/web/src/pages/ApiKeysPage.tsx`**
  Add scope checkboxes (`files:read`, `files:write`, `files:delete`), optional folder pin `<select>` (`buildFolderPathOptions`), scope badges in the key list, and a copyable chunked upload `curl`/Node example for files > 100 MB.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/api-v1.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/types/hono.ts apps/api/src/middleware/auth.ts apps/api/src/routes/admin.ts apps/api/src/routes/api-v1.ts apps/api/src/app.ts apps/api/src/__tests__/api-v1.test.ts apps/web/src/pages/ApiKeysPage.tsx
  git commit -m "Add scoped API keys and chunked CRUD Developer API v1"
  ```

---

### Task 7: Cross-Account File Migration & Account Evacuator (Feature #6)

**Files:**
- Create: `apps/api/src/services/migrations.ts`
- Create: `apps/api/src/routes/migrations.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/routes/storage.ts`
- Modify: `apps/web/src/pages/FilesPage.tsx`
- Modify: `apps/web/src/pages/StorageAccountsPage.tsx`
- Test: `apps/api/src/__tests__/migrations.test.ts`

**Interfaces:**
- Consumes: `migrationJobs`, `files`, `storageAccounts` from `db/schema.ts`; `createProviderAdapter` from `providers/factory.ts`; `selectDestinationPure` / `computeEffectiveAvailable` from `services/routing.ts`; `refundAccountQuotas` from `services/uploads.ts`.
- Produces in `apps/api/src/services/migrations.ts`:
  - `export const MIGRATION_CHUNK_BYTES = 16 * 1024 * 1024;`
  - `export async function enqueueFileMigrations(input: { userId: string; fileIds: string[]; destinationAccountId: string | null; deleteSourceAfterVerify?: boolean }, db?: Database): Promise<Array<typeof migrationJobs.$inferSelect>>`
  - `export async function stepMigrationJob(jobId: string, userId: string, db?: Database): Promise<typeof migrationJobs.$inferSelect>`
  - `export async function cancelMigrationJob(jobId: string, userId: string, db?: Database): Promise<void>`
  - `export async function enqueueAccountEvacuation(userId: string, sourceAccountId: string, destinationAccountId: string | null, db?: Database): Promise<Array<typeof migrationJobs.$inferSelect>>`
- Produces HTTP routes:
  - `POST /api/migrations` (body `{ fileIds, destinationAccountId?, deleteSourceAfterVerify? }`)
  - `GET /api/migrations`
  - `POST /api/migrations/:id/step` (advances one `16 MiB` chunk — safe under Workers timeouts)
  - `POST /api/migrations/:id/cancel`
  - `POST /api/storage-accounts/:id/evacuate` (in `storage.ts`, body `{ destinationAccountId? }`)

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/migrations.test.ts`**
  ```ts
  describe('Cross-account migrations', () => {
    it('should reject destination equal to source account', async () => { /* ... */ });
    it('should stream 16 MiB chunks, verify size, atomically swap DB row + quotas, then delete source', async () => { /* ... */ });
    it('should NOT delete source file if size/checksum verification fails (Review Focus #4)', async () => {
      // Mock destination returning sizeBytes = original - 10; assert source adapter.delete NOT called, job.status === 'failed'
    });
    it('should enqueue all active/trashed files on account evacuation', async () => { /* ... */ });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/migrations.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `apps/api/src/services/migrations.ts`, `routes/migrations.ts`, and `/evacuate` route**
  - On first step (`bytesCopied === 0`), initialize destination resumable upload (`destAdapter.initUpload`), persist `destUploadId`, set `status = 'copying'`.
  - Per step: `sourceAdapter.download(file.providerFileId, 'bytes=${start}-${end}')` → `destAdapter.uploadChunk(...)`.
  - On final chunk: compare `completedMeta.sizeBytes === file.sizeBytes` (and if both checksums exist, `completedMeta.checksum === file.checksum`).
  - Commit swap atomically via `db.batch`: update `files` (`storageAccountId`, `providerFileId`, `checksum`, `providerEtag`), debit destination quota, refund source quota, mark job `completed`.
  - Only *after* `db.batch` resolves, best-effort `sourceAdapter.delete(oldProviderFileId)` if `deleteSourceAfterVerify` is true.
- [ ] **Step 4: Wire UI controls in `FilesPage.tsx` and `StorageAccountsPage.tsx`**
  - `FilesPage.tsx`: **Move to Drive** action in `DropdownMenu` and bulk bar opening a compact destination modal that steps queued jobs sequentially with a progress bar.
  - `StorageAccountsPage.tsx`: **Evacuate & Disconnect** option in `DropdownMenu` confirming target Drive, stepping jobs sequentially, and offering final disconnect once 0 files remain.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/migrations.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/services/migrations.ts apps/api/src/routes/migrations.ts apps/api/src/routes/storage.ts apps/api/src/app.ts apps/api/src/__tests__/migrations.test.ts apps/web/src/pages/FilesPage.tsx apps/web/src/pages/StorageAccountsPage.tsx
  git commit -m "Add cross-account streaming file migration and Drive evacuation"
  ```

---

### Task 8: Folder Upload (`ensure-path`) & Streaming ZIP Download (Feature #7)

**Files:**
- Create: `apps/api/src/lib/zip-stream.ts`
- Modify: `apps/api/src/routes/files.ts`
- Modify: `apps/api/src/routes/shares.ts`
- Modify: `apps/web/src/pages/FilesPage.tsx`
- Modify: `apps/web/src/pages/PublicSharePage.tsx`
- Test: `apps/api/src/__tests__/zip-stream.test.ts`

**Interfaces:**
- Produces in `apps/api/src/lib/zip-stream.ts`:
  - `export const MAX_ZIP_FILES = 200;`
  - `export const MAX_ZIP_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;`
  - `export function crc32Update(crc: number, chunk: Uint8Array): number`
  - `export function sanitizeZipEntryPath(rawPath: string): string` (strips leading `/`, normalizes `\`, rejects `..` or empty segments)
  - `export interface ZipEntryInput { path: string; openStream: () => Promise<ReadableStream<Uint8Array>> }`
  - `export function createZipStoreStream(entries: ZipEntryInput[]): ReadableStream<Uint8Array>` — emits ZIP Local File Headers (`0x04034b50`, method `0`, GP bit flag `0x0008` data descriptor, UTF-8 flag `0x0800`), raw chunk bytes, Data Descriptors (`0x08074b50`), Central Directory Headers (`0x02014b50`), and End of Central Directory (`0x06054b50`) with zero compression buffering.
- Produces HTTP routes:
  - `POST /api/folders/ensure-path` (body `{ baseFolderId?: string | null, paths: string[] }`, returns `{ pathToFolderId: Record<string, string> }`)
  - `GET /api/folders/:id/download` (streams `.zip` of recursive active descendants)
  - `POST /api/files/download-zip` (body `{ fileIds: string[] }`)
  - `GET /api/public/shares/:token/download-zip` (folder shares only; returns `403` when `allowDownload === false` or `mode === 'upload'`).

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/zip-stream.test.ts`**
  ```ts
  describe('ZIP store streaming & ensure-path', () => {
    it('should emit valid ZIP STORE headers, CRC-32, Central Directory, and EOCD for multi-file stream', async () => {
      // Collect stream bytes, verify signatures 0x04034b50, 0x08074b50, 0x02014b50, 0x06054b50 and exact payload round-trip
    });

    it('should sanitize path traversal segments (Review Focus #5)', () => {
      expect(() => sanitizeZipEntryPath('../secret.txt')).toThrow();
      expect(sanitizeZipEntryPath('/docs\\a.txt')).toBe('docs/a.txt');
    });

    it('should reject ensure-path containing .. segments and deduplicate overlapping prefixes', async () => { /* ... */ });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/zip-stream.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `apps/api/src/lib/zip-stream.ts` and routes in `files.ts` and `shares.ts`**
  Enforce `MAX_ZIP_FILES` and `MAX_ZIP_TOTAL_BYTES` before starting the stream (returning `413` if exceeded). Reject `..` segments in `ensure-path` (`400 VALIDATION_ERROR`).
- [ ] **Step 4: Add Upload Folder & Download as ZIP in `FilesPage.tsx` and `PublicSharePage.tsx`**
  - `FilesPage.tsx`: hidden `<input type="file" webkitdirectory multiple />` trigger (`Upload Folder`), recursively walk dropped `DataTransferItem.webkitGetAsEntry()` directories, call `POST /api/folders/ensure-path`, and enqueue each file with its resolved `folderId`. Add `Download as ZIP` to folder `DropdownMenu` and bulk toolbar.
  - `PublicSharePage.tsx`: show `Download Folder (.zip)` button when `type === 'folder' && allowDownload`.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/zip-stream.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/lib/zip-stream.ts apps/api/src/routes/files.ts apps/api/src/routes/shares.ts apps/api/src/__tests__/zip-stream.test.ts apps/web/src/pages/FilesPage.tsx apps/web/src/pages/PublicSharePage.tsx
  git commit -m "Add folder uploads and zero-buffer ZIP store downloads"
  ```

---

### Task 9: Conditional Routing Rules & Automated Background Sync (Feature #9a + #9b)

**Files:**
- Create: `apps/api/src/services/routing-rules.ts`
- Create: `apps/api/src/routes/routing-rules.ts`
- Modify: `apps/api/src/services/routing.ts`
- Modify: `apps/api/src/services/sync.ts`
- Modify: `apps/api/src/worker.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/web/src/pages/SettingsPage.tsx`
- Test: `apps/api/src/__tests__/routing-rules.test.ts`

**Interfaces:**
- Consumes: `routingRules`, `storageAccounts` from `db/schema.ts`; `syncStorageAccount` from `services/sync.ts`.
- Produces in `apps/api/src/services/routing-rules.ts`:
  - `export interface RoutingRuleMatchInput { folderId: string | null; ancestorFolderIds?: string[]; mimeType: string; fileName: string; sizeBytes: number }`
  - `export function evaluateRoutingRulesPure(rules: Array<typeof routingRules.$inferSelect>, input: RoutingRuleMatchInput): { targetAccountId?: string; policyOverride?: RoutingPolicy; matchedRuleId?: string }`
- Produces in `apps/api/src/services/sync.ts`:
  - `export async function runScheduledSyncs(limit?: number, staleMs?: number, db?: Database): Promise<{ synced: number; skipped: number; failed: number }>` — rotates oldest `lastSyncedAt` connected accounts (default `limit = 1`, `staleMs = 60 * 60 * 1000`).
- Produces HTTP routes in `apps/api/src/routes/routing-rules.ts`:
  - `GET /api/routing-rules`, `POST /api/routing-rules`, `PATCH /api/routing-rules/:id`, `DELETE /api/routing-rules/:id`.

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/routing-rules.test.ts`**
  ```ts
  describe('Conditional routing rules & scheduled sync', () => {
    it('should match first enabled rule by priority ASC across MIME prefix, extension, folder, and size bounds', () => { /* ... */ });
    it('should fall back to global policy when matched rule targetAccountId is disabled or full', async () => { /* ... */ });
    it('should skip syncing/disconnected/auth_expired accounts in runScheduledSyncs', async () => { /* ... */ });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/routing-rules.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `routing-rules.ts`, integrate into `routing.ts`, add `runScheduledSyncs` to `sync.ts` & `worker.ts`**
  Inside `reserveDestinationAndCreateUpload`, when `!input.manualAccountId`, load enabled `routingRules` for `input.userId`, evaluate match, apply `targetAccountId` as a soft preference (falling back to global policy if full/unavailable/excluded).
- [ ] **Step 4: Add Routing Rules manager to `SettingsPage.tsx` (`Profile & Routing` tab)**
  Compact card list with create/edit modal (name, priority, MIME prefix / extension / folder / min-max size, target Drive or policy override, enabled toggle).
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/routing-rules.test.ts src/__tests__/routing.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/services/routing-rules.ts apps/api/src/routes/routing-rules.ts apps/api/src/services/routing.ts apps/api/src/services/sync.ts apps/api/src/worker.ts apps/api/src/app.ts apps/api/src/__tests__/routing-rules.test.ts apps/web/src/pages/SettingsPage.tsx
  git commit -m "Add conditional routing rules and background Drive sync"
  ```

---

### Task 10: Signed Outbound Webhooks with SSRF Protection (Feature #9c)

**Files:**
- Create: `apps/api/src/services/webhooks.ts`
- Create: `apps/api/src/routes/webhooks.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/services/uploads.ts` (`file.uploaded`, `upload.failed`)
- Modify: `apps/api/src/services/sync.ts` (`sync.conflict`)
- Modify: `apps/api/src/services/quota-monitor.ts` (`storage.auth_expired`, `storage.low_quota`)
- Modify: `apps/api/src/routes/shares.ts` (`request.uploaded`)
- Modify: `apps/web/src/pages/SettingsPage.tsx` (add `Webhooks` tab)
- Test: `apps/api/src/__tests__/webhooks.test.ts`

**Interfaces:**
- Consumes: `webhooks`, `webhookDeliveries` from `db/schema.ts`; `encryptSecret`, `decryptSecret`, `generateSecureToken` from `lib/crypto.ts`; `scheduleBackground` from `config/env.ts`; `WebhookEventType` from `@akaidrive/shared`.
- Produces in `apps/api/src/services/webhooks.ts`:
  - `export function validateWebhookUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string }`
  - `export async function signWebhookPayload(timestampSec: number, bodyJson: string, secret: string): Promise<string>` — returns `t=<ts>,v1=<hmac_sha256_hex>`.
  - `export async function dispatchWebhookEvent(userId: string, event: WebhookEventType, data: Record<string, unknown>, db?: Database): Promise<void>` — never throws; sends with `5s` `AbortSignal.timeout(5000)`, records delivery row, prunes older than 50 per webhook.
- Produces HTTP routes in `apps/api/src/routes/webhooks.ts`:
  - `GET /api/webhooks`, `POST /api/webhooks` (returns one-time `signingSecret`), `PATCH /api/webhooks/:id`, `DELETE /api/webhooks/:id`, `POST /api/webhooks/:id/test`, `GET /api/webhooks/:id/deliveries`.

- [ ] **Step 1: Write failing tests in `apps/api/src/__tests__/webhooks.test.ts`**
  ```ts
  describe('Outbound webhooks', () => {
    it('should reject HTTP, loopback, private IP, link-local, metadata, and userinfo URLs (Review Focus #5)', () => {
      for (const bad of [
        'http://example.com/hook',
        'https://localhost/hook',
        'https://127.0.0.1/hook',
        'https://10.0.0.5/hook',
        'https://192.168.1.1/hook',
        'https://169.254.169.254/latest/meta-data',
        'https://[::1]/hook',
        'https://user:pass@example.com/hook',
      ]) {
        expect(validateWebhookUrl(bad).ok).toBe(false);
      }
      expect(validateWebhookUrl('https://hooks.example.com/akaidrive').ok).toBe(true);
    });

    it('should produce deterministic HMAC-SHA256 signature header', async () => {
      const sig = await signWebhookPayload(1700000000, '{"ok":true}', 'test-secret');
      expect(sig).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    });

    it('should record failure delivery without throwing when remote fetch fails', async () => { /* ... */ });
  });
  ```
- [ ] **Step 2: Run test to verify failure**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/webhooks.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `webhooks.ts`, `routes/webhooks.ts`, register in `app.ts`, and emit events across the 4 services**
  Dispatch via `scheduleBackground(dispatchWebhookEvent(...))` so webhooks never add latency to uploads, syncs, or Cron passes. Use `redirect: 'manual'` on webhook `fetch` so a remote 302 cannot pivot to an internal IP.
- [ ] **Step 4: Add `Webhooks` tab in `apps/web/src/pages/SettingsPage.tsx`**
  Include URL input, event checkboxes, one-time signing secret copy banner, `Send Test` button, and recent delivery log viewer.
- [ ] **Step 5: Run tests & typecheck**
  Run: `npx --workspace=@akaidrive/api vitest run src/__tests__/webhooks.test.ts && npm run typecheck`
  Expected: PASS / exit 0.
- [ ] **Step 6: Commit**
  ```bash
  git add apps/api/src/services/webhooks.ts apps/api/src/routes/webhooks.ts apps/api/src/app.ts apps/api/src/services/uploads.ts apps/api/src/services/sync.ts apps/api/src/services/quota-monitor.ts apps/api/src/routes/shares.ts apps/api/src/__tests__/webhooks.test.ts apps/web/src/pages/SettingsPage.tsx
  git commit -m "Add signed outbound webhooks with SSRF protection"
  ```

---

### Task 11: Query Hardening, Full Verification & Canonical Documentation Gate

**Files:**
- Modify: `apps/api/src/services/sharing.ts` (replace in-memory folder walk with SQLite `WITH RECURSIVE` CTE)
- Modify: `README.md`
- Modify: `AkaiDrive.md`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Preserves exact signature of `getUserAccessForFolder(userId, folderId, db?)` while removing the `shortcut:` at `apps/api/src/services/sharing.ts:133`.

- [ ] **Step 1: Replace `getUserAccessForFolder` folder scan with a SQLite `WITH RECURSIVE` CTE in `apps/api/src/services/sharing.ts`**
  Keep exact permission inheritance precedence (owner > editor > viewer, closest non-null grant behavior verified by existing `sharing-and-fixes.test.ts`).
- [ ] **Step 2: Run full verification suite across all workspaces**
  Run: `npm run typecheck && npm test && npm run build && npm run db:migrate:local`
  Expected: all 4 commands exit 0; record exact Vitest suite/test count from output.
- [ ] **Step 3: Update canonical documentation per `AGENTS.md`**
  - `README.md`: update `Key Features`, `Architecture` (18 D1 tables, new Cron tasks), `API Highlights` (`/api/v1/*`, `/api/public/requests/*`, `/api/migrations/*`, `/api/routing-rules/*`, `/api/webhooks/*`, `/api/files/duplicates`, `/api/folders/ensure-path`, `/api/folders/:id/download`), and `Verification` test/suite counts matching Step 2 output exactly.
  - `AkaiDrive.md`: update `FR-UPLOAD-*`, `FR-SHARE-*`, `FR-API-*`, `FR-SYNC-*`, `FR-FILE-*`, `Database Architecture` (`18` tables + migration `0002`), `Deployment Architecture` (Cron passes), and `Open Product Decisions` (mark failover resolved).
  - `CHANGELOG.md`: add concise entries under `## [Unreleased]` (`Added`, `Changed`, `Security`).
- [ ] **Step 4: Inspect `git status` and commit**
  ```bash
  git status -s
  git add apps/api/src/services/sharing.ts README.md AkaiDrive.md CHANGELOG.md
  git commit -m "Harden folder access query and update docs for Tier 1-2 features"
  ```

---

## Execution Notes

- Execute tasks strictly in numeric order (`Task 1` → `Task 11`) because `Task 1` lands the single shared migration and `Task 3` extracts `chunk-uploader.ts` reused by `Task 5`.
- **Production deployment reminder:** After verification, do **not** run `npm run db:migrate:remote` or `npm run deploy` without explicit user approval. Verify zero unintended rows before applying `0002_*.sql` remotely.
