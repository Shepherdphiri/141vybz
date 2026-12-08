import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  Minus,
  Plus,
  Shield,
} from 'lucide-react';
import type { EqSettings } from '../audio/ListenerAudioEngine';
import type { BroadcastState, StationProfile } from '../types/radio';
import { StationLogoMark } from './Header';

interface SpotifyStickyPlayerProps {
  station: StationProfile;
  broadcast: BroadcastState;
  isAdminPlaying: boolean;
  isTunedIn: boolean;
  muted: boolean;
  volume: number;
  eq: EqSettings;
  latencyMs: number;
  serverOffsetMs: number;
  onToggleTune: () => void;
  onToggleMute: () => void;
  onVolumeChange: (val: number) => void;
  onEqChange: (eq: EqSettings) => void;
  onOpenAdmin: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

export const SpotifyStickyPlayer: React.FC<SpotifyStickyPlayerProps> = ({
  station,
  broadcast,
  isAdminPlaying,
  isTunedIn,
  muted,
  volume,
  eq,
  latencyMs,
  serverOffsetMs,
  onToggleTune,
  onToggleMute,
  onVolumeChange,
  onEqChange,
  onOpenAdmin,
}) => {
  const [showEqPopover, setShowEqPopover] = useState(false);
  const [showVolumePopover, setShowVolumePopover] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const dockRef = useRef<HTMLDivElement | null>(null);

  const isLive = broadcast.status === 'live';
  const effectiveVolume = muted ? 0 : volume;
  const volumePercent = Math.round(effectiveVolume * 100);

  useEffect(() => {
    if (!isLive || !broadcast.startedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      const serverNow = Date.now() + serverOffsetMs;
      setElapsedSec(Math.max(0, Math.floor((serverNow - broadcast.startedAt!) / 1000)));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => clearInterval(id);
  }, [isLive, broadcast.startedAt, serverOffsetMs]);

  useEffect(() => {
    if (!showEqPopover && !showVolumePopover) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setShowEqPopover(false);
        setShowVolumePopover(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowEqPopover(false);
        setShowVolumePopover(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showEqPopover, showVolumePopover]);

  const stepVolume = (delta: number) => {
    const base = muted ? 0 : volume;
    const next = Math.max(0, Math.min(1, Math.round((base + delta) * 100) / 100));
    onVolumeChange(next);
  };

  return (
    <div
      ref={dockRef}
      role="region"
      aria-label="Live Audio Player"
      className="sticky bottom-0 z-40 shrink-0 border-t border-zinc-200 dark:border-zinc-800/90 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-lg"
    >
      {/* Floating Volume Popover (Shown when Volume button is clicked) */}
      {showVolumePopover && (
        <div
          role="dialog"
          aria-label="Volume Controls"
          className="absolute bottom-full right-4 sm:right-6 mb-3 w-72 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-xl space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
              Listening Volume
            </span>
            <span className="text-xs tabular-nums font-medium text-amber-500">
              {muted || volume === 0 ? 'Muted' : `${volumePercent}%`}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => stepVolume(-0.1)}
              aria-label="Decrease volume"
              className="w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
            >
              <Minus className="w-4 h-4" />
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={effectiveVolume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Master volume slider"
              className="studio-slider flex-1"
            />

            <button
              type="button"
              onClick={() => stepVolume(0.1)}
              aria-label="Increase volume"
              className="w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center justify-between pt-1 border-t border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={onToggleMute}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50"
            >
              {muted || volume === 0 ? (
                <>
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Unmute</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5" />
                  <span>Mute</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setShowVolumePopover(false);
                setShowEqPopover(true);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-amber-500"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Tone EQ</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating EQ Popover */}
      {showEqPopover && (
        <div
          role="dialog"
          aria-label="Equalizer Controls"
          className="absolute bottom-full right-4 sm:right-6 mb-3 w-72 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-xl space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
              Listener Audio EQ
            </span>
            <button
              type="button"
              onClick={() => onEqChange({ bassDb: 0, midDb: 0, trebleDb: 0 })}
              className="text-[11px] text-zinc-500 hover:text-amber-500"
            >
              Reset
            </button>
          </div>
          {[
            { key: 'bassDb' as const, label: 'Warmth · 120 Hz', val: eq.bassDb },
            { key: 'midDb' as const, label: 'Voice · 1.4 kHz', val: eq.midDb },
            { key: 'trebleDb' as const, label: 'Clarity · 6 kHz', val: eq.trebleDb },
          ].map((band) => (
            <div key={band.key} className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-600 dark:text-zinc-400">{band.label}</span>
                <span className="tabular-nums text-zinc-900 dark:text-zinc-100">
                  {band.val > 0 ? `+${band.val}` : band.val} dB
                </span>
              </div>
              <input
                type="range"
                min={-12}
                max={12}
                step={1}
                value={band.val}
                onChange={(e) => onEqChange({ ...eq, [band.key]: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>
          ))}
        </div>
      )}

      {/* Player Controls Row */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-13 md:h-16 grid grid-cols-12 items-center gap-3">
        {/* Left: Artwork & Program */}
        <div className="col-span-7 md:col-span-4 flex items-center gap-2.5 min-w-0">
          <StationLogoMark
            logoUrl={station.logoUrl}
            logoFit={station.logoFit}
            name={station.name}
            size="sm"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                {broadcast.title}
              </p>
              {isAdminPlaying && (
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold text-amber-500 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  Live Now
                </span>
              )}
            </div>
            <p className="text-[11px] sm:text-xs text-zinc-500 dark:text-zinc-400 truncate">
              {broadcast.host} · {station.name}
              {isLive && (
                <span className="md:hidden tabular-nums text-amber-500 ml-1">
                  · {formatClock(elapsedSec)}
                </span>
              )}
            </p>
          </div>
        </div>

        {/* Center: Transport & Live Clock */}
        <div className="col-span-5 md:col-span-4 flex flex-col items-end md:items-center justify-center gap-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowEqPopover(false);
                setShowVolumePopover((v) => !v);
              }}
              aria-label="Open volume controls"
              aria-expanded={showVolumePopover}
              className={`md:hidden h-9 px-2.5 rounded-full border flex items-center gap-1 text-xs tabular-nums transition-colors ${
                showVolumePopover
                  ? 'border-amber-500 text-amber-500 bg-amber-500/10'
                  : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300'
              }`}
            >
              {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              <span>{muted || volume === 0 ? '0%' : `${volumePercent}%`}</span>
            </button>

            <button
              type="button"
              onClick={onToggleTune}
              disabled={!isAdminPlaying && !isTunedIn}
              aria-label={
                isTunedIn
                  ? 'Stop live stream'
                  : isAdminPlaying
                  ? 'Play live stream'
                  : 'Waiting for studio broadcast'
              }
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                !isAdminPlaying && !isTunedIn
                  ? 'bg-zinc-200 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500 cursor-not-allowed'
                  : isTunedIn
                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 hover:scale-105 active:scale-95'
                  : 'bg-amber-500 text-zinc-950 hover:bg-amber-400 hover:scale-105 active:scale-95'
              }`}
            >
              {isTunedIn ? (
                <Square className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
              )}
            </button>
          </div>

          <div className="hidden md:flex items-center gap-2 w-full max-w-xs">
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 w-10 text-right">
              {isLive ? formatClock(elapsedSec) : '00:00'}
            </span>
            <div className="flex-1 h-1 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isTunedIn && isAdminPlaying
                    ? 'w-full bg-amber-500'
                    : isTunedIn
                    ? 'w-1/3 bg-zinc-400 dark:bg-zinc-500'
                    : 'w-0'
                }`}
              />
            </div>
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 w-14">
              {isAdminPlaying ? 'Live Now' : isLive ? 'Paused' : 'Offline'}
            </span>
          </div>
        </div>

        {/* Right: EQ & Click-to-Open Volume Controls (Desktop) */}
        <div className="hidden md:flex md:col-span-4 items-center justify-end gap-2.5">
          {isTunedIn && latencyMs > 0 && (
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 hidden lg:inline">
              {latencyMs} ms sync
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              setShowVolumePopover(false);
              setShowEqPopover((v) => !v);
            }}
            aria-label="Toggle tone equalizer"
            aria-expanded={showEqPopover}
            className={`p-2 rounded-lg transition-colors ${
              showEqPopover
                ? 'text-amber-500 bg-amber-500/10'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowEqPopover(false);
              setShowVolumePopover((v) => !v);
            }}
            aria-label="Open volume controls"
            aria-expanded={showVolumePopover}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs tabular-nums transition-colors ${
              showVolumePopover
                ? 'border-amber-500 text-amber-500 bg-amber-500/10'
                : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
            }`}
          >
            {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span>{muted || volume === 0 ? 'Muted' : `${volumePercent}%`}</span>
          </button>
        </div>
      </div>

      {/* Centered Footer Credit & Shield Icon Admin Login */}
      <div className="border-t border-zinc-200/70 dark:border-zinc-800/70 bg-zinc-50/90 dark:bg-zinc-950/95">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-7 relative flex items-center justify-center text-[11px] text-zinc-500 dark:text-zinc-400">
          <span className="text-center truncate px-10">developed by Shepherd Zisper Phiri</span>
          <button
            type="button"
            onClick={onOpenAdmin}
            aria-label="Broadcaster Studio Login"
            title="Broadcaster Studio"
            className="absolute right-4 sm:right-6 p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors"
          >
            <Shield className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
