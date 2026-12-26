<div align="center">
  <img src="https://cloudex.eu.cc/logo.png" alt="AkaiDrive Logo" width="310" height="310" />
  <h1>AkaiDrive</h1>
  <p>
    <strong>Unified Cloud Storage Mesh &mdash; Multiple Google Drives, One Intelligent Core</strong>
  </p>

  <p>
    <a href="https://cloudex.eu.cc">
      <img src="https://img.shields.io/badge/Live_App-cloudex.eu.cc-6366f1?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Live App" />
    </a>
    <img src="https://img.shields.io/badge/Cloudflare_Workers-Serverless-F38020?style=for-the-badge&logo=cloudflareworkers&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/Cloudflare_D1-SQLite_Edge_DB-06b6d4?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Cloudflare D1" />
    <img src="https://img.shields.io/badge/React_18-Vite_7-3b82f6?style=for-the-badge&logo=react&logoColor=white" alt="React 18" />
    <img src="https://img.shields.io/badge/Hono-REST_API-E36002?style=for-the-badge&logo=hono&logoColor=white" alt="Hono" />
    <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/License-All_Rights_Reserved-e11d48?style=for-the-badge" alt="All Rights Reserved" />
  </p>

  <p>
    <a href="#-key-features">Features</a> •
    <a href="#-architecture">Architecture</a> •
    <a href="#-tech-stack">Tech Stack</a> •
    <a href="#-quick-start--deploy">Quick Start</a> •
    <a href="#-api-reference">API</a> •
    <a href="AkaiDrive.md">Product Spec</a>
  </p>
</div>

---

## ✨ Overview

**AkaiDrive** unifies multiple independent **Google Drive** accounts into one clean, fast, zero-VPS cloud workspace running at **[cloudex.eu.cc](https://cloudex.eu.cc)**. Instead of juggling fragmented 15 GB accounts manually, AkaiDrive tracks real provider quotas, picks the optimal Drive account automatically, and streams multi-GB uploads & downloads directly through **Cloudflare Workers** with **zero local disk buffering**.

---

## 🚀 Key Features

| Area | Capabilities |
| :--- | :--- |
| 🧠 **Smart Upload Routing & Failover** | Automatic destination selection using **`most_available`**, **`round_robin`**, or **`priority`** policies, conditional **routing rules** (folder/MIME/extension/size overrides), per-user reserve thresholds (`minFreeReserveBytes`), live capacity reservations across concurrent uploads, and automatic upload failover when auto-routed (preserving manual Drive pins). |
| ⚡ **Unlimited Chunked Streaming** | Shared chunk uploader (`chunk-uploader.ts`) slices files into **`16 MiB`** chunks (`256 KiB`-aligned) and streams them straight through Workers memory to Google Drive Resumable Uploads (`MAX_UPLOAD_SIZE=0`), bypassing Cloudflare's 100 MB per-request cap with automatic transient retries and failover. |
| 📂 **Virtual File & Folder Mesh** | Nested virtual folders across underlying Google Drives, folder uploads (`POST /api/folders/ensure-path`), zero-buffer streaming **ZIP STORE** downloads (folders, selected files, public folder shares; up to 200 files / 2 GiB), checksum-based **duplicate detection & advisor**, cross-account streaming **file migration & Drive evacuation**, search & filter (name, MIME, extension, size, date, account), type-coded file icons, inline media/code/PDF previews, HTTP Range streaming, `⌘K` command palette, bulk move/trash/restore/delete, and Recycle Bin auto-purge. |
| 🔐 **Security & Auth** | Email/password (`PBKDF2-SHA256`), **Google OAuth** sign-in, encrypted OAuth refresh tokens & webhook signing secrets (**`AES-256-GCM`**), HTTP-only `SameSite=Lax` sessions, CSRF Origin enforcement, SSRF-guarded outbound webhooks, and Cloudflare Cache API rate limiting (`429`). |
| 🤝 **Sharing, Drop-Zones & RBAC** | Public share links (optional min 8-char password protection, expiration, `maxDownloads`, access analytics, download toggles, folder ZIP downloads, sandboxed inline previews), reverse share **file-request drop-zones** (`/r/:token`, upload-only mode with size/budget caps), private user folder/file permissions (`viewer` / `editor` with recursive SQLite CTE inheritance), admin user management, and Google Drive access approvals. |
| 🛠️ **Developer API & Webhooks** | Scoped bearer API keys (`akd_live_...`, SHA-256 hashed; `files:read`, `files:write`, `files:delete`, optional folder pinning) with full chunked CRUD **`/api/v1/*`** endpoints, plus **`HMAC-SHA256`-signed outbound webhooks** (`file.uploaded`, `upload.failed`, `sync.conflict`, `storage.auth_expired`, `storage.low_quota`, `request.uploaded`) with SSRF validation and delivery logs. |
| 🔄 **Sync, Cron & Monitoring** | On-demand and scheduled Google Drive change-cursor sync with conflict detection, 15-minute Cloudflare Cron Trigger (`reconcileStaleUploads`, `cleanupExpiredUploads`, `recoverStaleSyncs`, `refreshStaleAccountQuotas`, `runScheduledSyncs`, `purgeExpiredRecycleBin`), debounced 24h low-quota / `auth_expired` alerts (email + webhook), and zero-cost Gmail delivery via Google Apps Script webhook. |

---

## 🏗️ Architecture

```mermaid
flowchart LR
  User["Browser SPA (React 18 + Tailwind v4)"] -->|16 MiB Chunks / Range| Worker["Cloudflare Worker (Hono API + Static Assets)"]
  APIClient["External API Client (akd_live_...)"] -->|Bearer Auth| Worker
  Worker -->|Drizzle ORM| D1[("Cloudflare D1 (SQLite - 18 Tables)")]
  Worker -->|Edge Throttle| Cache["Cloudflare Cache API Rate Limiter"]
  Worker -->|Zero-Buffer Stream| Drive["Google Drive API v3 (drive.file Scope)"]
  Worker -->|Transactional Email| Mail["Google Apps Script Mailer"]
  Worker -->|HMAC-SHA256 / SSRF Guard| Hooks["Outbound Webhooks"]
  Cron["Cron Trigger (*/15 * * * *)"] --> Worker
```

### Chunked Zero-Buffer Upload Flow

```mermaid
sequenceDiagram
  participant B as Browser (UploadContext)
  participant W as Cloudflare Worker (Hono)
  participant D as Cloudflare D1
  participant G as Google Drive API

  B->>W: POST /api/uploads/init (metadata + idempotencyKey)
  W->>D: Reserve quota & select Drive account
  W->>G: POST upload?uploadType=resumable
  G-->>W: Location: sessionUri
  W-->>B: 201 { uploadId, storageAccountName }
  loop Every 16 MiB Slice
    B->>W: PUT /api/uploads/:id/chunk (x-chunk-start, x-chunk-final)
    W->>G: PUT sessionUri (zero-buffer ReadableStream + Content-Range)
    G-->>W: 308 Resume Incomplete (or 200 File Metadata on final)
  end
  W->>D: Batch finalize file record & release reservation
```

---

## 🧰 Tech Stack

- **Frontend (`apps/web`)**: React 18, TypeScript, Vite 7, Tailwind CSS v4, React Router 7 (route-level code splitting), Framer Motion (`<MotionConfig reducedMotion="user">`), Lucide Icons — unified `zinc` + `#09090b` design system with pre-paint `akaidrive_theme` initialization (`prefers-color-scheme` fallback), `.glass-panel` floating chrome vs. `.surface-card` inner surfaces, shared `components/ui/*` primitives, `ErrorBoundary`, `ToastContext`, grouped sidebar navigation (`Workspace`, `Infrastructure`, `Developer & Account`), `/logo.png` brand mark, `⌘K` command palette, modal focus trapping, skip-to-content link, and tabbed Settings.
- **Backend & Edge Runtime (`apps/api`)**: Hono 4, Zod validation, WebCrypto (`PBKDF2`, `AES-256-GCM`, `HMAC-SHA256`, `SHA-256`), Cloudflare Workers + Workers Static Assets + Cron Triggers (`*/15 * * * *`).
- **Database (`apps/api/drizzle`)**: Cloudflare D1 (SQLite) managed with Drizzle ORM (`0.38`) & Drizzle Kit migrations (`18` tables: `users`, `sessions`, `password_reset_tokens`, `settings`, `storage_accounts`, `routing_state`, `folders`, `files`, `uploads`, `api_keys`, `shares`, `permissions`, `activities`, `sync_jobs`, `migration_jobs`, `routing_rules`, `webhooks`, `webhook_deliveries`).
- **Shared Contract (`packages/shared`)**: Shared TypeScript domain types (`ApiKeyScope`, `ShareMode`, `MigrationJobStatus`, `WebhookEventType`, etc.), preview MIME resolvers, and helpers.
- **CLI & Testing**: Cloudflare `cf` CLI, Vitest 2 (`19` test suites / `185` unit & integration tests).

---

## 📁 Project Structure

```text
AkaiDrive/
├── apps/
│   ├── api/                 # Hono API, D1 schema/migrations (18 tables), routing/sync/upload/migration/webhook services & Vitest tests
│   └── web/                 # React SPA (12 pages), cloudflare.config.ts, Vite build & public assets
├── packages/
│   └── shared/              # Shared TypeScript types and MIME/preview utilities
├── AkaiDrive.md             # Full Product Requirements & Architecture Specification
├── LICENSE                  # All Rights Reserved — Abdurrahman
└── package.json             # npm workspaces scripts (dev, build, deploy, test, typecheck, db:*)
```

---

## ⚡ Quick Start & Deploy

### 1. Install Dependencies

```bash
npm install
npm --workspace=@akaidrive/shared run build
```

### 2. Local Development (`cf dev`)

```bash
cp apps/web/.dev.vars.example apps/web/.dev.vars
# Set required SESSION_SECRET (>=16 chars) and ENCRYPTION_KEY (64-char hex),
# plus optional GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MAIL_WEBHOOK_URL, MAIL_WEBHOOK_SECRET
npm run db:migrate:local
npm run dev
```

### 3. Production Deployment on Cloudflare Workers + D1

1. Sign in with `cf`:
   ```bash
   cd apps/web && npx cf auth login
   ```
2. Create your D1 database and update its `id` + production `APP_URL`/`API_URL` inside [`apps/web/cloudflare.config.ts`](apps/web/cloudflare.config.ts):
   ```bash
   cd apps/web && npx cf d1 create --name akaidrive
   ```
3. Apply remote SQLite migrations:
   ```bash
   npm run db:migrate:remote -- <D1_DATABASE_ID>
   ```
4. Upload secrets (`SESSION_SECRET`, `ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MAIL_WEBHOOK_URL`, `MAIL_WEBHOOK_SECRET`) on first setup and deploy:
   ```bash
   npm run typecheck && npm test
   cd apps/web && npx cf deploy --secrets-file <path-to-secrets.json>
   # Subsequent deploys once secrets are set:
   npm run deploy
   ```

---

## 🔌 API Highlights

| Endpoint Group | Purpose |
| :--- | :--- |
| `/api/health` | Worker health check |
| `/api/auth/*` | Register, login, logout, session `/me`, `/public-config`, Google OAuth `/google/start` (accepts validated `login_hint` for `connect_drive`) & `/callback` (requires a stored or newly issued `refresh_token`), email verify, password reset, user preferences |
| `/api/dashboard` & `/api/activities` | Pool overview, per-account utilization, recent files, activity feed & clearing |
| `/api/storage-accounts/*` | Request Drive access, list/update (incl. `lowSpaceAlertPct`)/disconnect accounts, test connection, refresh quota, Drive sync & job history, `POST /:id/evacuate` |
| `/api/uploads/*` | List recent uploads, `init` (with failover support), chunked `PUT /:id/chunk` (`16 MiB` slices), `cancel` |
| `/api/files/*` & `/api/folders/*` | Paginated search/filtering, Range downloads/previews, bulk actions, trash/restore, conflict resolution, `GET /api/files/duplicates`, `POST /api/files/check-duplicate`, `POST /api/folders/ensure-path`, `GET /api/folders/:id/download`, `POST /api/files/download-zip` |
| `/api/migrations/*` | Queue, list, chunk-step (`POST /:id/step`), and cancel cross-account streaming file migrations |
| `/api/routing-rules/*` | List, create, update, and delete conditional upload routing rules (folder/MIME/extension/size) |
| `/api/webhooks/*` | CRUD, test ping (`POST /:id/test`), and delivery history logs for `HMAC-SHA256`-signed outbound webhooks |
| `/api/shares/*`, `/api/public/shares/:token*` & `/api/public/requests/:token/*` | Password-locked or open public links (incl. `maxDownloads`, access analytics, `/download-zip`), upload-only drop-zone requests (`/r/:token`: `init`, `chunk/:uploadId`, `cancel/:uploadId`), private folder permissions, shared browser |
| `/api/v1/*` & `/api/api-keys` | Scoped & optional folder-pinned bearer-key API (`akd_live_...`): `POST /uploads`, `POST /uploads/init`, `PUT /uploads/:id/chunk`, `GET /files`, `GET /files/:id/content`, `DELETE /files/:id`, `POST /folders` |
| `/api/admin/*` | OAuth settings, recycle retention days, email verification toggle, user role/access management |

---

## 🧪 Verification

```bash
npm run typecheck   # TypeScript checks across @akaidrive/shared, @akaidrive/api, @akaidrive/web
npm test            # Vitest suite (19 files, 185 tests)
npm run build       # @akaidrive/shared + Worker bundle + route-split SPA assets
```

---

## 📄 License

Copyright &copy; 2026 **Abdurrahman**. All rights reserved. See [LICENSE](LICENSE) for full terms.

---

<div align="center">
  Built by <a href="https://github.com/Akai-Abd"><strong>Abdurrahman</strong></a>
</div>
