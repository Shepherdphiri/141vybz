import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../hooks/useTheme';
import { resolveAssetUrl } from '../lib/api';
import type { StationProfile } from '../types/radio';
import { PWAInstallButton } from './PWAInstallButton';

interface HeaderProps {
  station: StationProfile;
  isLive: boolean;
  listenerCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export const StationLogoMark: React.FC<{
  logoUrl: string | null;
  logoFit?: 'contain' | 'cover';
  name: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}> = ({ logoUrl, logoFit = 'contain', name, size = 'sm' }) => {
  const dims =
    size === 'xl'
      ? 'w-20 h-20 sm:w-32 sm:h-32'
      : size === 'lg'
      ? 'w-14 h-14'
      : size === 'md'
      ? 'w-10 h-10'
      : 'w-8 h-8';

  const resolvedLogoUrl = resolveAssetUrl(logoUrl);
  if (resolvedLogoUrl) {
    return (
      <div
        className={`${dims} rounded-xl border border-zinc-200 dark:border-zinc-800 shrink-0 bg-zinc-950/90 overflow-hidden flex items-center justify-center ${
          logoFit === 'contain' ? 'p-1' : ''
        }`}
      >
        <img
          src={resolvedLogoUrl}
          alt={`${name} logo`}
          referrerPolicy="no-referrer"
          className={`w-full h-full ${logoFit === 'cover' ? 'object-cover' : 'object-contain'}`}
        />
      </div>
    );
  }

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || 'ST';

  const textClass =
    size === 'xl'
      ? 'text-xl sm:text-3xl'
      : size === 'lg'
      ? 'text-base'
      : size === 'md'
      ? 'text-xs'
      : 'text-[11px]';

  return (
    <div
      aria-hidden="true"
      className={`${dims} rounded-xl bg-zinc-900 dark:bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0 font-bold tracking-tight text-zinc-100 ${textClass}`}
    >
      {initials}
    </div>
  );
};

export const Header: React.FC<HeaderProps> = ({
  station,
  isLive,
  listenerCount,
  theme,
  onToggleTheme,
}) => {
  return (
    <header className="sticky top-0 z-40 shrink-0 border-b border-zinc-200 dark:border-zinc-800/80 bg-zinc-50/95 dark:bg-zinc-950/95 backdrop-blur-md">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-12 sm:h-14 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <StationLogoMark
            logoUrl={station.logoUrl}
            logoFit={station.logoFit}
            name={station.name}
            size="sm"
          />
          <span className="text-base sm:text-lg font-bold tracking-tight text-zinc-950 dark:text-zinc-50 truncate">
            {station.name}
          </span>
          <span className="hidden sm:inline text-xs text-zinc-500 dark:text-zinc-400 truncate">
            · {station.frequencyLabel}
          </span>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          {isLive ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-500">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
              Live Now
            </span>
          ) : (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">Offline</span>
          )}

          <span className="hidden sm:inline text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            · {listenerCount} listening
          </span>

          <div className="hidden sm:block">
            <PWAInstallButton />
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </header>
  );
};
