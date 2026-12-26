# AkaiDrive UI/UX Overhaul (P0 + P1 + P2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify AkaiDrive's frontend onto a single polished, accessible, responsive `zinc` + `#09090b` design system while closing all P0 reliability/safety gaps, P1 navigation/hierarchy/mobile issues, and P2 visual/accessibility polish findings.

**Architecture:** Keep the existing React 18 + Tailwind CSS v4 + Lucide + Framer Motion + Vite architecture with **zero new npm dependencies**. Introduce a small set of reusable UI primitives (`apps/web/src/components/ui/*`), a global `ToastContext`, and an `ErrorBoundary`; reserve `.glass-panel` blur for floating chrome/modals and use lighter `.surface-card` tinted surfaces for inner cards/tables. Migrate pages in dependency order from shell/primitives outward.

**Tech Stack:** React 18.3, TypeScript 5.7, Tailwind CSS 4.0, Framer Motion 14, Lucide React, React Router 7, Vite 7, Cloudflare Vite Plugin.

**Spec:** UI/UX Audit findings from this conversation (P0 + P1 + P2) — no separate spec doc exists; this plan captures all design decisions.

---

## Global Constraints

- **Zero new dependencies:** Do not modify `package.json` dependencies or add test frameworks (no `jsdom`, no `@testing-library/react`).
- **Design direction (decided here):** Keep the existing `zinc-*` + `#09090b` dark canvas + indigo/cyan accent aesthetic already started in `Layout.tsx` and the `DashboardPage` hero. Keep `.glass-panel` blur for shell chrome (sidebar, header, upload dock, modals); flatten nested inner cards, file cards, and tables to `.surface-card` to improve visual hierarchy and mobile scroll performance.
- **Canonical naming:**
  - `/storage` → **`Google Drives`** (sidebar, Command Palette, Privacy/Terms copy, page header subtitle/context; page `<h1>` can be `Google Drives`).
  - `/shared` → **`Shared`** (sidebar, Command Palette; page `<h1>` `Shared`).
  - `/activity` → **`Activity`** (present in both sidebar and Command Palette).
- **No backend API or D1 schema changes:** All improvements use existing Hono endpoints and response shapes.
- **Brand mark:** Use `/logo.png` (`apps/web/public/logo.png`) consistently across `Layout.tsx`, `LoginPage.tsx`, `PublicSharePage.tsx`, `PrivacyPage.tsx`, `TermsPage.tsx` (matching `<link rel="icon" href="/logo.png" />`) instead of generic Lucide `<Cloud />` boxes.
- **Verification commands:** `npm run typecheck`, `npm run build`, and `npm test` (existing API Vitest suite). Note: `@akaidrive/web` has no unit test runner, so UI tasks are verified with TypeScript checking, production builds, and explicit manual/browser QA checks at `375px`, `768px`, and `1280px` in both light and dark modes.
- **Mandatory docs gate (per `AGENTS.md`):** Update `README.md`, `AkaiDrive.md`, and `CHANGELOG.md` in Task 10 before completion.

## Review Focus

1. **Command Palette while already on `/files`:** Selecting a file in `CommandPalette` navigates to `/files?q=<name>`. `FilesPage` must react to `searchParams` changes after initial mount so the search input and query update immediately.
2. **Clipboard API denial / non-secure context:** `copyToClipboard` in `ShareModal`, `ApiKeysPage`, and `SettingsPage` must catch rejections and show an error toast rather than throwing an unhandled promise rejection.
3. **Touch tablets (`768px`) without hover:** `FilesPage` grid cards and folder cards must keep their `...` overflow trigger and selection affordance visible and tappable without relying on `:hover`.
4. **Drag-and-drop flicker over child elements:** `DashboardPage` and `FilesPage` must track drag enter/leave depth (via a `dragCounterRef`) so dragging over inner cards/icons never flickers or leaves the drop overlay stuck open.
5. **Upload Dock vs Modal vs notched mobile viewport:** Upload Dock must sit at `z-40` (strictly below `Modal` / `FilePreviewModal` at `z-50`), respect `env(safe-area-inset-bottom)`, and never steal focus from an active dialog.

---

## File Structure

- **Create:** `apps/web/src/lib/ui-helpers.ts` — pure helpers (`formatActivityAction`, `formatActivitySummary`, `buildFolderPathOptions`, `copyToClipboard`).
- **Create:** `apps/web/src/components/ui/Button.tsx`, `Badge.tsx`, `EmptyState.tsx`, `PageHeader.tsx`, `Skeleton.tsx`, `DropdownMenu.tsx`, `Alert.tsx`, `index.ts`.
- **Create:** `apps/web/src/components/ErrorBoundary.tsx` — SPA crash recovery UI.
- **Create:** `apps/web/src/context/ToastContext.tsx` — global toast notifications (`aria-live="polite"`).
- **Modify:** `apps/web/index.html`, `apps/web/src/index.css`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/context/AuthContext.tsx`.
- **Modify:** `apps/web/src/components/Modal.tsx`, `CommandPalette.tsx`, `FilePreviewModal.tsx`, `ShareModal.tsx`, `Layout.tsx`.
- **Modify:** All 12 pages in `apps/web/src/pages/`.
- **Modify:** `README.md`, `AkaiDrive.md`, `CHANGELOG.md`.

---

### Task 1: Theme Foundation, CSS Surface Tokens & Pure UI Helpers

**Files:**
- Modify: `apps/web/index.html`
- Modify: `apps/web/src/index.css`
- Modify: `apps/web/src/context/AuthContext.tsx`
- Create: `apps/web/src/lib/ui-helpers.ts`

**Interfaces:**
- Produces in `apps/web/src/lib/ui-helpers.ts`:
  - `formatActivityAction(action: string): string` — maps known dotted actions (`file.upload_complete`, `file.uploaded`, `file.renamed`, `file.moved`, `file.deleted`, `file.restored`, `file.purged`, `folder.created`, `folder.renamed`, `folder.deleted`, `share.created`, `share.updated`, `share.revoked`, `share.regenerated`, `permission.granted`, `permission.revoked`, `storage.connected`, `storage.disconnected`, `storage.synced`, `api_key.created`, `api_key.revoked`, `auth.login`, `auth.register`) to readable Title Case labels, falling back to splitting `.` / `_` and capitalizing words.
  - `formatActivitySummary(action: string, metadata: Record<string, unknown>): string` — returns a concise human-readable line (e.g., file/folder name, target type, change count, role) with graceful empty fallback `'No additional details'`.
  - `buildFolderPathOptions(folders: Array<{ id: string; parentId: string | null; name: string }>): Array<{ id: string; label: string }>` — builds sorted hierarchical labels (`Work / Invoices`) guarding against cyclic `parentId` references with a `visited` set.
  - `copyToClipboard(text: string): Promise<boolean>` — wraps `navigator.clipboard.writeText`, returns `true` on success and `false` on error (with textarea `execCommand('copy')` fallback if `navigator.clipboard` is unavailable).
- Produces in `apps/web/src/index.css`:
  - `.surface-card` (tinted translucent/solid card with 1px `zinc` border, no backdrop blur)
  - `.surface-muted` (subtle nested inset container)
  - `.table-head` (consistent table header styling)
  - `.input-field` (consistent text/select/textarea input with `focus-visible` indigo ring)
  - `.safe-pb` / `.safe-pt` (`env(safe-area-inset-*)` utilities)
  - Global `prefers-reduced-motion: reduce` rule pausing CSS animations/transitions.

- [ ] **Step 1: Add pre-paint theme script to `apps/web/index.html`**
  Read `localStorage.getItem('akaidrive_theme')`; if unset, check `window.matchMedia('(prefers-color-scheme: dark)').matches`; toggle `dark` class on `document.documentElement` immediately inside `<head>` before stylesheet paint.
- [ ] **Step 2: Update `apps/web/src/context/AuthContext.tsx`**
  Initialize `theme` state from `document.documentElement.classList.contains('dark')` so React matches the pre-paint script. Wrap `logout()` in `try/catch` and clear `user` only when the request succeeds (or rethrow so `Layout` can display a toast).
- [ ] **Step 3: Update `apps/web/src/index.css`**
  Add `.surface-card`, `.surface-muted`, `.table-head`, `.input-field`, `.safe-pb`, `.safe-pt`, consistent `focus-visible` outline styling, and broaden `@media (prefers-reduced-motion: reduce)` to pause `.animate-pulse`, `.animate-bounce`, and `.animate-spin` utility animations where non-essential (keep a subtle reduced-opacity indicator).
- [ ] **Step 4: Create `apps/web/src/lib/ui-helpers.ts`**
  Implement the 4 exported pure functions with strict TypeScript types (no `any`).
- [ ] **Step 5: Verify**
  Run: `npm run typecheck`
  Expected: exits 0 with zero errors across `shared`, `api`, and `web`.

---

### Task 2: Shared UI Primitives, ErrorBoundary, ToastContext & App Root

**Files:**
- Create: `apps/web/src/components/ui/Button.tsx`
- Create: `apps/web/src/components/ui/Badge.tsx`
- Create: `apps/web/src/components/ui/EmptyState.tsx`
- Create: `apps/web/src/components/ui/PageHeader.tsx`
- Create: `apps/web/src/components/ui/Skeleton.tsx`
- Create: `apps/web/src/components/ui/DropdownMenu.tsx`
- Create: `apps/web/src/components/ui/Alert.tsx`
- Create: `apps/web/src/components/ui/index.ts`
- Create: `apps/web/src/components/ErrorBoundary.tsx`
- Create: `apps/web/src/context/ToastContext.tsx`
- Modify: `apps/web/src/App.tsx`

**Interfaces:**
- Produces (exported from `apps/web/src/components/ui/index.ts`):
  - `Button`: props `{ variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline-danger'; size?: 'sm' | 'md' | 'icon'; loading?: boolean }` + native button attrs (supports `forwardRef`). Primary uses `bg-gradient-to-r from-indigo-600 to-cyan-600` with `shadow-sm`; all variants include `focus-visible:ring-2 focus-visible:ring-indigo-500/60`.
  - `Badge`: props `{ tone?: 'neutral' | 'indigo' | 'success' | 'warning' | 'danger'; dot?: boolean; children: React.ReactNode; className?: string }`.
  - `EmptyState`: props `{ icon: LucideIcon; title: string; description?: string; action?: React.ReactNode; className?: string }`.
  - `PageHeader`: props `{ title: string; description?: string; actions?: React.ReactNode; eyebrow?: React.ReactNode }`.
  - `SkeletonBlock`, `TableSkeleton({ rows?: number; cols?: number })`, `CardGridSkeleton({ count?: number })`.
  - `DropdownMenu`: props `{ triggerLabel: string; trigger?: React.ReactNode; items: Array<{ label: string; icon?: LucideIcon; onSelect: () => void; href?: string; danger?: boolean; disabled?: boolean; separator?: boolean }>; align?: 'left' | 'right' }`. Handles outside click, `Escape`, `ArrowDown`/`ArrowUp` focus movement, `role="menu"` / `role="menuitem"`, `aria-expanded`, `aria-haspopup="menu"`.
  - `Alert`: props `{ tone: 'error' | 'success' | 'warning' | 'info'; children: React.ReactNode; action?: React.ReactNode; onDismiss?: () => void }`. Uses `role="alert"` for `error`/`warning` and `role="status"` for `success`/`info`.
- Produces from `apps/web/src/context/ToastContext.tsx`:
  - `ToastProvider` and `useToast(): { toast: { success(msg: string): void; error(msg: string): void; info(msg: string): void } }`. Renders fixed bottom-right toast stack at `z-60` (above modals/dock, respecting safe area), auto-dismisses after 4s (`error` 6s), dismissible with `X`.
- Produces from `apps/web/src/components/ErrorBoundary.tsx`:
  - `ErrorBoundary` React class component with reload/return-home recovery UI.

- [ ] **Step 1: Create all 7 primitive components and barrel export in `apps/web/src/components/ui/`**
  Use `zinc-*` neutrals, `#09090b`-friendly dark variants, `min-h-[40px]` on mobile buttons where applicable, and strict `aria-*` semantics. Ensure `DropdownMenu` renders `<a href={...}>` when `item.href` is set so file downloads work cleanly.
- [ ] **Step 2: Create `apps/web/src/context/ToastContext.tsx`**
  Implement bounded queue (max 4 visible), auto-clear timers cleaned up on unmount, `aria-live="polite"`.
- [ ] **Step 3: Create `apps/web/src/components/ErrorBoundary.tsx`**
  Render a centered `.surface-card` error screen with `AlertTriangle` icon, safe message (no stack trace exposed), and **Reload page** button.
- [ ] **Step 4: Wire root providers & branded fallback in `apps/web/src/App.tsx`**
  Wrap app in `<MotionConfig reducedMotion="user">` → `<ErrorBoundary>` → `<BrowserRouter>` → `<AuthProvider>` → `<ToastProvider>` → `<UploadProvider>`. Replace plain-text `RouteFallback` with a centered `/logo.png` pulse + subtle spinner using `zinc` tones.
- [ ] **Step 5: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 3: Accessible Modals, Command Palette, ShareModal & FilePreviewModal

**Files:**
- Modify: `apps/web/src/components/Modal.tsx`
- Modify: `apps/web/src/components/CommandPalette.tsx`
- Modify: `apps/web/src/components/ShareModal.tsx`
- Modify: `apps/web/src/components/FilePreviewModal.tsx`

**Interfaces:**
- Consumes: `Button`, `Alert`, `useToast`, `copyToClipboard`.
- Keeps existing exported component names/props (`Modal`, `PromptModal`, `ConfirmModal`, `CommandPalette`, `ShareModal`, `FilePreviewModal`) compatible with callers.

- [ ] **Step 1: Upgrade `apps/web/src/components/Modal.tsx`**
  Add `useId()` for `aria-labelledby`, `role="dialog"`, `aria-modal="true"`, body scroll lock (`overflow: hidden` restored on cleanup), Tab/Shift+Tab focus trap inside the dialog container, and focus restoration to `document.activeElement` on close. Add bottom-sheet safe-area padding (`.safe-pb`) on mobile and switch `slate-*` classes to `zinc-*` + `Button` + `Alert`. Wire `<label htmlFor={inputId}>` in `PromptModal`.
- [ ] **Step 2: Upgrade `apps/web/src/components/CommandPalette.tsx`**
  Add missing **`Activity`** route (`/activity`, `Activity` icon); unify labels (`Google Drives`, `Shared`). Track `activeIndex` across combined file results + filtered routes; handle `ArrowDown`, `ArrowUp`, `Enter` on the search input with `aria-activedescendant` and visual active highlight. Add loading indicator while searching and a "No matching files or pages" empty state.
- [ ] **Step 3: Upgrade `apps/web/src/components/ShareModal.tsx`**
  Reset **all** form state (`tab`, `allowDownload`, `password`, `expiresHours`, `createdToken`, `inviteEmail`, `inviteRole`, `inviteDownload`, `inviteDelete`, `notice`, `error`) via `useEffect` whenever `open` or `target?.id` changes. Add `role="tablist"` / `role="tab"` / `aria-selected`, wire `htmlFor`/`id` on every input/select, use `copyToClipboard` with toast success/error feedback, and migrate to `zinc-*`, `Button`, and `Alert`.
- [ ] **Step 4: Upgrade `apps/web/src/components/FilePreviewModal.tsx`**
  Add dialog ARIA semantics, focus trap, scroll lock, focus restoration, and `aria-label` on the zoom button. Add `mediaLoading` / `mediaError` states for `<img>` (`onLoad`/`onError`) and `<iframe>` (`onLoad`), showing a spinner and a clean fallback with Download CTA on error. Replace clipping `scale-150` zoom with scrollable expanded sizing (`w-auto max-w-none` inside an `overflow-auto` container vs `max-h-[75vh] max-w-full object-contain`). Migrate to `zinc-*`.
- [ ] **Step 5: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 4: App Shell, Grouped Navigation & Upload Dock

**Files:**
- Modify: `apps/web/src/components/Layout.tsx`

**Interfaces:**
- Consumes: `useAuth`, `useUploads`, `useToast`, `formatBytes`, `CommandPalette`.

- [ ] **Step 1: Add skip-to-content link & align header/sidebar heights**
  Add `<a href="#main-content" className="sr-only focus:not-sr-only ...">Skip to content</a>` and `id="main-content"` on `<main>`. Set both sidebar brand bar and top header bar to `h-14` so borders align horizontally on desktop. Replace `<Cloud />` icon box with `<img src="/logo.png" alt="AkaiDrive" className="w-7 h-7 rounded-lg object-contain" />`.
- [ ] **Step 2: Group sidebar navigation with subtle section labels**
  Replace flat `NAV_ITEMS` array with `NAV_GROUPS`:
  - **Workspace:** Dashboard (`/`), My Files (`/files`), Shared (`/shared`), Recycle Bin (`/recycle-bin`)
  - **Infrastructure:** Google Drives (`/storage`), Activity (`/activity`)
  - **Developer & Account:** API Keys (`/api-keys`), Settings (`/settings`)
  Keep the Framer Motion `layoutId="sidebar-active-pill"` indicator and add `focus-visible` rings + `min-h-[40px]` tap targets. Wrap `logout()` in `try/catch` with `toast.error` on failure.
- [ ] **Step 3: Harden the Upload Dock & mobile safe areas**
  Drop dock z-index from `z-50` to **`z-40`** (below modals), apply `.safe-pb` / `.safe-pt` on mobile drawer, header, and dock. Add an aggregate progress bar + percentage inside the collapsed dock header so users see overall progress while collapsed. Replace `text-white/80` with `text-white` (WCAG contrast), add `aria-live="polite"` status region, and upgrade `slate-*` classes inside the dock to `zinc-*`.
- [ ] **Step 4: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 5: Dashboard Declutter & Hierarchy

**Files:**
- Modify: `apps/web/src/pages/DashboardPage.tsx`

**Interfaces:**
- Consumes: `Button`, `Badge`, `EmptyState`, `Alert`, `SkeletonBlock`, `FilePreviewModal`, `formatActivityAction`, `useUploads`, `useToast`.

- [ ] **Step 1: Consolidate the 3× duplicate capacity visualizations**
  Keep **one** unified Pool Capacity bar + legend inside the Hero bento (showing per-drive segments, percentage, and `used / total`), and remove the redundant standalone SVG Donut card. Rebalance the grid below into:
  - 4 distinct KPI cards (`grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4`): **Known Capacity**, **Available Space**, **Managed Files**, **Google Drives** (with link to `/storage`).
  - Full-width **Connected Google Drives** grid (`md:grid-cols-2 lg:grid-cols-3`) with clean `.surface-card` styling, `Badge` status pills, refresh button with toast feedback, and `EmptyState` linking to `/storage` when none are connected.
- [ ] **Step 2: Fix drag-and-drop flicker & humanize Recent Activity**
  Replace `onDragOver`/`onDragLeave` boolean toggling with a `dragCounterRef` (`onDragEnter` increments, `onDragLeave` decrements, `onDrop` resets to `0`). On **Recent Activity**, replace raw `font-mono` `a.action` strings with `formatActivityAction(a.action)` plus a semantic `Badge` (`success`/`failure`). On **Recent Files**, add `EmptyState` and 40px mobile tap target on preview buttons.
- [ ] **Step 3: Finish `zinc-*` unification**
  Replace all remaining `slate-*` classes and `font-extrabold` headings with `zinc-*` and `font-bold`.
- [ ] **Step 4: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 6: File Manager Overhaul

**Files:**
- Modify: `apps/web/src/pages/FilesPage.tsx`

**Interfaces:**
- Consumes: `Button`, `Badge`, `EmptyState`, `DropdownMenu`, `Alert`, `CardGridSkeleton`, `TableSkeleton`, `FilePreviewModal`, `ShareModal`, `ConfirmModal`, `PromptModal`, `Modal`, `buildFolderPathOptions`, `useToast`, `useUploads`.

- [ ] **Step 1: Fix `?q=` sync bug & empty-vs-filtered states**
  Add a `useEffect` watching `searchParams.get('q')` to update `searchInput`, `debouncedQuery`, and reset `page` to `1` when navigating from `CommandPalette` while already on `/files`. Compute `hasActiveFilters = Boolean(debouncedQuery || typeFilter || accountFilter)`. When empty, show `EmptyState` with **"No matching files"** + **Clear filters** button if `hasActiveFilters`, else **"This folder is empty"** + Upload CTA.
- [ ] **Step 2: Unify List & Grid actions with `DropdownMenu` (adding Move parity)**
  - **List view:** Keep `Preview` inline, collapse `Download`, `Share`, `Move`, `Rename`, `Move to Recycle Bin` into `DropdownMenu` so rows never wrap into 2 icon lines on narrow screens. Add a **Select all on page** header checkbox + per-row `aria-label={`Select ${file.name}`}`.
  - **Grid view:** Keep the card clean with `.surface-card` (no nested backdrop-blur stacking), keep the `DropdownMenu` trigger and selection checkbox **always accessible on touch viewports** (`opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100`, or always visible when selected), and include **Move** in the menu for full parity with list view.
- [ ] **Step 3: Compact mobile header, drag depth counter & Move modal polish**
  Fold Type filter, Account filter, Sort, and Upload destination into a collapsible **Filters & Upload Options** toggle on `< sm` (always visible on `sm+`) so files appear above the fold on mobile. Add `dragCounterRef` to prevent drag-overlay flicker. Use `buildFolderPathOptions(allFolders)` inside the Move modal, add `moveBusy` + `moveError` inline handling, and fire `toast.success` on paste-upload start, folder creation, rename, move, and delete.
- [ ] **Step 4: Finish `zinc-*` unification & accessible form labels**
  Replace all `slate-*` classes, tighten pagination styling to `.surface-card`, ensure `min-h-[40px]` touch targets on mobile.
- [ ] **Step 5: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 7: Sharing, Collaboration & Recycle Bin

**Files:**
- Modify: `apps/web/src/pages/SharedPage.tsx`
- Modify: `apps/web/src/pages/RecycleBinPage.tsx`

**Interfaces:**
- Consumes: `PageHeader`, `Button`, `Badge`, `EmptyState`, `TableSkeleton`, `Alert`, `ConfirmModal`, `PromptModal`, `FilePreviewModal`, `useToast`, `copyToClipboard`.

- [ ] **Step 1: Upgrade `apps/web/src/pages/SharedPage.tsx`**
  Add `loading` state + `TableSkeleton` (no false empty state on initial load). Maintain a `folderTrail: Array<{ id: string; name: string }>` breadcrumb stack when navigating into shared folders and subfolders (clicking any ancestor jumps straight to it). Gate **Revoke Link**, **Revoke Invite**, and **Leave** behind `ConfirmModal`. Wrap all mutations (`regenerateShare`, `toggleShareActive`, `revokeShare`, `revokePermission`, `toggleRole`) in `try/catch` with per-row busy IDs and toast feedback. Add `role="tablist"`/`role="tab"`/`aria-selected` on tabs, `copyToClipboard` for regenerated tokens, `aria-label` on icon buttons, and unify to `zinc-*` + `PageHeader` (`title="Shared"`).
- [ ] **Step 2: Upgrade `apps/web/src/pages/RecycleBinPage.tsx`**
  Add `aria-label={`Select ${f.name}`}` to every row checkbox, replace `h-40 animate-pulse` with `TableSkeleton`, adopt `PageHeader`, `EmptyState`, `Badge`, `Button`, `Alert`, and `tabular-nums` sizes. Wrap `restore` and `runBulkPermanentDelete` with toast feedback. Unify to `zinc-*`.
- [ ] **Step 3: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 8: Google Drives, Activity Log & API Keys

**Files:**
- Modify: `apps/web/src/pages/StorageAccountsPage.tsx`
- Modify: `apps/web/src/pages/ActivityPage.tsx`
- Modify: `apps/web/src/pages/ApiKeysPage.tsx`

**Interfaces:**
- Consumes: `PageHeader`, `Button`, `Badge`, `EmptyState`, `DropdownMenu`, `TableSkeleton`, `CardGridSkeleton`, `Alert`, `ConfirmModal`, `formatActivityAction`, `formatActivitySummary`, `copyToClipboard`, `useToast`.

- [ ] **Step 1: Upgrade `apps/web/src/pages/StorageAccountsPage.tsx`**
  Add `loading` state + `CardGridSkeleton`. Wrap `toggleEnabled`, `updatePriority`, `toggleSyncHistory`, and `resolve` in `try/catch` with toast success/error feedback (especially on `Priority` blur save!). Add `historyLoadingId` indicator while fetching sync jobs. Declutter each account card's 6-button row: keep **Sync Drive** (and **Reconnect** when `auth_expired`) prominent, put **Test**, **History**, **Enable/Disable**, and **Disconnect** inside a `DropdownMenu`, and add a compact inline priority hint (`Lower = higher priority`). Unify `<h1>` to `Google Drives` and migrate all `slate-*` classes to `zinc-*`.
- [ ] **Step 2: Upgrade `apps/web/src/pages/ActivityPage.tsx`**
  Add `loading` state + `TableSkeleton`. Replace raw `font-mono` `r.action` + truncated `JSON.stringify(r.metadata)` with `formatActivityAction(r.action)`, `formatActivitySummary(r.action, r.metadata)`, and a clickable row expand/collapse panel showing formatted JSON details on both desktop and mobile. Adopt `PageHeader`, `EmptyState`, `Badge`, `Button`, `Alert`, and `zinc-*`.
- [ ] **Step 3: Upgrade `apps/web/src/pages/ApiKeysPage.tsx`**
  Add `loading` state + `TableSkeleton` and an `EmptyState` when `keys.length === 0`. Gate **Revoke** behind `ConfirmModal`. Add `htmlFor`/`id` labels on key name and expiry inputs, `creating` busy state on **Generate Key**, `copyToClipboard` with toast feedback, `try/catch` error handling, and `Badge` for Active/Revoked status. Unify to `zinc-*`.
- [ ] **Step 4: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 9: Tabbed Settings & Public / Auth / Legal Pages

**Files:**
- Modify: `apps/web/src/pages/SettingsPage.tsx`
- Modify: `apps/web/src/pages/LoginPage.tsx`
- Modify: `apps/web/src/pages/PublicSharePage.tsx`
- Modify: `apps/web/src/pages/PrivacyPage.tsx`
- Modify: `apps/web/src/pages/TermsPage.tsx`

**Interfaces:**
- Consumes: `PageHeader`, `Button`, `Badge`, `Alert`, `ConfirmModal`, `FilePreviewModal`, `useAuth` (`theme`, `toggleTheme`), `useToast`, `copyToClipboard`.

- [ ] **Step 1: Refactor `apps/web/src/pages/SettingsPage.tsx` into accessible tabs**
  Split the long vertical page into `role="tablist"` tabs:
  - **Profile & Routing** (display name, routing policy, reserve MB)
  - **Security** (password change)
  - **Administration** (visible only when `user?.role === 'admin'`, with a warning `Badge` showing pending Drive access request count)
  Wire `htmlFor`/`id` on every input/select (including password and Google OAuth fields). Add `toast.success`/`toast.error` on every save/review/remove action (so feedback is visible even when scrolled), `copyToClipboard` for emails, `aria-label` on icon buttons, and migrate to `zinc-*` + `.surface-card`.
- [ ] **Step 2: Upgrade `apps/web/src/pages/LoginPage.tsx`**
  Switch `dark:bg-[#050816]` → `dark:bg-[#09090b]` and `slate-*` → `zinc-*` to match the authenticated shell. Remove undefined `animate-float-slow` and `animate-float-reverse` classes. Replace `<Cloud />` icon box with `/logo.png`. Add a compact light/dark theme toggle button in the top-right corner, `role="alert"` / `role="status"` on banners via `Alert`, and `Button` components.
- [ ] **Step 3: Upgrade `apps/web/src/pages/PublicSharePage.tsx`**
  Match `#09090b` + `zinc-*` + `/logo.png` + theme toggle in the non-embed header. Render text files with a fetched dark `<pre>` preview (matching `FilePreviewModal` instead of `<iframe className="bg-white">`), add `unlockBusy` state on password unlock, add a `folderTrail` breadcrumb stack for nested public folders, and add loading/error states on inline image preview.
- [ ] **Step 4: Upgrade `apps/web/src/pages/PrivacyPage.tsx` and `apps/web/src/pages/TermsPage.tsx`**
  Align background (`#09090b`), neutrals (`zinc-*`), and brand mark (`/logo.png`). Update references from `Storage Accounts` to **`Google Drives`** for terminology consistency across the app.
- [ ] **Step 5: Verify**
  Run: `npm run typecheck`
  Expected: exits 0.

---

### Task 10: Build Verification, QA Pass & Canonical Documentation

**Files:**
- Modify: `README.md`
- Modify: `AkaiDrive.md`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Run full typecheck, production build, and existing API test suite**
  Run: `npm run typecheck && npm run build && npm test`
  Expected: All three commands exit 0 with zero TypeScript, Vite/Cloudflare bundle, or Vitest failures.
- [ ] **Step 2: Audit for leftover legacy classes & dead references**
  Run: `grep -rn "slate-\|#050816\|animate-float-" apps/web/src/ || true`
  Expected: zero unintended matches (if any intentional code-block dark background remains, verify it visually).
- [ ] **Step 3: Run responsive, theme & accessibility QA pass**
  Inspect the running app (`npm run dev` or preview build) at `375×812`, `768×1024`, and `1280×800` in both light and dark modes:
  - No horizontal overflow, notched safe-area respected, Upload Dock sits below modals.
  - `CommandPalette` navigates with Arrow keys + Enter, includes `Activity`, updates `/files?q=` while already on `/files`.
  - `Modal` / `FilePreviewModal` trap focus, restore focus on close, close on `Escape`.
  - `FilesPage` grid & list views expose `Move` and `...` menu on touch widths (`768px`), clear-filters works, drag overlay does not flicker over children.
  - `SharedPage`, `ApiKeysPage`, `StorageAccountsPage`, `ActivityPage` show loading skeletons, confirmations on revoke/leave, and toast feedback.
  - `SettingsPage` tabs switch cleanly and show pending badge for admins.
  - `PublicSharePage` dark text preview and theme toggle work cleanly.
- [ ] **Step 4: Update canonical documentation (`README.md`, `AkaiDrive.md`, `CHANGELOG.md`)**
  Update only affected UI/UX, design system, navigation, and accessibility sections across all three files so they match the implemented codebase, recording changes under `## [Unreleased]` in `CHANGELOG.md` (Keep a Changelog format). Keep test counts aligned with actual `npm test` output.
- [ ] **Step 5: Review `git status` and `git diff --stat`**
  Confirm no unrelated files, temporary artifacts, or secrets are included.
