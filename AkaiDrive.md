# **AkaiDrive — Product Requirements Document (PRD)**

Product specification

Version 1.0

# **AkaiDrive**

## Unified Cloud Storage Management Platform

Connect multiple Google Drive accounts into one intelligent storage platform.

| Document property    | Details                                          |
| -------------------- | ------------------------------------------------ |
| Product name         | AkaiDrive                                        |
| Product category     | Cloud Storage Management                         |
| Document type        | Product & Technical Architecture Specification   |
| Version              | 2.2 (Tier 1 & Tier 2 Roadmap Release)          |
| Status               | Implemented (`https://cloudex.eu.cc`; Google Drive only) |
| Target platform      | Web application (React 18 SPA + Hono Edge API)   |
| Deployment           | Cloudflare Workers + Static Assets + D1 + Cron   |
| Primary audience     | Individuals, developers, small teams             |
| Storage integrations | Google Drive (`drive.file` OAuth scope)          |
| Authentication       | Email/password (`PBKDF2`), Google OAuth          |
| Architecture         | Zero-disk 16 MiB chunked edge streaming          |
| UI Design System     | Unified `zinc` + `#09090b` UI (`Tailwind v4`)    |
| Primary objective    | Unified storage management                       |

# **1. Executive Summary**

## **1.1 Product Overview**

AkaiDrive is a self-hosted cloud storage management platform that unifies multiple Google Drive accounts into a single virtual storage environment.

Users frequently maintain multiple Google accounts to obtain additional cloud storage. However, each account operates independently, creating fragmented storage, inefficient capacity utilization, and complicated file management.

AkaiDrive solves this problem by providing a centralized interface that connects multiple Google Drive accounts and intelligently distributes uploaded files based on configurable storage allocation policies.

Users interact with AkaiDrive as though they are using one large cloud storage system, regardless of how many underlying Google Drive accounts are connected.

AkaiDrive provides:

- Unified storage dashboard.
- Intelligent upload distribution.
- Multi-account file management.
- Virtual folder organization.
- File previews and downloads.
- Public and private file sharing.
- Developer upload API.
- Multi-user access control.
- Self-hosted deployment.

## **1.2 Product Vision**

**Make fragmented cloud storage behave like one unified, intelligent, and manageable storage platform.**

## **1.3 Core Value Proposition**

# **One interface. Multiple storage providers. Intelligent distribution.**

**Unified storage**

Combine multiple storage accounts into one dashboard.

**Smart uploads**

Automatically choose the appropriate storage destination.

**File management**

Manage files through a familiar file-manager experience.

**Flexible sharing**

Share files and folders through controlled access.

**Developer API**

Automate uploads using API keys.

**Self-hosted**

Maintain control over the application and storage infrastructure.

# **2. Problem Statement**

## **2.1 Current Problems**

Users managing multiple cloud storage accounts experience several challenges.

| Problem               | Description                                 | Impact                  |
| --------------------- | ------------------------------------------- | ----------------------- |
| Fragmented storage    | Storage exists across multiple accounts     | Difficult to manage     |
| Uneven utilization    | One account fills before others             | Wasted capacity         |
| Manual uploads        | Users select accounts manually              | Inefficient workflows   |
| Disconnected folders  | Each provider has separate organization     | Poor discoverability    |
| Sharing complexity    | Separate sharing settings per provider      | Difficult collaboration |
| Developer limitations | No unified upload interface                 | More integration work   |
| Provider dependency   | Applications depend on individual providers | Limited flexibility     |

## **2.2 Proposed Solution**

AkaiDrive introduces a virtual storage abstraction layer.

Instead of interacting directly with individual storage providers, users interact with AkaiDrive.

AkaiDrive manages:

1. Storage provider connections.
2. Available capacity tracking.
3. File metadata and organization.
4. Upload destination selection.
5. Provider-specific file operations.
6. Access permissions.
7. Sharing and API operations.

## **2.3 Important Product Constraint**

AkaiDrive does not physically merge storage providers.

It provides a unified logical interface over independent storage systems.

For example:

**Connected storage**

**Google Drive A**

# **15 GB**

Example quota

**Google Drive B**

# **15 GB**

Example quota

**Google Drive C**

# **15 GB**

Example quota

**Unified storage dashboard**

# **45 GB**

Illustrative Google Drive quotas, not a guaranteed combined usable capacity.

Google Drive storage may be shared across Google services and can be subject to account-level restrictions.

Therefore, AkaiDrive must distinguish between:

- Known capacity.
- Used capacity.
- Available capacity.
- Estimated capacity.
- Unknown capacity.

It must never present unknown capacity as unlimited confirmed storage.

# **3. Product Goals and Non-Goals**

## **3.1 Primary Goals**

| ID   | Goal                                   | Priority |
| ---- | -------------------------------------- | -------- |
| G-01 | Connect multiple Google Drive accounts | P0       |
| G-03 | Display unified storage information    | P0       |
| G-04 | Automatically distribute uploads       | P0       |
| G-05 | Provide a unified file manager         | P0       |
| G-06 | Support nested virtual folders         | P0       |
| G-07 | Provide file previews                  | P1       |
| G-08 | Support public and private sharing     | P1       |
| G-09 | Provide external upload API            | P1       |
| G-10 | Support multiple application users     | P1       |
| G-11 | Provide activity logs                  | P1       |

## **3.2 Non-Goals**

The following are explicitly outside the initial product scope:

- Physically merging storage provider accounts.
- Increasing the storage quota provided by Google.
- Synchronizing arbitrary local desktop folders.
- Replacing the Google Drive management console.
- Building a native desktop application.
- Building native Android or iOS applications.
- Real-time collaborative document editing.
- Full Google Drive desktop synchronization.
- Guaranteeing identical provider functionality across all integrations.
- Providing unlimited storage independently of connected providers.

# **4. Target Users and Personas**

## **4.1 Individual Storage User**

**Profile:** Someone with multiple Google accounts.

Needs:

- Unified storage dashboard.
- Automatic upload distribution.
- Easy file organization.
- Search across connected accounts.
- Public sharing.

## **4.2 Developer**

**Profile:** Developer managing application uploads and automated backups.

Needs:

- API keys.
- Programmatic uploads.
- cURL examples.
- JavaScript examples.
- Upload status and error responses.
- Revocable API credentials.

## **4.3 Self-Hosted Administrator**

**Profile:** Server owner deploying and maintaining AkaiDrive.

Needs:

- Application configuration.
- Google OAuth configuration.
- User management.
- Security controls.
- Activity monitoring.

## **4.4 Team Member**

**Profile:** User invited to access shared files or folders.

Needs:

- View shared content.
- Upload or modify files when authorized.
- Search accessible files.
- Manage shared content according to permissions.

# **5. User Roles and Permissions**

AkaiDrive must implement role-based access control.

## **5.1 Roles**

| Capability                         | Admin | User | Viewer      |
| ---------------------------------- | ----- | ---- | ----------- |
| View own files                     | Yes   | Yes  | Shared only |
| Upload files                       | Yes   | Yes  | No          |
| Delete own files                   | Yes   | Yes  | No          |
| Manage own storage                 | Yes   | Yes  | No          |
| Connect personal providers         | Yes   | Yes  | No          |
| Manage users                       | Yes   | No   | No          |
| Configure Google OAuth credentials | Yes   | No   | No          |
| Manage API keys                    | Yes   | Yes  | No          |
| View admin activity                | Yes   | No   | No          |

**Important distinction:** The administrator role must not automatically grant unrestricted access to every user's private files unless an explicit administrative policy permits it.

## **5.2 Sharing Permissions**

Files and folders support:

- Owner.
- Viewer.
- Editor.

| Permission                | Viewer       | Editor        |
| ------------------------- | ------------ | ------------- |
| Preview                   | Yes          | Yes           |
| Download                  | Configurable | Yes           |
| Upload into shared folder | No           | Yes           |
| Rename                    | No           | Yes           |
| Move                      | No           | Yes           |
| Delete                    | No           | Configurable  |
| Invite others             | No           | No by default |

Permissions should inherit from shared folders unless an explicit exception is configured.

# **6. Functional Requirements**

This section defines the core product behavior.

Priority definitions:

- P0: Required for initial usable release.
- P1: Important for first production release.
- P2: Future enhancement.

## **6.1 Authentication and Account Management**

P0

### **FR-AUTH-001: Email Registration**

Users must be able to register using:

- Name.
- Email address.
- Password.
- Password confirmation.

Requirements:

- Validate email format.
- Enforce password policy.
- Prevent duplicate accounts.
- Hash passwords using a modern password hashing algorithm.
- Support optional reCAPTCHA.
- Support email verification as a configurable deployment setting.

### **FR-AUTH-002: Login**

Users must authenticate using email and password.

The application must provide:

- Login.
- Logout.
- Forgot password.
- Password reset.
- Session expiration.
- Secure session management.

### **FR-AUTH-003: Google Sign-In**

Users can select Continue with Google.

Requirements:

1. Authenticate through Google OAuth.
2. Create an application user if one does not exist.
3. Associate the Google identity with the application account.
4. Connect the authorized Google Drive account when Drive permissions are granted.
5. Display the connected account in storage management.

Google authentication and Google Drive authorization should be treated as separate scopes and permissions, even if they are completed in one onboarding flow.

### **FR-AUTH-004: Registration Control**

Administrator must be able to disable public registration.

Configuration:

```
ALLOW_REGISTRATION=false
```

When disabled:

- New account registration is blocked.
- Existing users can still log in.
- Administrators can still manage users.

### **FR-AUTH-005: Role Management (Implemented)**

Administrators manage user roles (`admin` / `user`), Drive access approvals, and user removals through **Settings → Admin** (`PATCH /api/admin/users/:id/role`, `PATCH /api/admin/users/:id/drive-access`, `DELETE /api/admin/users/:id`).

Requirements:

- Validate user existence and target role (`admin` | `user`).
- Prevent administrators from demoting or removing themselves.
- Ensure at least one administrator remains active.

## **6.2 Storage Provider Management**

P0

### **FR-STORAGE-001: Google Drive Integration**

Users must be able to connect multiple Google Drive accounts.

Each connection must maintain:

- Provider identifier.
- Account email.
- Display name.
- Provider account ID.
- OAuth access token.
- Refresh token.
- Token expiration.
- Connection status.
- Last synchronization time.
- Available storage information.
- Connection creation date.

OAuth tokens must be encrypted at rest.

### **FR-STORAGE-002: Google Drive Root Folder**

AkaiDrive must create or locate a root folder named:

```
Akaidrive/
```

Uploaded files must be stored within this folder.

The application should not modify unrelated files outside its managed namespace.

### **FR-STORAGE-004: Account Management**

Users must be able to:

- Add a storage account.
- Edit account details.
- Test connection.
- Disconnect an account.
- Reconnect an account (available for both `auth_expired` and `disconnected` accounts, passing `login_hint` for the account email; Drive OAuth callbacks without either a newly issued or retained `refresh_token` are rejected with a reconnect error instead of saving `connected`).
- Enable or disable a storage destination.
- Change upload priority.
- View storage statistics.

Disconnecting must not delete files from the underlying provider.

### **FR-STORAGE-005: Provider Health**

Each provider must have a status:

- Connected.
- Disconnected.
- Authentication expired.
- Error.
- Disabled.
- Synchronizing.

The UI must communicate failures clearly.

## **6.3 Unified Storage Dashboard**

P0

### **FR-DASH-001: Combined Storage Overview**

The dashboard must show:

- Total known capacity.
- Total used capacity.
- Total known available capacity.
- Number of connected providers.
- Number of stored files.
- Total managed file size.
- Recent uploads.

The dashboard must distinguish known capacity from estimated or unavailable capacity.

### **FR-DASH-002: Per-Account Quota Tracker**

Each provider card must display:

- Provider name.
- Account identifier.
- Used storage.
- Available storage.
- Total quota, if known.
- Utilization percentage, if computable.
- Last quota update.
- Connection status.

### **FR-DASH-003: Storage Usage Visualization**

Display storage utilization using progress indicators.

Example:

**Storage overview**

# **32.4 GB**

Illustrative known storage usage

**Google Drive A**

10.8 / 15 GB

**Google Drive B**

5.7 / 15 GB

**Google Drive C**

13.5 / 15 GB

Illustrative dashboard data only.

### **FR-DASH-004: Refresh Storage Information**

Users must be able to refresh provider quota information.

The application should also refresh automatically at configurable intervals.

Quota data must include a timestamp to communicate its freshness.

## **6.4 Intelligent Upload Routing**

P0

This is one of AkaiDrive's most important product capabilities.

### **FR-UPLOAD-001: Automatic Destination Selection**

When uploading a file, AkaiDrive must determine the appropriate destination based on the selected routing policy.

Routing must consider:

- File size.
- Available capacity.
- Provider availability.
- Account enabled status.
- Provider upload limits.
- User-defined priority.
- Optional minimum free-space reserve.

A destination must not be selected if the file cannot safely fit within its available capacity.

### **FR-UPLOAD-002: Routing Policies**

AkaiDrive must support three policies.

**Policy A: Most Available Space**

Select the enabled provider with the greatest known available capacity.

Example:

| Provider       | Available |
| -------------- | --------- |
| Google Drive A | 3 GB      |
| Google Drive B | 9 GB      |
| Google Drive C | 5 GB      |

Selected destination: Google Drive B.

**Policy B: Round-Robin**

Distribute files sequentially across eligible providers.

Example:

```
File 1 → Account A
File 2 → Account B
File 3 → Account C
File 4 → Account A
```

Round-robin must skip ineligible providers and remain safe under concurrent uploads.

**Policy C: Priority Order**

Allow users to configure the preferred destination order.

Example:

```
1. Google Drive B
2. Google Drive A
3. Google Drive C
```

The first eligible destination must be selected.

### **FR-UPLOAD-003: Manual Destination**

Users must also be able to override automatic routing and select a specific storage destination.

### **FR-UPLOAD-004: Upload Progress**

The upload interface must show:

- File name.
- File size.
- Destination.
- Uploaded bytes.
- Progress percentage.
- Upload speed.
- Estimated remaining time.
- Upload status.

Possible states:

- Queued.
- Preparing.
- Uploading.
- Processing.
- Completed.
- Failed.
- Cancelled.

### **FR-UPLOAD-005: Upload Retry**

Failed uploads must support retry where technically possible.

The retry mechanism must avoid duplicate file creation.

### **FR-UPLOAD-006: Large File Support**

The application must support streaming and Google Drive resumable upload mechanisms.

The application must not load complete files into application memory.

Use Google Drive's supported resumable upload mechanism.

### **FR-UPLOAD-007: Upload Safety**

Before an upload:

1. Authenticate the user.
2. Validate permissions.
3. Validate file metadata.
4. Check size restrictions.
5. Select destination.
6. Reserve or account for expected capacity.
7. Stream the upload.
8. Verify provider completion.
9. Save file metadata.
10. Record activity.

Capacity reservation must be atomic enough to prevent concurrent uploads from overcommitting the same known quota.

### **FR-UPLOAD-008: Failure Handling & Automatic Failover (Implemented)**

If the selected provider fails during auto-routed uploads:

- Record the failure and release any capacity reservation.
- Clean up incomplete resumable uploads where possible.
- Automatically retry on an eligible fallback Drive account via `excludeAccountIds` when the upload was auto-routed (`x-allow-failover: 1`), while **strictly honoring manual destination overrides** (never silently failing over when a user explicitly pins Drive A).
- Avoid creating duplicate file records.

### **FR-UPLOAD-009: Conditional Routing Rules (Implemented)**

Users configure prioritized routing rules (`routing_rules` table, `/api/routing-rules/*`, **Settings → Routing Rules**) matching any combination of:

- Target virtual folder (including descendants via ancestor lookup).
- MIME prefix (e.g., `video/`, `image/`).
- File extension (e.g., `zip`, `mp4`).
- Minimum/maximum file size (`minSizeBytes`, `maxSizeBytes`).

Rules override the target Drive account or routing policy (`most_available`, `round_robin`, `priority`) before falling back to the user's default routing policy.

## **6.5 File Management**

P0

### **FR-FILE-001: Unified File Browser**

Users must be able to browse files across all connected storage providers.

Supported layouts:

- List view.
- Grid view.

The file manager should include:

- Breadcrumb navigation.
- Folder navigation.
- File selection.
- Sorting.
- Filtering.
- Context menus.
- Bulk actions.

### **FR-FILE-002: Virtual Folders**

AkaiDrive must support logical folders independent of physical provider folders.

Users can:

- Create folders.
- Create nested folders.
- Rename folders.
- Move folders.
- Delete folders.
- Assign colors.
- Assign icons.

Virtual folder organization must be stored in AkaiDrive's metadata database.

### **FR-FILE-003: Folder Organization Model**

A file should belong to a logical AkaiDrive folder while its physical storage location is maintained separately.

Example:

```
AkaiDrive
│
├── Documents
│   ├── Reports
│   └── Invoices
│
├── Images
│   ├── Personal
│   └── Projects
│
└── Videos
```

The physical object resides in one of the connected Google Drive accounts without changing its logical location.

### **FR-FILE-004: File Operations**

Supported operations:

| Operation        | Requirement |
| ---------------- | ----------- |
| Upload           | Required    |
| Download         | Required    |
| Preview          | Required    |
| Rename           | Required    |
| Move             | Required    |
| Delete           | Required    |
| Restore          | Required    |
| Permanent delete | Required    |
| Bulk selection   | Required    |
| Bulk delete      | Required    |
| Bulk move        | Required    |

### **FR-FILE-005: Recycle Bin**

Deleted files should enter the AkaiDrive recycle bin.

Requirements:

- Track deletion time.
- Track original folder.
- Track original provider.
- Support restoration.
- Support permanent deletion.
- Allow configurable retention.

Important: Recycle bin restoration depends on whether the underlying provider object still exists.

### **FR-FILE-006: File Search**

The global search bar must support:

- File name.
- File extension.
- File type.
- Storage account.
- File size.
- Upload date.
- Modified date.

Filters should be combinable.

### **FR-FILE-007: Sorting**

Supported sorting:

- Name.
- Size.
- Date created.
- Date modified.
- Date uploaded.
- File type.

### **FR-FILE-008: File Preview**

Preview support:

| File type | Preview |
| --------- | ------- |
| JPEG      | Yes     |
| PNG       | Yes     |
| GIF       | Yes     |
| WebP      | Yes     |
| MP4       | Yes     |
| WebM      | Yes     |
| PDF       | Yes     |
| TXT       | Yes     |
| CSV       | Yes     |

The preview system must enforce file permissions and avoid exposing private provider credentials.

### **FR-FILE-009: Checksum Duplicate Detection & Advisor (Implemented)**

- Indexes `(user_id, checksum, size_bytes)` on `files` (`files_user_checksum_size_idx`).
- Exposes `GET /api/files/duplicates` (grouped exact checksum matches with reclaimable bytes) and `POST /api/files/check-duplicate` (pre-upload warning), surfaced in `FilesPage` as a Duplicates Advisor view.
- Deduplication deletes redundant physical file rows safely rather than introducing virtual ref-counted blobs, preserving the `files_storage_provider_id_idx` unique index.

### **FR-FILE-010: Folder Upload & Streaming ZIP Store Downloads (Implemented)**

- `POST /api/folders/ensure-path` creates nested virtual folders for directory uploads while rejecting `..` traversal or absolute path segments and deduplicating overlapping prefixes.
- Zero-buffer **ZIP STORE** streaming (method `0`, IEEE 802.3 CRC-32, capped at `200` files / `2 GiB`) powers `GET /api/folders/:id/download`, `POST /api/files/download-zip`, and `GET /api/public/shares/:token/download-zip` with D1 `IN` query chunking (`50` IDs/batch) and path-traversal sanitization.

### **FR-FILE-011: Cross-Account Streaming Migration & Drive Evacuation (Implemented)**

- Tracks migrations in `migration_jobs` via `/api/migrations/*` (`POST /`, `GET /`, `POST /:id/step`, `POST /:id/cancel`) and full-account evacuation via `POST /api/storage-accounts/:id/evacuate`.
- Streams content in `16 MiB` (`64 × 256 KiB`) chunks directly from source Drive to destination Drive, verifies copied `sizeBytes` before atomically swapping metadata via `db.batch`, and **never deletes the source Drive object until the swap succeeds**.

## **6.6 Google Drive Synchronization**

P0

### **FR-SYNC-001: Manual Sync Drive**

Users must be able to trigger synchronization from the interface.

The synchronization process must:

1. Identify the connected account.
2. Scan the AkaiDrive-managed Drive folder.
3. Retrieve changes since the last sync where supported.
4. Detect new files.
5. Detect renamed files.
6. Detect deleted files.
7. Detect externally moved files.
8. Update AkaiDrive metadata.
9. Record synchronization results.

### **FR-SYNC-002: Synchronization Scope**

The initial implementation must synchronize only the AkaiDrive-managed root folder.

It must not import or manage the user's entire Google Drive.

### **FR-SYNC-003: Conflict Resolution**

If a file is modified externally and internally, the system must detect the conflict.

The system must not silently overwrite newer content.

Conflict resolution should provide:

- Keep AkaiDrive version.
- Keep provider version.
- Save both versions (implemented as an independent Google Drive copy via `copy()` so deleting one never removes the other).

### **FR-SYNC-004: Synchronization Status**

Show:

- Last successful sync.
- Current sync status.
- Number of changes.
- Number of errors.
- Failed items.

### **FR-SYNC-005: Background Sync & Quota Health Monitoring (Implemented)**

- The 15-minute Cron Trigger rotates stale account quota checks (`refreshStaleAccountQuotas`, default `6h` staleness, `3` accounts/run, excluding `auth_expired` and backing off recent errors) and background Drive change-cursor syncs (`runScheduledSyncs`, default `1h` staleness, `1` account/run).
- Low-quota (`lowSpaceAlertPct`, default `90%`) and `auth_expired` alerts fire on a `24h` per-account cooldown (`lastAlertedAt`) to respect the Apps Script `100` emails/day cap. Outbound webhooks (`storage.low_quota`, `storage.auth_expired`) dispatch independently of email success/failure (and even if owner email is missing), stamping `lastAlertedAt` whenever either email or a matching webhook runs.

## **6.7 Sharing and Collaboration**

P1

### **FR-SHARE-001: Public Sharing**

Users must be able to generate public links.

A share record must contain:

- Unique identifier.
- File or folder reference.
- Share token.
- Owner.
- Expiration.
- Password protection setting.
- Download permission.
- Active status.
- Creation date.

Example:

```
https://your-domain.com/s/abc123xyz
```

### **FR-SHARE-002: Public Viewer**

The viewer must support:

- Images.
- Videos.
- PDFs.
- Text / CSV files.
- Download controls according to permissions.

### **FR-SHARE-003: Embed Mode**

Publicly shared content must support embedding.

Example:

```
<iframe
  src="https://your-domain.com/embed/abc123xyz"
  width="100%"
  height="600"
  allowfullscreen>
</iframe>
```

Embed access must follow the same authorization rules as the original public share.

### **FR-SHARE-004: Private Invitations**

Users must be able to invite other registered users to files and folders.

Supported roles:

- Viewer.
- Editor.

### **FR-SHARE-005: Share Management**

Owners must be able to:

- View active shares.
- Change permissions.
- Revoke access.
- Set expiration.
- Regenerate links.

### **FR-SHARE-006: Share Security**

Public links must use cryptographically secure random tokens.

The system must support:

- Rate limiting.
- Optional password protection (minimum `8` characters).
- Sandboxed inline preview headers (`Content-Security-Policy: sandbox` for non-PDF inline responses and unsafe XML/HTML/SVG MIME downgrades to `text/plain`); `PublicSharePage` fetches text previews and renders them as escaped text inside a dark `<pre>` block instead of an iframe.
- Expiration.
- Revocation.
- Access logging & analytics (`accessCount`, `lastAccessedAt`, optional `maxDownloads` cap with refund on first-entry ZIP open failure).
- Download restrictions and folder ZIP downloads (`GET /api/public/shares/:token/download-zip`).

### **FR-SHARE-007: Reverse Share Drop-Zones (Implemented)**

- Share links support `mode: 'view' | 'upload'`. Upload-only drop-zone links (`/r/:token`) accept chunked uploads into a target folder via `POST /api/public/requests/:token/init`, `PUT /api/public/requests/:token/chunk/:uploadId`, and `POST /api/public/requests/:token/cancel/:uploadId`.
- Enforce optional password unlock, `maxFileSizeBytes`, and atomic `maxTotalBytes` / `uploadedTotalBytes` budget reservations (with automatic refund on cancel/failure), rate limiting, and `request.uploaded` webhook dispatch.
- Upload-mode tokens strictly reject `GET /api/public/shares/:token/content` and `download-zip` and never expose existing files in the target folder.

### **FR-SHARE-008: Folder Permission Inheritance Query (Implemented)**

- `getUserAccessForFolder` resolves inherited grants via a single SQLite `WITH RECURSIVE` CTE (max depth `32`, cycle-safe visited tracking), preserving `owner` > closest non-null grant (`editor` > `viewer`), stopping at deleted or foreign-owner ancestors.

## **6.8 Developer API**

P1

### **FR-API-001: External Upload Endpoint**

AkaiDrive must expose:

```
POST /api/v1/uploads
```

Purpose: Allow external applications, scripts, and CI/CD workflows to upload files.

### **FR-API-002: API Authentication**

Users must generate API keys from their account settings.

API key requirements:

- Generated securely.
- Displayed only once.
- Stored as a secure hash.
- Associated with a user.
- Track last-used timestamp.
- Revocable.
- Support optional expiration.
- Support descriptive names.

Example:

```
akd_live_xxxxxxxxxxxxxxxxxxxxxxxxx
```

The API key must never be stored in plaintext.

### **FR-API-003: Upload Request**

Example:

```
curl -X POST \
  https://your-domain.com/api/v1/uploads \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -F "file=@backup.zip" \
  -F "folder_id=folder_123"
```

### **FR-API-004: Upload Response**

Successful response:

```
{
  "success": true,
  "data": {
    "id": "file_123",
    "name": "backup.zip",
    "size": 10485760,
    "mime_type": "application/zip",
    "storage_provider": "google_drive",
    "status": "completed"
  }
}
```

### **FR-API-005: Error Responses**

Example:

```
{
  "success": false,
  "error": {
    "code": "INSUFFICIENT_STORAGE",
    "message": "No eligible storage destination has enough capacity."
  }
}
```

Expected error codes:

| Code                 | Meaning                       |
| -------------------- | ----------------------------- |
| UNAUTHORIZED         | Invalid API key               |
| FORBIDDEN            | Insufficient permissions      |
| INVALID_FILE         | Invalid upload                |
| FILE_TOO_LARGE       | File exceeds configured limit |
| INSUFFICIENT_STORAGE | No eligible destination       |
| PROVIDER_UNAVAILABLE | Storage provider unavailable  |
| RATE_LIMITED         | Request limit exceeded        |
| INTERNAL_ERROR       | Unexpected server error       |

### **FR-API-006: API Documentation**

The application must include in-app documentation containing:

- Authentication.
- Endpoint reference.
- Request parameters.
- Response examples.
- Error codes.
- cURL examples.
- JavaScript examples.

Example JavaScript:

```
const formData = new FormData();

formData.append("file", file);
formData.append("folder_id", "folder_123");

const response = await fetch(
  "https://your-domain.com/api/v1/uploads",
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`
    },
    body: formData
  }
);

const result = await response.json();

console.log(result);
```

### **FR-API-007: Scoped Keys, Folder Pinning, Chunked CRUD & Webhooks (Implemented)**

The API enforces file-size limits, user storage permissions, upload routing rules, rate limits, authentication, and request validation.

- **Scopes & Pinning:** API keys (`api_keys`) store `scopesJson` (`files:read`, `files:write`, `files:delete`) and optional `scopedFolderId` (automatically cleared/revoked if the pinned folder is hard-deleted by recycle-bin purge).
- **Endpoints (`/api/v1/*`):**
  - `POST /api/v1/uploads` (single-request upload)
  - `POST /api/v1/uploads/init` and `PUT /api/v1/uploads/:id/chunk` (chunked `>100 MB` uploads, `files:write`)
  - `GET /api/v1/files` and `GET /api/v1/files/:id/content` (`files:read`)
  - `DELETE /api/v1/files/:id` (`files:delete`)
  - `POST /api/v1/folders` (`files:write`)
- **Signed Outbound Webhooks (`/api/webhooks/*`):** Users register HTTPS webhook endpoints (`webhooks`, `webhook_deliveries`) subscribed to `file.uploaded`, `upload.failed`, `sync.conflict`, `storage.auth_expired`, `storage.low_quota`, and `request.uploaded`. Payloads carry `X-AkaiDrive-Signature` (`HMAC-SHA256`, `t=<ts>,v1=<hex>`), secrets are encrypted at rest with `AES-256-GCM`, redirects are disabled (`redirect: 'manual'`), and URL validation enforces strict SSRF blocking (HTTPS only, no credentials, rejects loopback/private/link-local/metadata IPv4/IPv6 and obfuscated numeric hosts). Delivery history is pruned to the latest `50` entries per webhook.

## **6.9 Activity Logs**

P1

### **FR-ACT-001: Activity Tracking**

The system must record:

- File uploaded.
- File downloaded.
- File renamed.
- File moved.
- File deleted.
- File restored.
- Share created.
- Share revoked.
- User invited.
- Storage connected.
- Storage disconnected.
- API key created.
- API key revoked.
- Synchronization performed.

### **FR-ACT-002: Activity Information**

Each activity record must contain:

- User ID.
- Action type.
- Resource ID.
- Timestamp.
- IP address where appropriate.
- Result.
- Relevant metadata.

### **FR-ACT-003: Activity Interface**

Users should be able to filter activity by:

- Date.
- User.
- Action.
- Resource.
- Status.

## **6.10 Administrative Settings**

P0

### **FR-ADMIN-001: Google OAuth Configuration**

Administrators must configure Google OAuth credentials through Settings.

Fields:

- Google Client ID.
- Google Client Secret.
- Authorized redirect URI.
- Configuration status.

Requirements:

- Encrypt credentials at rest.
- Validate credentials.
- Display configuration errors.
- Avoid exposing secrets to regular users.
- Support updating credentials without editing `.env`.

### **FR-ADMIN-002: Recycle Bin Retention**

Administrators can configure the number of days trashed files remain recoverable before permanent deletion.

# **7. User Experience and Interface Requirements (Implemented)**

## **7.1 Application Navigation**

Authenticated routes share a persistent shell (`Layout.tsx`) with a `/logo.png` brand mark, skip-to-content link, a floating glassmorphic sidebar (`h-14` header aligned with the sticky top utility bar), a `⌘K` Command Palette trigger (including `Activity`, Arrow/Enter keyboard selection, and live `/files?q=` sync even when already on `/files`), a Light/Dark theme toggle, a sidebar footer with user info and logout, global `ToastContext` notifications anchored top-right below the sticky header (`z-[60]`, clear of the Upload Dock), and a bottom-right floating Upload Dock (`z-[25]`, strictly below mobile sidebar `z-40`, portaled modals `z-50`, and toasts `z-[60]`, with a collapsed aggregate progress bar and `aria-live="polite"` status announcements):

- **`Workspace`**: `Dashboard` (`/`), `My Files` (`/files`), `Shared` (`/shared`), `Recycle Bin` (`/recycle-bin`)
- **`Infrastructure`**: `Google Drives` (`/storage`), `Activity` (`/activity`)
- **`Developer & Account`**: `API Keys` (`/api-keys`), `Settings` (`/settings`)

Standalone public/legal routes (`/login`, `/reset-password`, `/s/:token`, `/r/:token`, `/embed/:token`, `/privacy`, and `/terms`) also use the `/logo.png` brand mark and `zinc` + `#09090b` styling.

## **7.2 Dashboard Layout**

The dashboard (`DashboardPage.tsx`) uses a consolidated responsive Bento layout:

1. Bento Hero: Quick Upload dropzone (drag-and-drop with `dragCounterRef` flicker-free depth tracking or file picker) paired with a single `Pool Capacity` summary and segmented multi-account storage bar.
2. 4-column Bento KPI grid (`Known Capacity`, `Available Space`, `Managed Files`, `Google Drives`) with `tabular-nums`.
3. `Connected Google Drives` grid with per-account quota bar, status badge, freshness timestamp, and manual Refresh.
4. `Recent Files` (inline preview trigger) and `Recent Activity` (humanized action labels) summary cards.

## **7.3 File Manager & Page Layouts**

The file manager (`FilesPage.tsx`) includes:

- Sticky top utility bar (`⌘K` global search with live `?q=` sync) and breadcrumb navigation.
- Upload destination selector (`Auto-route (policy)` or specific Drive account), `New Folder`, and `Upload` buttons, plus flicker-free `dragCounterRef` drag-and-drop overlay and clipboard image paste (`Ctrl+V`).
- Collapsible mobile filter controls combined with search, file type filter, Drive account filter, sort selector, and List/Grid view toggle.
- Type-coded file icons (`getFileVisual` for image, video, audio, PDF, spreadsheet, archive, code/text, generic) across both List and Grid views.
- Unified `DropdownMenu` overflow actions (including `Move` parity), touch-visible triggers without relying on `:hover`, `buildFolderPathOptions`-powered Move modal, bulk selection toolbar, server-side pagination, preview modal, share modal, and bottom-right upload dock.

Other authenticated and public pages share the same primitives (`apps/web/src/components/ui/`: `Button`, `Badge`, `EmptyState`, `PageHeader`, `SkeletonBlock`, `TableSkeleton`, `CardGridSkeleton`, `DropdownMenu`, `Alert`) and `ErrorBoundary`:

- `SharedPage` (`/shared`) and `PublicSharePage` (`/s/:token`, `/embed/:token`): `folderTrail` breadcrumbs (scoped per share token with stale-load abort handling), confirmation modals on revoke/leave, loading skeletons, dark `<pre>` text preview, and theme toggle.
- `RecycleBinPage` (`/recycle-bin`): confirmation dialogs and partial-failure feedback for bulk permanent deletes.
- `StorageAccountsPage` (`/storage`): decluttered Google Drive cards, `DropdownMenu` actions, routing priority hint, and sync history loading state.
- `ActivityPage` (`/activity`): humanized action/summary labels and expandable formatted JSON details.
- `ApiKeysPage` (`/api-keys`): confirmation modal on revoke, empty state, skeleton loading, responsive mobile row layout (inline status badge under name on `< sm`), and `copyToClipboard` fallback.
- `SettingsPage` (`/settings`): WAI-ARIA tabbed layout (`Profile & Routing`, `Security`, and admin-only `Administration` with pending Drive approval badge).

## **7.4 Design Principles**

- Unified `zinc` + `#09090b` design system (`bg-zinc-50 dark:bg-[#09090b]`) with pre-paint `akaidrive_theme` script (`prefers-color-scheme` fallback) in `apps/web/index.html` and a static radial aurora backdrop (dead `animate-float-*` animations and 3D tilt/WebGL overhead removed).
- `.glass-panel` blur is reserved for floating shell chrome (sidebar, header, upload dock, modals); inner cards, tables, and form controls use lighter `.surface-card`, `.surface-muted`, `.table-head`, and `.input-field` classes.
- Restrained indigo-to-cyan accents reserved for primary CTAs, active nav pills, and progress indicators.
- Desktop-first, responsive on mobile (`100dvh` drawers, `env(safe-area-inset-bottom)` safe-area handling, zero horizontal overflow).
- Accessibility & motion: `<MotionConfig reducedMotion="user">`, skip-to-content link, portaled modal focus traps/scroll lock/ARIA dialog semantics (capturing trigger focus before `autoFocus`), hidden closed mobile drawer below `lg`, WAI-ARIA tabs/menus/combobox, `aria-live="polite"` upload status and toasts, `htmlFor`/`id` bindings, `copyToClipboard` fallback, and Light/Dark theme persistence.

# **8. System Architecture Requirements (Implemented)**

## **8.1 High-Level Architecture**

AkaiDrive runs as a unified Cloudflare Worker (`akaidrive`) serving both the React SPA (Workers Static Assets with SPA fallback) and the Hono REST API (`/api/*`).

```mermaid
flowchart TD
  Client["Web Browser / External API Clients"] --> Assets["Cloudflare Workers Static Assets (React SPA)"]
  Client --> API["Cloudflare Worker (Hono API)"]
  API --> Rate["Cache API Rate Limiter (429)"]
  API --> Auth["Authentication, Sessions & Google OAuth"]
  API --> Routing["Upload Routing Engine"]
  API --> Files["File & Folder Service"]
  API --> Share["Sharing & Permissions Service"]
  API --> Sync["Drive Sync Service"]
  API --> DB["Metadata Database (Cloudflare D1 - SQLite)"]
  Cron["Cron Trigger (*/15 * * * *)"] --> API
  API --> Mailer["Apps Script Email Webhook (MailApp)"]
  API --> Adapter["Google Drive Adapter (v3 REST)"]
  Adapter --> Drive["Google Drive Accounts"]
```

## **8.2 Backend Modules**

| Module            | Responsibility                 |
| ----------------- | ------------------------------ |
| Authentication    | Login, registration, sessions  |
| User management   | Roles and permissions          |
| Storage manager   | Provider configuration         |
| Provider adapters | Google Drive operations        |
| Quota tracker     | Storage usage and availability |
| Routing engine    | Destination selection          |
| Upload service    | Streaming and upload state     |
| File manager      | File metadata and operations   |
| Folder manager    | Virtual folder hierarchy       |
| Search service    | Metadata filtering             |
| Sharing service   | Public and private sharing     |
| API management    | API keys and external uploads  |
| Sync service      | Drive synchronization          |
| Activity service  | Audit records                  |
| Admin service     | OAuth, users, retention        |

## **8.3 Storage Adapter Interface**

All storage integrations should implement a common adapter contract.

Example:

```
interface StorageProvider {
  testConnection(): Promise<boolean>;

  getAccountInfo(): Promise<AccountInfo>;

  getQuota(): Promise<QuotaInfo>;

  upload(
    input: UploadInput
  ): Promise<UploadResult>;

  download(
    fileId: string
  ): Promise<ReadableStream>;

  delete(
    fileId: string
  ): Promise<void>;

  rename(
    fileId: string,
    newName: string
  ): Promise<void>;

  getMetadata(
    fileId: string
  ): Promise<FileMetadata>;

  createFolder(
    name: string,
    parentId?: string
  ): Promise<FolderResult>;
}
```

Additional capabilities should be represented explicitly rather than assumed to exist for every provider.

For example:

- Resumable uploads.
- Multipart uploads.
- Native folders.
- Native sharing.
- Native trash.
- Object versioning.

## **8.4 Streaming & Chunked Architecture**

Core architectural requirement: the Worker never persists uploaded file contents to disk and stays within Workers' 128 MB memory limit.

Browser uploads slice files into **`16 MiB`** chunks (`256 KiB`-aligned) sequentially via `PUT /api/uploads/:id/chunk`, allowing multi-GB uploads (`MAX_UPLOAD_SIZE=0`) underneath Cloudflare's 100 MB per-request body limit and automatic per-chunk transient retries:

```mermaid
sequenceDiagram
  participant C as Client (Browser)
  participant R as Routing Engine (D1)
  participant A as Cloudflare Worker (Hono API)
  participant P as Google Drive Resumable Session

  C->>A: POST /api/uploads/init (file metadata + idempotencyKey)
  A->>R: Select destination & reserve bytes
  A->>P: POST uploadType=resumable (cached rootFolderId)
  P-->>A: Resumable session URI
  A-->>C: 201 { uploadId, storageAccountName }
  loop Sequential 16 MiB Chunks
    C->>A: PUT /api/uploads/:id/chunk (x-chunk-start, x-chunk-final)
    A->>P: PUT sessionUri (zero-buffer ReadableStream + Content-Range)
    P-->>A: 308 Resume Incomplete (or 200 File Metadata)
  end
  A->>R: Batch finalize file record & clear reservation
```

Requirements:

- Use streaming `ReadableStream<Uint8Array>` pass-through when `Content-Length` is declared.
- Preserve resumable sessions on transient `5xx`/network chunk failures so clients can retry without restarting from byte `0`.
- Clean up truly expired sessions and unreferenced trash objects via the 15-minute Cron Trigger (retaining D1 rows if Drive delete fails transiently).

# **9. Database Architecture (Cloudflare D1 / SQLite)**

AkaiDrive maintains an 18-table metadata database on **Cloudflare D1 (SQLite)** managed with Drizzle ORM (`apps/api/src/db/schema.ts` and migrations `0000_nice_ulik.sql`, `0001_yummy_speed_demon.sql`, `0002_parallel_the_captain.sql`, `0003_wild_alex_power.sql`).

| Table | Purpose |
| :--- | :--- |
| `users` | User accounts, roles (`admin`/`user`), PBKDF2 hashes, Drive approval status, routing prefs |
| `sessions` | HTTP-only session token hashes (`SHA-256`) and expiry (`sessions_expires_at_idx` via `0003_wild_alex_power.sql`) |
| `password_reset_tokens` | Expiring single-use password reset token hashes (`password_reset_tokens_expires_at_idx` via `0003_wild_alex_power.sql`) |
| `settings` | Admin settings (`google_client_id`, encrypted secret, `recycle_retention_days`, `email_verification_required`) |
| `storage_accounts` | Connected Google Drives, `AES-256-GCM` encrypted OAuth credentials, quota & sync cursors, `low_space_alert_pct`, `last_alerted_at` |
| `routing_state` | Per-user `lastRoundRobinAccountId` cursor |
| `folders` | Virtual folder hierarchy and soft-delete timestamps (`folders_deleted_at_idx` via `0003_wild_alex_power.sql`) |
| `files` | File metadata, `providerFileId`, MIME/extension, checksum, conflict payload, recycle timestamps (unique index on `(storage_account_id, provider_file_id)` via `0001_yummy_speed_demon.sql`, `files_user_checksum_size_idx` via `0002_parallel_the_captain.sql`, `files_folder_status_idx` and `files_status_purge_idx` via `0003_wild_alex_power.sql`) |
| `uploads` | Resumable upload sessions, byte progress, `partsJson`, reservations, idempotency keys (`uploads_status_expires_idx` via `0003_wild_alex_power.sql`) |
| `api_keys` | Developer API key hashes (`akd_live_...`), prefixes, `scopes_json`, optional `scoped_folder_id`, revocations |
| `shares` | Public share & drop-zone link hashes, `mode` (`view`/`upload`), optional passwords, expiration, `max_file_size_bytes`, `max_total_bytes`, `uploaded_total_bytes`, `max_downloads`, `access_count`, `last_accessed_at` |
| `permissions` | Private user grants on files/folders (`viewer` / `editor`; `permissions_invited_by_idx`, `permissions_folder_grantee_idx`, `permissions_file_grantee_idx` via `0003_wild_alex_power.sql`) |
| `activities` | Audit log events |
| `sync_jobs` | Google Drive synchronization run history and per-item failure diagnostics |
| `migration_jobs` | Cross-account streaming file migration jobs, chunk progress, destination IDs, and cleanup state (`migration_jobs_file_status_idx` via `0003_wild_alex_power.sql`) |
| `routing_rules` | Conditional upload routing rules (folder, MIME prefix, extension, size bounds, target Drive/policy override) |
| `webhooks` | Outbound webhook endpoints, `AES-256-GCM` encrypted signing secrets, subscribed events, last status |
| `webhook_deliveries` | Outbound webhook delivery audit log (pruned to latest `50` per webhook) |

## **9.1 Important File Fields**

```
interface FileRecord {
  id: string;
  userId: string;
  folderId: string | null;

  storageAccountId: string;
  providerFileId: string;

  name: string;
  mimeType: string;
  extension: string;
  size: number;

  checksum?: string;

  createdAt: Date;
  updatedAt: Date;

  deletedAt?: Date | null;
}
```

The `providerFileId` must reference the actual provider object.

AkaiDrive must never assume that its own file ID is interchangeable with a Google Drive object ID.

## **9.2 Important Design Decision: File Ownership**

The database must distinguish:

- Application owner.
- Storage account owner.
- Physical object.
- Logical folder.
- Shared users.

This is necessary because files may be shared without changing their underlying storage provider or physical ownership.

# **10. Non-Functional Requirements**

## **10.1 Performance**

| Requirement             | Target                                  |
| ----------------------- | --------------------------------------- |
| Dashboard initial load  | Under 3 seconds under normal conditions |
| File metadata retrieval | Under 2 seconds for typical queries     |
| Search response         | Under 2 seconds for typical queries     |
| UI responsiveness       | No blocking during uploads              |
| Upload handling         | Streaming                               |
| Pagination              | Required                                |
| Large folder handling   | Server-side pagination                  |

Targets should be validated using a defined reference deployment and dataset.

## **10.2 Scalability**

The system should support:

- Multiple users.
- Multiple storage providers per user.
- Large file collections.
- Concurrent uploads.
- Background synchronization.
- Horizontal scaling of stateless API components.

## **10.3 Security**

Mandatory requirements:

1. HTTPS.
2. Secure password hashing.
3. Encrypted provider credentials.
4. Secure session management.
5. API key hashing.
6. Role-based access control.
7. Resource-level permission checks.
8. CSRF protection where applicable.
9. Rate limiting.
10. Input validation.
11. Secure share tokens.
12. Audit logging.
13. Protection against path traversal.
15. Secure secret handling.

## **10.4 Reliability**

- Provider failures must not corrupt file metadata.
- Failed uploads must be recoverable where possible.
- Database transactions must protect metadata consistency.
- Synchronization must be idempotent.
- Background jobs must support retry.
- Upload completion must be verified with the provider.

## **10.5 Privacy**

- Users can only access authorized files.
- Provider credentials must never be sent to frontend clients.
- Public sharing must be explicitly enabled.
- Logs must not contain access tokens or API secrets.
- Administrative access must be auditable.

# **11. Business Rules**

| ID     | Business rule                                                     |
| ------ | ----------------------------------------------------------------- |
| BR-001 | Each user can connect multiple storage accounts.                  |
| BR-002 | Each uploaded file must have one primary storage destination.     |
| BR-003 | Disabled providers are excluded from routing.                     |
| BR-004 | Providers with insufficient known capacity are excluded.          |
| BR-005 | Unknown quota is not equivalent to unlimited capacity.            |
| BR-006 | Routing policies apply to new uploads.                            |
| BR-007 | Existing files must retain their provider references.             |
| BR-008 | Virtual folder changes must not require physical object movement. |
| BR-009 | Disconnecting a provider must not delete its objects.             |
| BR-010 | Revoked API keys cannot authorize future requests.                |
| BR-011 | Public sharing must be revocable.                                 |
| BR-012 | File operations require authorization checks.                     |
| BR-013 | Deleted files must follow configured recycle-bin retention.       |
| BR-014 | Upload retries must avoid duplicate records.                      |
| BR-015 | Sync operations must not silently overwrite conflicting changes.  |

# **12. Critical Edge Cases**

These cases must be addressed before production release.

| Scenario                                    | Expected behavior                                   |
| ------------------------------------------- | --------------------------------------------------- |
| Google OAuth expires                        | Refresh token or request reconnection; reject Drive callbacks missing both a new and existing `refresh_token` |
| Google Drive API unavailable                | Mark account unhealthy                              |
| No destination has enough space             | Reject upload with clear error                      |
| Two concurrent uploads select same account  | Reserve capacity safely                             |
| Upload interrupted                          | Retry or resume where supported                     |
| User disconnects storage                    | Preserve metadata and warn about inaccessible files |
| External Drive file deleted                 | Mark missing or update recycle state                |
| Provider object deleted manually            | Display missing-file status                         |
| Database update fails after provider upload | Reconcile orphaned provider object                  |
| Public share revoked                        | Deny subsequent access                              |
| Folder deleted                              | Apply defined recursive deletion policy             |
| User loses access to shared folder          | Remove access to descendants                        |
| Drive quota unavailable                     | Display unknown capacity                            |
| Provider returns rate limit                 | Back off and retry                                  |
| Admin loses OAuth credentials               | Provide reconnection workflow                       |

# **13. Analytics and Success Metrics**

AkaiDrive should collect product-level operational metrics without collecting unnecessary file contents.

## **13.1 Key Performance Indicators**

| KPI                  | Measurement                            |
| -------------------- | -------------------------------------- |
| Connected accounts   | Number of active provider connections  |
| Upload success rate  | Successful uploads / total uploads     |
| Upload failure rate  | Failed uploads / total uploads         |
| Storage utilization  | Used / known capacity                  |
| Routing distribution | Files uploaded per provider            |
| Average upload speed | Uploaded bytes / upload duration       |
| Search latency       | Search response time                   |
| Active users         | Users active during reporting period   |
| API adoption         | API uploads per period                 |
| Sync success rate    | Successful sync jobs / total sync jobs |

## **13.2 Product Success Criteria**

Initial production success should be measured against:

- Successful onboarding of multiple storage accounts.
- Successful upload routing.
- Reliable file discovery.
- Successful download and preview.
- Secure sharing.
- Stable API uploads.
- Recoverable provider failures.

Numerical business targets should be established after baseline usage data exists.

# **14. MVP Scope**

The MVP should establish the fundamental storage abstraction before introducing advanced collaboration features.

**MVP — Core release**

P0

The minimum complete product that delivers the primary value proposition.

- Email/password authentication.
- Google OAuth sign-in.
- Multiple Google Drive connections.
- Unified storage dashboard.
- Per-account quota tracker.
- Three upload routing policies.
- Manual upload destination selection.
- Streaming uploads.
- Upload progress panel.
- Virtual folders.
- File manager with list and grid views.
- Search and filters.
- Rename, move, delete, and download.
- Recycle bin.
- Manual Drive synchronization.
- Admin settings.
- Role management.
- Basic activity logs.
- Self-hosted deployment.

**Release 1.1 — Sharing and API**

P1

- Public share links.
- Public file viewer.
- Embed mode.
- Private invitations.
- Viewer/editor permissions.
- API key management.
- External upload API.
- In-app API documentation.
- Extended activity logs.

**Release 1.2 — Reliability & Monitoring**

P1

- Advanced provider health monitoring.
- Improved synchronization.
- Advanced upload recovery.

**Release 2.0 — Advanced platform**

P2

- Additional storage providers.
- Advanced permission inheritance.
- File version management.
- Advanced analytics.
- Background synchronization.
- Webhooks.
- Additional API endpoints.
- Advanced team administration.

# **15. Acceptance Criteria**

A feature is considered complete only when its acceptance criteria pass.

## **15.1 Authentication**

- A user can register successfully.
- Duplicate registration is rejected.
- Passwords are never stored in plaintext.
- Google OAuth can authenticate users.
- Roles are enforced on protected routes.
- Registration can be disabled.

## **15.2 Storage**

- Multiple Google accounts can be connected.
- Invalid credentials are rejected.
- Provider health is displayed.
- Quota data is displayed with its freshness.
- Disconnecting does not delete external files.

## **15.3 Upload Routing**

- All three routing policies work.
- Manual selection works.
- Disabled providers are excluded.
- Insufficient-capacity providers are excluded when capacity is known.
- Concurrent uploads do not exceed reserved capacity.
- Upload progress is displayed.
- Failed uploads can be recovered where supported.
- File contents are never written to local disk.

## **15.4 File Management**

- Files from connected providers are visible.
- Nested virtual folders work.
- Search and filters work.
- Rename and move update the correct metadata.
- Downloads return the correct content.
- Deleted files appear in the recycle bin.
- Unauthorized users cannot access files.

## **15.5 Sharing**

- Public links can be created.
- Links can be revoked.
- Expired links cannot be accessed.
- Folder permissions are enforced.
- Embed access follows share permissions.

## **15.6 Developer API**

- Valid API keys authorize uploads.
- Invalid keys are rejected.
- Revoked keys are rejected.
- Last-used timestamps are recorded.
- API uploads follow routing rules.
- API uploads are streamed.
- Errors follow the documented response structure.

## **15.7 Administration**

- Only administrators can configure Google OAuth credentials.
- Administrative actions are recorded.

# **16. Testing Strategy**

The project must include a comprehensive testing strategy.

| Testing type          | Coverage                                        |
| --------------------- | ----------------------------------------------- |
| Unit testing          | Routing engine, permissions, quota calculations |
| Integration testing   | Google Drive adapter                            |
| API testing           | Authentication and upload endpoints             |
| UI testing            | Dashboard and file manager                      |
| Security testing      | Authorization, secrets, public links            |
| Load testing          | Concurrent uploads and metadata queries         |
| Failure testing       | Network interruptions and provider failures     |
| Recovery testing      | Upload recovery                                 |

### **Mandatory test scenarios**

1. Upload a file to each provider.
2. Upload files using all three routing policies.
3. Upload a file larger than the available quota.
4. Disconnect a provider during an upload.
5. Upload multiple files simultaneously.
6. Retry interrupted uploads.
7. Restore a deleted file.
8. Synchronize externally renamed Drive files.
9. Revoke a public link.
10. Attempt access with another user's credentials.
11. Attempt access using a revoked API key.
12. Verify uploaded files never appear on local disk.
13. Verify concurrent uploads cannot claim the same unreserved capacity.

# **17. Deployment Architecture (Implemented)**

## **17.1 Deployment Model**

AkaiDrive runs serverless on Cloudflare (`https://cloudex.eu.cc`) via `apps/web/cloudflare.config.ts` and Cloudflare's `cf` CLI:

- **Edge Compute & SPA**: Single Cloudflare Worker (`akaidrive`) with Workers Static Assets (`notFoundHandling: 'single-page-application'`, `runWorkerFirst: ['/api/*']`, `nodejs_compat`).
- **Database**: Cloudflare D1 SQLite database (`akaidrive`), migrated via Drizzle SQL (`apps/api/drizzle`).
- **Scheduled Maintenance**: Cloudflare Cron Trigger (`*/15 * * * *`) invoking all 6 passes sequentially: `reconcileStaleUploads`, `cleanupExpiredUploads`, `recoverStaleSyncs`, `refreshStaleAccountQuotas`, `runScheduledSyncs`, and `purgeExpiredRecycleBin` (which also clears/revokes `api_keys` pinned to expired folders before hard deletion).
- **Rate Limiting**: Cloudflare Cache API (`429 RATE_LIMITED`) on authentication, email, and public share unlock routes.
- **Transactional Email**: HTTPS webhook (`MAIL_WEBHOOK_URL` / `MAIL_WEBHOOK_SECRET`) calling a deployed Google Apps Script mailer (`100` emails/day via Gmail `MailApp`).

## **17.2 Configuration**

Worker vars & secrets configured in `apps/web/cloudflare.config.ts` and Worker Secrets:

```text
NODE_ENV=production
APP_URL=https://cloudex.eu.cc
API_URL=https://cloudex.eu.cc
ALLOW_REGISTRATION=true
EMAIL_VERIFICATION_REQUIRED=false
GOOGLE_DRIVE_SCOPE=https://www.googleapis.com/auth/drive.file
MAX_UPLOAD_SIZE=0
EMAIL_FROM=AkaiDrive <313.abdurrahman@gmail.com>
# Secrets:
SESSION_SECRET=...
ENCRYPTION_KEY=<64-hex-chars>
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
MAIL_WEBHOOK_URL=...
MAIL_WEBHOOK_SECRET=...
```

# **18. Risks and Dependencies**

## **18.1 External Dependencies**

| Dependency               | Risk                                           |
| ------------------------ | ---------------------------------------------- |
| Google Drive API         | Rate limits, API changes, OAuth verification   |
| Google OAuth             | Testing 7-day token expiry vs In production    |
| Cloudflare D1            | Single-write batch semantics (`BEGIN` disallowed) |
| Cloudflare Workers Free  | `10 ms` CPU budget (PBKDF2 tuned to `10,000`)  |
| Cloudflare Request Limit | `100 MB` request cap (bypassed via `16 MiB` chunks) |
| Google Apps Script Mailer| `100` emails/day consumer Gmail `MailApp` cap  |

## **18.2 Critical Product Risks**

**Risk 1: Google Drive quota assumptions**

Google Drive storage is not always a simple per-account isolated quota. AkaiDrive must use actual provider quota information and communicate shared storage limitations.

**Risk 2: Upload routing accuracy**

Quota data can become stale between selection and upload completion. Capacity reservation and provider-side error handling are mandatory.

**Risk 3: Cross-account file operations**

Moving a file between Google Drive accounts is not a simple metadata update. It requires copying the content, verifying it, and only then deleting the original.

**Risk 4: Virtual versus physical folders**

AkaiDrive must clearly distinguish logical organization from provider-side folders. This distinction becomes particularly important during external Drive synchronization.

# **19. Implemented Technical Stack**

| Area               | Implemented Choice                                       |
| ------------------ | -------------------------------------------------------- |
| Frontend           | React 18, TypeScript 5.7, Vite 7, Tailwind CSS v4, React Router 7, Framer Motion, Lucide Icons (Unified `zinc` + `#09090b` UI, `components/ui/*`, `ErrorBoundary`, `ToastContext`) |
| Backend / Edge API | Hono 4 on Cloudflare Workers (`compatibilityDate: 2026-11-27`, `nodejs_compat`) |
| Database & ORM     | Cloudflare D1 (SQLite, 18 tables) + Drizzle ORM 0.38     |
| Background Jobs    | Cloudflare Cron Trigger (`*/15 * * * *`, 6 passes)       |
| Authentication     | HttpOnly Sessions, PBKDF2-SHA256 (`10,000` iter), Google OAuth |
| Cryptography       | WebCrypto (`AES-256-GCM`, `HMAC-SHA256`, `SHA-256`)      |
| Email Delivery     | HTTPS Webhook -> Google Apps Script (`MailApp`)          |
| Outbound Webhooks  | `HMAC-SHA256` signed HTTPS POST with SSRF guard (`5s` timeout) |
| Streaming Uploads  | Shared `16 MiB` sequential chunk uploader (`chunk-uploader.ts`) |
| Archive Downloads  | Zero-buffer ZIP STORE stream (`200` files / `2 GiB` cap) |
| Rate Limiting      | Cloudflare Cache API per-IP sliding/fixed windows        |
| Testing            | Vitest 2 (19 test suites / 185 unit & integration tests) |
| Legal & Branding   | Public `/privacy`, `/terms`, `/logo.png`, Verified GCP Brand |

---

*Copyright &copy; 2026 **Abdurrahman**. All Rights Reserved.* • *Built by Abdurrahman*

# **20. Open Product Decisions**

These decisions need confirmation before finalizing the engineering specification.

| Decision                                                 | Recommended default             |
| -------------------------------------------------------- | ------------------------------- |
| Is storage shared across users?                          | No, personal storage by default |
| Can users share storage accounts?                        | No, unless explicitly supported |
| Are folders physical or virtual?                         | Virtual by default              |
| Can users select manual upload destinations?             | Yes                             |
| Should unknown quota be considered unlimited?            | No                              |
| Should Drive synchronization scan all files?             | No, managed root only           |
| Should public sharing be enabled by default?             | No                              |
| Should deleted files be permanently deleted immediately? | No                              |
| Should upload retries automatically change providers?    | **Resolved** — Yes when auto-routed; strictly respects manual Drive pins (`FR-UPLOAD-008`) |
| Should users be allowed to access admin settings?        | Admin only                      |
| Should S3-compatible / multi-cloud providers be added? | **Removed from roadmap** (`ProviderType` remains `'google_drive'`) |

# **21. Final Product Definition**

AkaiDrive is a self-hosted unified storage management platform that abstracts multiple independent Google Drive accounts into a single file-management experience.

Its core functionality consists of five interconnected systems:

## **The five pillars of AkaiDrive**

**1. Unified Storage Layer**

Connect and manage independent Google Drive accounts.

**2. Intelligent Routing Engine**

Distribute uploads according to configurable policies.

**3. Unified File Manager**

Manage files and virtual folders across providers.

**4. Sharing and API Platform**

Enable controlled collaboration and programmatic uploads.

**5. Self-Hosted Infrastructure**

Give users control over deployment, credentials, and administration.

## **Product success definition**

AkaiDrive is successful when a user can connect multiple independent storage providers, upload files without manually selecting destinations, organize those files in one interface, access them reliably, and share them securely without needing to understand which underlying provider stores each file.

# **22. Recommended Development Execution Order**

The PRD defines the product, but implementation should follow architectural dependencies rather than simply following the feature list.

```mermaid
flowchart LR
  A["Project Foundation"] --> B["Authentication & RBAC"]
  B --> C["Google Drive Integration"]
  C --> D["Quota & Upload Routing Engine"]
  D --> E["Streaming Upload & File Manager"]
  E --> F["Preview, Recycle Bin & Sync"]
  F --> G["Sharing, Invitations & External API"]
  G --> H["Production Testing & Release"]
```

**My strongest recommendation:** Build and test the storage adapter layer, metadata model, quota management, and upload routing engine before investing heavily in the frontend. Those four components determine whether AkaiDrive actually works as a unified storage platform or becomes just another file manager with multiple account connections.

The next engineering artifact should be a **Technical Design Document (TDD)** that translates this PRD into database schemas, API contracts, module boundaries, upload state machines, provider adapter implementations, and deployment architecture.

