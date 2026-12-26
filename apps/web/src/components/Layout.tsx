import React, { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  HardDrive,
  Key,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  RotateCcw,
  Search,
  Settings,
  Share2,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUploads } from '../context/UploadContext';
import { formatBytes } from '../lib/format';
import { CommandPalette } from './CommandPalette';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/files', label: 'My Files', icon: FolderOpen },
      { to: '/shared', label: 'Shared', icon: Share2 },
      { to: '/recycle-bin', label: 'Recycle Bin', icon: Trash2 },
    ],
  },
  {
    label: 'Infrastructure',
    items: [
      { to: '/storage', label: 'Google Drives', icon: HardDrive },
      { to: '/activity', label: 'Activity', icon: Activity },
    ],
  },
  {
    label: 'Developer & Account',
    items: [
      { to: '/api-keys', label: 'API Keys', icon: Key },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

export function Layout() {
  const { user, theme, toggleTheme, logout } = useAuth();
  const { toast } = useToast();
  const { tasks, cancelTask, retryTask, dismissCompleted } = useUploads();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const location = useLocation();
  const activeRoute =
    ALL_NAV_ITEMS.find((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to))) ??
    ALL_NAV_ITEMS[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape' && sidebarOpen) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sidebarOpen]);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to log out');
    } finally {
      setLoggingOut(false);
    }
  };

  const { aggregatePct, uploadStatusSummary } = useMemo(() => {
    const nonCancelled = tasks.filter((t) => t.status !== 'cancelled');
    let pct = 0;
    if (nonCancelled.length > 0) {
      const totalBytes = nonCancelled.reduce((sum, t) => sum + t.file.size, 0);
      if (totalBytes > 0) {
        const uploadedBytes = nonCancelled.reduce(
          (sum, t) => sum + (t.status === 'completed' ? t.file.size : Math.min(t.uploadedBytes, t.file.size)),
          0,
        );
        pct = Math.min(100, Math.round((uploadedBytes / totalBytes) * 100));
      } else {
        const completedZeroByte = nonCancelled.filter((t) => t.status === 'completed').length;
        pct = Math.round((completedZeroByte / nonCancelled.length) * 100);
      }
    }

    let activeCount = 0;
    let completedCount = 0;
    let failedCount = 0;
    let cancelledCount = 0;
    for (const t of tasks) {
      if (t.status === 'completed') completedCount += 1;
      else if (t.status === 'failed') failedCount += 1;
      else if (t.status === 'cancelled') cancelledCount += 1;
      else activeCount += 1;
    }

    const parts: string[] = [];
    if (activeCount > 0) parts.push(`${activeCount} ${activeCount === 1 ? 'upload' : 'uploads'} in progress`);
    if (completedCount > 0) parts.push(`${completedCount} completed`);
    if (failedCount > 0) parts.push(`${failedCount} failed`);
    if (cancelledCount > 0) parts.push(`${cancelledCount} cancelled`);

    return {
      aggregatePct: pct,
      uploadStatusSummary: parts.join(', '),
    };
  }, [tasks]);

  return (
    <div className="relative min-h-dvh flex overflow-x-clip bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:px-3.5 focus:py-2 focus:rounded-xl focus:bg-indigo-600 focus:text-white focus:text-sm focus:font-semibold focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-indigo-300"
      >
        Skip to content
      </a>

      {/* Subtle static radial aurora mesh */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 opacity-70 dark:opacity-100"
        style={{
          backgroundImage:
            'radial-gradient(640px 420px at 10% -5%, rgba(99, 102, 241, 0.12), transparent 70%), radial-gradient(560px 380px at 92% 12%, rgba(6, 182, 212, 0.09), transparent 70%)',
        }}
      />

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Floating Glassmorphic Sidebar */}
      <aside
        role={sidebarOpen ? 'dialog' : undefined}
        aria-modal={sidebarOpen ? true : undefined}
        aria-label={sidebarOpen ? 'Navigation menu' : undefined}
        className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] h-dvh px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:py-3 flex flex-col transition-transform duration-300 lg:sticky lg:top-0 lg:w-64 lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0 visible' : '-translate-x-full invisible lg:visible'
        }`}
      >
        <div className="flex-1 flex flex-col rounded-2xl glass-panel overflow-hidden">
          <div className="h-14 px-4 flex items-center justify-between border-b border-zinc-200/70 dark:border-white/[0.07]">
            <div className="flex items-center gap-2.5 font-bold text-base tracking-tight">
              <img src="/logo.png" alt="AkaiDrive" className="w-7 h-7 rounded-lg object-contain" />
              <span className="text-zinc-900 dark:text-white">AkaiDrive</span>
            </div>
            <button
              type="button"
              className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-zinc-200/60 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <nav className="flex-1 p-2.5 space-y-4 overflow-y-auto" aria-label="Primary navigation">
            {NAV_GROUPS.map((group) => {
              const groupId = `nav-group-${group.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
              return (
                <div key={group.label} role="group" aria-labelledby={groupId} className="space-y-0.5">
                  <div
                    id={groupId}
                    className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 select-none"
                  >
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.end}
                        onClick={() => setSidebarOpen(false)}
                        className={({ isActive }) =>
                          `relative flex items-center gap-3 px-3 min-h-[40px] py-2 rounded-xl text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 ${
                            isActive
                              ? 'text-indigo-700 dark:text-white'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                          }`
                        }
                      >
                        {({ isActive }) => (
                          <>
                            {isActive && (
                              <motion.span
                                layoutId="sidebar-active-pill"
                                transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                                className="absolute inset-0 rounded-xl bg-indigo-500/10 dark:bg-white/[0.08] border border-indigo-500/20 dark:border-white/[0.1]"
                              />
                            )}
                            <Icon className="relative z-10 w-4 h-4 shrink-0" aria-hidden="true" />
                            <span className="relative z-10">{item.label}</span>
                          </>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              );
            })}
          </nav>

          <div className="p-2.5 border-t border-zinc-200/70 dark:border-white/[0.07] space-y-2">
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-zinc-100/80 dark:bg-white/[0.04]">
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">{user?.name}</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  {user?.email}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={loggingOut}
                title="Logout"
                aria-label="Logout"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-500 hover:text-rose-500 hover:bg-rose-500/10 transition-colors shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 px-3.5 sm:px-5 md:px-6 lg:px-8 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="max-w-7xl mx-auto h-14 px-3 sm:px-4 rounded-2xl glass-panel flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden min-h-[40px] min-w-[40px] -ml-1 flex items-center justify-center rounded-lg hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
                aria-label="Open navigation"
                aria-expanded={sidebarOpen}
              >
                <Menu className="w-5 h-5" aria-hidden="true" />
              </button>
              <span className="text-sm font-semibold tracking-tight truncate">
                {activeRoute.label}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="min-h-[40px] flex items-center gap-2.5 px-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.04] text-xs text-zinc-600 dark:text-zinc-300 hover:border-indigo-400/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
                aria-label="Quick search"
              >
                <Search className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Search files...</span>
                <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-[10px] font-mono">
                  ⌘K
                </kbd>
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-300 hover:border-indigo-400/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? (
                  <Sun className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Moon className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className={`flex-1 p-3.5 sm:p-5 md:p-6 lg:p-8 max-w-7xl w-full mx-auto focus:outline-none ${
            tasks.length > 0
              ? 'pb-[calc(6rem+env(safe-area-inset-bottom,0px))] sm:pb-8'
              : 'pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:pb-5 md:pb-6 lg:pb-8'
          }`}
        >
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
          >
            <Outlet />
          </motion.div>
        </main>
      </div>

      {/* Bottom-Right Floating Glass Upload Dock */}
      {tasks.length > 0 && (
        <motion.div
          role="region"
          aria-label="Uploads"
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 right-3 sm:left-auto sm:right-4 sm:bottom-[max(1rem,env(safe-area-inset-bottom))] z-[25] sm:w-96 rounded-2xl glass-panel overflow-hidden shadow-2xl"
        >
          <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {uploadStatusSummary}
          </div>

          <div className="px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-cyan-600 text-white">
            <div className="flex items-center justify-between gap-2 text-sm font-semibold">
              <div className="flex items-center gap-2 min-w-0">
                <span>Uploads ({tasks.length})</span>
                {panelCollapsed && (
                  <span className="text-xs font-medium tabular-nums text-white">
                    {aggregatePct}%
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={dismissCompleted}
                  className="inline-flex items-center justify-center min-h-[32px] text-xs font-medium text-white hover:underline rounded px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 cursor-pointer"
                >
                  Clear done
                </button>
                <button
                  type="button"
                  onClick={() => setPanelCollapsed((v) => !v)}
                  aria-label="Toggle upload panel"
                  aria-expanded={!panelCollapsed}
                  className="h-8 w-8 min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 cursor-pointer"
                >
                  {panelCollapsed ? (
                    <ChevronUp className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {panelCollapsed && (
              <div
                role="progressbar"
                aria-label="Overall upload progress"
                aria-valuenow={aggregatePct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-2 h-1.5 w-full rounded-full bg-white/25 overflow-hidden"
              >
                <div
                  className="h-full rounded-full bg-white transition-all duration-200"
                  style={{ width: `${aggregatePct}%` }}
                />
              </div>
            )}
          </div>

          {!panelCollapsed && (
            <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/80">
              {tasks.map((t) => {
                const pct =
                  t.file.size > 0
                    ? Math.min(100, Math.round((t.uploadedBytes / t.file.size) * 100))
                    : t.status === 'completed'
                      ? 100
                      : 0;
                return (
                  <div key={t.localId} className="p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate text-zinc-900 dark:text-zinc-100">
                        {t.file.name}
                      </span>
                      <span className="capitalize text-zinc-500 dark:text-zinc-400 shrink-0">
                        {t.status}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-zinc-500 dark:text-zinc-400">
                      <span className="truncate">
                        {formatBytes(t.uploadedBytes)} / {formatBytes(t.file.size)}
                        {t.destinationName ? ` → ${t.destinationName}` : ''}
                      </span>
                      {t.status === 'uploading' && t.speedBps > 0 && (
                        <span className="shrink-0 tabular-nums">
                          {formatBytes(t.speedBps)}/s
                          {t.etaSeconds !== null
                            ? ` · ${
                                t.etaSeconds >= 3600
                                  ? `${Math.floor(t.etaSeconds / 3600)}h ${Math.floor((t.etaSeconds % 3600) / 60)}m`
                                  : t.etaSeconds >= 60
                                    ? `${Math.floor(t.etaSeconds / 60)}m ${t.etaSeconds % 60}s`
                                    : `${t.etaSeconds}s`
                              }`
                            : ''}
                        </span>
                      )}
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`Upload progress for ${t.file.name}`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-2 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden"
                    >
                      <div
                        className={`relative h-full transition-all duration-200 rounded-full ${
                          t.status === 'failed'
                            ? 'bg-rose-500'
                            : t.status === 'completed'
                              ? 'bg-emerald-500'
                              : 'bg-gradient-to-r from-indigo-500 to-cyan-400 progress-shimmer'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    {t.error && <p className="text-rose-500 dark:text-rose-400">{t.error}</p>}
                    <div className="flex justify-end gap-2">
                      {(t.status === 'uploading' || t.status === 'preparing' || t.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => void cancelTask(t.localId)}
                          className="inline-flex items-center justify-center min-h-[32px] px-2 text-rose-600 dark:text-rose-400 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                      {t.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => retryTask(t.localId)}
                          className="inline-flex items-center justify-center gap-1 min-h-[32px] px-2 text-indigo-600 dark:text-indigo-400 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" /> Retry
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </motion.div>
      )}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
