import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Cloud,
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
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { formatBytes } from '../lib/format';
import { CommandPalette } from './CommandPalette';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/files', label: 'My Files', icon: FolderOpen },
  { to: '/shared', label: 'Shared', icon: Share2 },
  { to: '/recycle-bin', label: 'Recycle Bin', icon: Trash2 },
  { to: '/storage', label: 'Google Drives', icon: HardDrive },
  { to: '/activity', label: 'Activity', icon: Activity },
  { to: '/api-keys', label: 'API Keys', icon: Key },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Layout() {
  const { user, theme, toggleTheme, logout } = useAuth();
  const { tasks, cancelTask, retryTask, dismissCompleted } = useUploads();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  const activeRoute =
    NAV_ITEMS.find((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to))) ??
    NAV_ITEMS[0];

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

  return (
    <div className="relative min-h-dvh flex overflow-x-clip bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100">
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
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Floating Glassmorphic Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] h-dvh p-3 flex flex-col transition-transform duration-300 lg:sticky lg:top-0 lg:w-64 lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex-1 flex flex-col rounded-2xl glass-panel overflow-hidden">
          <div className="h-14 px-4 flex items-center justify-between border-b border-zinc-200/70 dark:border-white/[0.07]">
            <div className="flex items-center gap-2.5 font-bold text-base tracking-tight">
              <div className="p-1.5 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-sm shadow-indigo-500/25">
                <Cloud className="w-4 h-4" />
              </div>
              <span className="text-zinc-900 dark:text-white">AkaiDrive</span>
            </div>
            <button
              type="button"
              className="lg:hidden p-1.5 rounded-lg hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav className="flex-1 p-2.5 space-y-0.5 overflow-y-auto" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) =>
                    `relative flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-colors ${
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
                      <Icon className="relative z-10 w-4 h-4 shrink-0" />
                      <span className="relative z-10">{item.label}</span>
                    </>
                  )}
                </NavLink>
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
                onClick={() => void logout()}
                title="Logout"
                aria-label="Logout"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-500 hover:bg-rose-500/10 transition-colors shrink-0"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 px-3.5 sm:px-5 md:px-6 lg:px-8 pt-3">
          <div className="max-w-7xl mx-auto h-13 px-3 sm:px-4 rounded-2xl glass-panel flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden p-1.5 -ml-1 rounded-lg hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]"
                aria-label="Open navigation"
              >
                <Menu className="w-5 h-5" />
              </button>
              <span className="text-sm font-semibold tracking-tight truncate">
                {activeRoute.label}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.04] text-xs text-zinc-500 dark:text-zinc-400 hover:border-indigo-400/60 transition-colors"
                aria-label="Quick search"
              >
                <Search className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Search files...</span>
                <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-[10px] font-mono">
                  ⌘K
                </kbd>
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                className="p-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/60 dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-300 hover:border-indigo-400/60 transition-colors"
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </header>

        <main className={`flex-1 p-3.5 sm:p-5 md:p-6 lg:p-8 max-w-7xl w-full mx-auto ${tasks.length > 0 ? 'pb-24 sm:pb-8' : ''}`}>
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
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          className="fixed bottom-3 left-3 right-3 sm:left-auto sm:right-4 sm:bottom-4 z-50 sm:w-96 rounded-2xl glass-panel overflow-hidden shadow-2xl"
        >
          <div className="px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-cyan-600 text-white flex items-center justify-between text-sm font-semibold">
            <span>Uploads ({tasks.length})</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={dismissCompleted}
                className="text-xs text-white/80 hover:text-white"
              >
                Clear done
              </button>
              <button
                type="button"
                onClick={() => setPanelCollapsed((v) => !v)}
                aria-label="Toggle upload panel"
              >
                {panelCollapsed ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {!panelCollapsed && (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-200/50 dark:divide-slate-800/70">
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
                      <span className="font-semibold truncate">{t.file.name}</span>
                      <span className="capitalize text-slate-500 shrink-0">{t.status}</span>
                    </div>
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        {formatBytes(t.uploadedBytes)} / {formatBytes(t.file.size)}
                        {t.destinationName ? ` → ${t.destinationName}` : ''}
                      </span>
                      {t.status === 'uploading' && t.speedBps > 0 && (
                        <span className="shrink-0">
                          {formatBytes(t.speedBps)}/s
                          {t.etaSeconds !== null ? ` · ${t.etaSeconds}s` : ''}
                        </span>
                      )}
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-200/70 dark:bg-slate-800 overflow-hidden">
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
                    {t.error && <p className="text-rose-500">{t.error}</p>}
                    <div className="flex justify-end gap-2">
                      {(t.status === 'uploading' || t.status === 'preparing' || t.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => void cancelTask(t.localId)}
                          className="text-rose-500 hover:underline"
                        >
                          Cancel
                        </button>
                      )}
                      {t.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => retryTask(t.localId)}
                          className="inline-flex items-center gap-1 text-indigo-500 hover:underline"
                        >
                          <RotateCcw className="w-3 h-3" /> Retry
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
