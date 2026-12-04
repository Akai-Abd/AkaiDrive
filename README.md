<div align="center">
  <img src="https://cloudex.eu.cc/logo.png" alt="AkaiDrive Logo" width="410" height="410" />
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
| 🧠 **Smart Upload Routing** | Automatic destination selection using **`most_available`**, **`round_robin`**, or **`priority`** policies, per-user reserve thresholds (`minFreeReserveBytes`), and live capacity reservations across concurrent uploads. |
| ⚡ **Unlimited Chunked Streaming** | Browser slices files into **`16 MiB`** chunks (`256 KiB`-aligned) and streams them straight through Workers memory to Google Drive Resumable Uploads (`MAX_UPLOAD_SIZE=0`), bypassing Cloudflare's 100 MB per-request cap with automatic transient retries. |
| 📂 **Virtual File & Folder Mesh** | Nested virtual folders across underlying Google Drives, search & filter (name, MIME, extension, size, date, account), inline media/code/PDF previews, HTTP Range streaming, bulk move/trash/restore/delete, and Recycle Bin auto-purge. |
| 🔐 **Security & Auth** | Email/password (`PBKDF2-SHA256`), **Google OAuth** sign-in, encrypted OAuth refresh tokens (**`AES-256-GCM`**), HTTP-only `SameSite=Lax` sessions, CSRF Origin enforcement, and Cloudflare Cache API rate limiting (`429`). |
| 🤝 **Sharing & RBAC** | Public share links (optional password protection, expiration, download toggles), private user folder/file permissions (`viewer` / `editor` with recursive inheritance), admin user management, and Google Drive access approvals. |
| 🛠️ **Developer Upload API** | Scoped bearer API keys (`akd_live_...`, SHA-256 hashed) with **`POST /api/v1/uploads`** for automated scripts and backups. |
| 🔄 **Sync, Cron & Email** | On-demand Google Drive change-cursor sync with conflict detection, 15-minute Cloudflare Cron Trigger (`reconcileStaleUploads`, `cleanupExpiredUploads`, `purgeExpiredRecycleBin`), and zero-cost Gmail delivery via Google Apps Script webhook. |

---

## 🏗️ Architecture

```mermaid
flowchart LR
  User["Browser SPA (React 18 + Tailwind v4)"] -->|16 MiB Chunks / Range| Worker["Cloudflare Worker (Hono API + Static Assets)"]
  APIClient["External API Client (akd_live_...)"] -->|Bearer Auth| Worker
  Worker -->|Drizzle ORM| D1[("Cloudflare D1 (SQLite - 14 Tables)")]
  Worker -->|Edge Throttle| Cache["Cloudflare Cache API Rate Limiter"]
  Worker -->|Zero-Buffer Stream| Drive["Google Drive API v3 (drive.file Scope)"]
  Worker -->|Transactional Email| Mail["Google Apps Script Mailer"]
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

- **Frontend (`apps/web`)**: React 18, TypeScript, Vite 7, Tailwind CSS v4, React Router 7 (route-level code splitting), Framer Motion, Lucide Icons, Three.js / `@react-three/fiber` (Dashboard 3D Storage Core).
- **Backend & Edge Runtime (`apps/api`)**: Hono 4, Zod validation, WebCrypto (`PBKDF2`, `AES-256-GCM`, `HMAC-SHA256`, `SHA-256`), Cloudflare Workers + Workers Static Assets + Cron Triggers.
- **Database (`apps/api/drizzle`)**: Cloudflare D1 (SQLite) managed with Drizzle ORM (`0.38`) & Drizzle Kit migrations (`14` tables).
- **Shared Contract (`packages/shared`)**: Shared TypeScript domain types, preview MIME resolvers, and helpers.
- **CLI & Testing**: Cloudflare `cf` CLI, Vitest 2 (8 test suites / 36 unit & integration tests), Miniflare `workerd` E2E verification.

---

## 📁 Project Structure

```text
AkaiDrive/
├── apps/
│   ├── api/                 # Hono API, D1 schema/migrations, routing/sync/upload services & tests
│   └── web/                 # React SPA, cloudflare.config.ts, Vite build & public assets
├── packages/
│   └── shared/              # Shared TypeScript types and MIME/preview utilities
├── AkaiDrive.md             # Full Product Requirements & Architecture Specification
├── LICENSE                  # All Rights Reserved — Abdurrahman
└── package.json             # npm workspaces scripts (dev, build, deploy, test, typecheck)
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
cp .dev.vars.example apps/web/.dev.vars
# Fill SESSION_SECRET, ENCRYPTION_KEY (64-char hex), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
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
4. Upload secrets via a secrets JSON file (`SESSION_SECRET`, `ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MAIL_WEBHOOK_URL`, `MAIL_WEBHOOK_SECRET`) and deploy:
   ```bash
   npm run typecheck && npm test
   cd apps/web && npx cf deploy --secrets-file <path-to-secrets.json>
   ```

---

## 🔌 API Highlights

| Endpoint Group | Purpose |
| :--- | :--- |
| `/api/auth/*` | Register, login, logout, session `/me`, Google OAuth `/google/start` & `/callback`, email verify, password reset |
| `/api/storage-accounts/*` | Request Drive access, list accounts, test connection, refresh quota, Drive sync & job history |
| `/api/uploads/*` | `init`, chunked `PUT /:id/chunk` (`16 MiB` slices), `stream`, `cancel`, `retry` |
| `/api/files/*` & `/api/folders/*` | Paginated search/filtering, Range downloads/previews, bulk actions, trash/restore, conflict resolution |
| `/api/shares/*` & `/api/public/shares/:token` | Password-locked or open public links, private folder permissions, shared browser |
| `/api/v1/uploads` & `/api/api-keys` | Programmatic bearer-key uploads (`akd_live_...`) |
| `/api/admin/*` | OAuth settings, recycle retention days, email verification toggle, user role/access management |

---

## 🧪 Verification

```bash
npm run typecheck   # TypeScript checks across @akaidrive/shared, @akaidrive/api, @akaidrive/web
npm test            # Vitest suite (8 files, 36 tests)
npm run build       # Worker bundle + route-split SPA assets
```

---

## 📄 License

Copyright &copy; 2026 **Abdurrahman**. **All Rights Reserved.**  
See [LICENSE](LICENSE) for full terms.

---

<div align="center">
  <strong>Build By Abdurrahman</strong> &bull; All Rights Reserved &copy; 2026 Abdurrahman
</div>
