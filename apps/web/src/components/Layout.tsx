import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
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
    <div className="relative min-h-dvh flex overflow-x-clip bg-slate-50 dark:bg-[#050816] text-slate-900 dark:text-slate-100">
      {/* Ambient 3D-feel Moving Aurora Backdrop */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden z-0">
        <div className="animate-float-slow absolute -top-32 -left-24 w-[420px] h-[420px] rounded-full bg-indigo-500/20 dark:bg-indigo-600/20 blur-[110px]" />
        <div className="animate-float-reverse absolute top-1/3 -right-24 w-[380px] h-[380px] rounded-full bg-cyan-400/20 dark:bg-cyan-500/15 blur-[110px]" />
        <div className="animate-float-slow absolute -bottom-32 left-1/3 w-[360px] h-[360px] rounded-full bg-purple-500/15 dark:bg-violet-600/15 blur-[120px]" />
      </div>

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Floating Glassmorphic Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] h-dvh p-3 flex flex-col transition-transform duration-300 lg:sticky lg:top-0 lg:w-68 lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex-1 flex flex-col rounded-2xl glass-panel overflow-hidden">
          <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200/60 dark:border-slate-800/70">
            <div className="flex items-center gap-2.5 font-bold text-lg tracking-tight">
              <div className="p-1.5 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-lg shadow-indigo-500/30">
                <Cloud className="w-5 h-5" />
              </div>
              <span className="bg-gradient-to-r from-indigo-600 to-cyan-500 dark:from-indigo-300 dark:to-cyan-300 bg-clip-text text-transparent">
                AkaiDrive
              </span>
            </div>
            <button
              type="button"
              className="lg:hidden p-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-3 pb-1">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/50 dark:bg-slate-900/50 text-xs text-slate-500 dark:text-slate-400 hover:border-indigo-400 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Search className="w-3.5 h-3.5" /> Quick search...
              </span>
              <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-[10px] font-mono">
                ⌘K
              </kbd>
            </button>
          </div>

          <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) =>
                    `relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                      isActive
                        ? 'text-indigo-700 dark:text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/60'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <motion.span
                          layoutId="sidebar-active-pill"
                          transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                          className="absolute inset-0 rounded-xl bg-gradient-to-r from-indigo-500/15 to-cyan-500/15 dark:from-indigo-500/30 dark:to-cyan-500/20 border border-indigo-400/30"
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

          <div className="p-3 border-t border-slate-200/60 dark:border-slate-800/70 space-y-2">
            <div className="px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-slate-800/60">
              <div className="text-sm font-semibold truncate">{user?.name}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {user?.email} · {user?.role}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleTheme}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-slate-200/80 dark:border-slate-700/70 hover:bg-slate-200/50 dark:hover:bg-slate-800"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-rose-200/70 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-14 lg:hidden px-3 sm:px-4 flex items-center justify-between glass-panel rounded-none border-x-0 border-t-0">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="p-2 -ml-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800"
            aria-label="Open navigation"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-bold bg-gradient-to-r from-indigo-500 to-cyan-400 bg-clip-text text-transparent">
            AkaiDrive
          </span>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="p-2 -mr-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800"
            aria-label="Search"
          >
            <Search className="w-4 h-4" />
          </button>
        </header>

        <main className={`flex-1 p-3.5 sm:p-5 md:p-6 lg:p-8 max-w-7xl w-full mx-auto ${tasks.length > 0 ? 'pb-24 sm:pb-8' : ''}`}>
          <AnimatePresence mode="wait">
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              <Outlet />
            </motion.div>
          </AnimatePresence>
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
