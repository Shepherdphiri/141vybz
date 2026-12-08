import React from 'react';
import { Moon, Shield, Sun } from 'lucide-react';
import type { ThemeMode } from '../hooks/useTheme';
import { PWAInstallButton } from './PWAInstallButton';

interface FooterProps {
  stationName: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenAdmin?: () => void;
}

export const Footer: React.FC<FooterProps> = ({
  stationName,
  theme,
  onToggleTheme,
  onOpenAdmin,
}) => {
  return (
    <footer className="border-t border-zinc-200 dark:border-zinc-800/80 mt-12 pb-8">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 grid grid-cols-1 sm:grid-cols-3 items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
        <div className="flex items-center justify-center sm:justify-start gap-2">
          <p>&copy; {new Date().getFullYear()} {stationName}</p>
        </div>
        <p className="text-center font-medium text-zinc-600 dark:text-zinc-400">
          developed by Shepherd Zisper Phiri
        </p>
        <div className="flex items-center justify-center sm:justify-end gap-3">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
          </button>
          {onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              aria-label="Broadcaster Studio Login"
              title="Broadcaster Studio"
              className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors"
            >
              <Shield className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </footer>
  );
};
