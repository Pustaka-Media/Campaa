import { useState } from 'react';
import {
  Cloud,
  CloudOff,
  Loader2,
  LogIn,
  LogOut,
  Moon,
  Play,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react';
import type { User } from '../lib/firebase';

export type AppView = 'editor' | 'integrations' | 'agents' | 'history' | 'drive';
export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error';

interface TopBarProps {
  activeView: AppView;
  onChangeView: (view: AppView) => void;
  onRunActiveWorkflow: () => void;
  isRunning: boolean;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  user: User | null;
  syncStatus: SyncStatus;
  isAuthLoading?: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onToggleAiAssistant?: () => void;
  isAiAssistantOpen?: boolean;
}

const NAV_ITEMS: Array<{ id: AppView; label: string }> = [
  { id: 'editor', label: 'Editor Alur' },
  { id: 'integrations', label: 'Integrasi API' },
  { id: 'agents', label: 'Agen 24/7' },
  { id: 'history', label: 'Riwayat' },
  { id: 'drive', label: 'Google Workspace' },
];

export function TopBar({
  activeView,
  onChangeView,
  onRunActiveWorkflow,
  isRunning,
  darkMode,
  onToggleDarkMode,
  user,
  syncStatus,
  isAuthLoading = false,
  onSignIn,
  onSignOut,
  onToggleAiAssistant,
  isAiAssistantOpen = false,
}: TopBarProps) {
  const [avatarErr, setAvatarErr] = useState(false);

  return (
    <header className="shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
      <div className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-4 md:gap-8">
        {/* Zone 1: Brand wordmark */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-7 h-7 rounded-md bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Workflow className="w-4 h-4" />
          </div>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            KinetikFlow
          </span>
        </div>

        {/* Zone 2: Navigation links (desktop) */}
        <nav aria-label="Navigasi utama" className="hidden lg:flex items-center gap-6">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeView(item.id)}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-sm ${
                  isActive
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-600 dark:bg-blue-400" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Sync indicator, theme toggle, run button, and Google Auth */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Firestore Sync Badge */}
          {user ? (
            <div
              title={`Tersambung ke Cloud Firestore (${user.email})`}
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${
                syncStatus === 'syncing'
                  ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-900'
                  : syncStatus === 'error'
                    ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
              }`}
            >
              {syncStatus === 'syncing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
              ) : (
                <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              )}
              <span className="font-mono text-[11px]">
                {syncStatus === 'syncing' ? 'Sinkron...' : 'Firestore Aktif'}
              </span>
            </div>
          ) : (
            <div
              title="Berjalan dalam mode lokal offline. Masuk untuk menyinkronkan ke Firestore."
              className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
            >
              <CloudOff className="w-3.5 h-3.5 text-slate-400" />
              <span className="text-[11px]">Mode Lokal</span>
            </div>
          )}

          {/* Dark Mode Switcher */}
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* Run Active Workflow CTA */}
          <button
            type="button"
            onClick={onRunActiveWorkflow}
            disabled={isRunning}
            className="h-8 sm:h-9 px-2.5 sm:px-3.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Play className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
            {/* [U1] Tailwind v4 tidak punya breakpoint `xs` — gunakan `sm`. */}
            <span className="hidden sm:inline">{isRunning ? 'Menjalankan...' : 'Jalankan Alur'}</span>
            <span className="sm:hidden">Jalankan</span>
          </button>

          {/* AI Copilot Assistant Trigger */}
          {onToggleAiAssistant && (
            <button
              type="button"
              onClick={onToggleAiAssistant}
              aria-label="Buka Asisten AI Copilot"
              className={`h-8 sm:h-9 px-2.5 sm:px-3 rounded-md border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                isAiAssistantOpen
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-500 fill-current animate-pulse" />
              <span className="hidden sm:inline">Copilot AI</span>
            </button>
          )}

          {/* Firebase Authentication UI */}
          {isAuthLoading ? (
            <div className="w-8 h-8 rounded-md bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
            </div>
          ) : user ? (
            <div className="flex items-center gap-1.5 shrink-0 pl-1 border-l border-slate-200 dark:border-slate-800">
              {user.photoURL && !avatarErr ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Pengguna'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarErr(true)}
                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-slate-300 dark:border-slate-700"
                  title={user.email || user.displayName || 'Akun Pengguna'}
                />
              ) : (
                <div
                  title={user.email || 'Pengguna'}
                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center"
                >
                  {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
                </div>
              )}
              <button
                type="button"
                onClick={onSignOut}
                title="Keluar dari akun"
                className="h-8 px-2 sm:px-2.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Keluar</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors shadow-xs"
            >
              <LogIn className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span className="hidden sm:inline">Masuk Google</span>
              <span className="sm:hidden">Masuk</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile navigation row (when screen width < lg) */}
      <nav
        aria-label="Navigasi seluler"
        className="flex lg:hidden items-center gap-1 px-3 pb-2 overflow-x-auto border-t border-slate-100 dark:border-slate-800/80 pt-1.5"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeView(item.id)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                isActive
                  ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 font-semibold'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
