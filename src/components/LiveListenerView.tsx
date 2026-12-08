import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  Send,
  Pin,
  Users,
  Radio,
  Calendar,
  MessageSquare,
} from 'lucide-react';
import type {
  BroadcastState,
  ChatMessage,
  ProgramItem,
  StationProfile,
} from '../types/radio';
import { AudioSpectrum } from './AudioSpectrum';
import { StationLogoMark } from './Header';

interface LiveListenerViewProps {
  station: StationProfile;
  broadcast: BroadcastState;
  programs: ProgramItem[];
  chat: ChatMessage[];
  listenerCount: number;
  wsConnected: boolean;
  networkRttMs: number;
  serverOffsetMs: number;
  isAdminPlaying: boolean;
  isTunedIn: boolean;
  mobileView: 'stage' | 'lineup' | 'chat';
  onMobileViewChange: (v: 'stage' | 'lineup' | 'chat') => void;
  getFrequencyData: () => Uint8Array;
  onToggleTune: () => void;
  onSendChat: (sender: string, text: string) => void;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

function formatScheduleDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const LiveListenerView: React.FC<LiveListenerViewProps> = ({
  station,
  broadcast,
  programs,
  chat,
  listenerCount,
  wsConnected,
  networkRttMs,
  serverOffsetMs,
  isAdminPlaying,
  isTunedIn,
  mobileView,
  onMobileViewChange,
  getFrequencyData,
  onToggleTune,
  onSendChat,
}) => {
  const [desktopNav, setDesktopNav] = useState<'station' | 'lineup'>('station');
  const [showDesktopChat, setShowDesktopChat] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);

  const [nickname, setNickname] = useState(() => {
    try {
      return localStorage.getItem('141vybz_chat_name') || '';
    } catch {
      return '';
    }
  });
  const [messageText, setMessageText] = useState('');
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const isLive = broadcast.status === 'live';
  const pinnedMessage = chat.find((m) => m.pinned);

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
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chat.length, mobileView]);

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanText = messageText.trim();
    if (!cleanText) return;
    const sender = nickname.trim() || 'Listener';
    try {
      if (nickname.trim()) localStorage.setItem('141vybz_chat_name', nickname.trim());
    } catch {
      // ignore
    }
    onSendChat(sender, cleanText);
    setMessageText('');
  };

  const renderChatColumn = () => (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            Live Chat
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {listenerCount} listening now
          </p>
        </div>
        <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
          {chat.length}
        </span>
      </div>

      {pinnedMessage && (
        <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-zinc-800 bg-amber-500/10 text-xs shrink-0">
          <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium mb-0.5">
            <Pin className="w-3 h-3" />
            <span>Pinned by {pinnedMessage.sender}</span>
          </div>
          <p className="text-zinc-800 dark:text-zinc-200 line-clamp-2">{pinnedMessage.text}</p>
        </div>
      )}

      <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
        {chat.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-6 px-3">
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Chat is quiet right now
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-xs">
              Send a message or prayer request while listening to {station.name}.
            </p>
          </div>
        ) : (
          chat.map((msg) => (
            <div key={msg.id} className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={`font-semibold ${
                    msg.role === 'host'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  {msg.sender}
                </span>
                {msg.role === 'host' && (
                  <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                    Host
                  </span>
                )}
                <span aria-hidden="true" className="text-zinc-400">
                  ·
                </span>
                <span className="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                  {formatTime(msg.timestamp)}
                </span>
              </div>
              <p className="text-sm text-zinc-700 dark:text-zinc-300 break-words leading-snug">
                {msg.text}
              </p>
            </div>
          ))
        )}
      </div>

      <form
        onSubmit={handleChatSubmit}
        className="p-3 border-t border-zinc-200 dark:border-zinc-800/80 space-y-2 bg-zinc-50/70 dark:bg-zinc-950/60 shrink-0"
      >
        <input
          type="text"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          placeholder="Your name (optional)"
          maxLength={40}
          className="w-full px-3 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-amber-500"
        />
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={messageText}
            onChange={(e) => setMessageText(e.target.value)}
            placeholder="Write a message..."
            maxLength={500}
            className="flex-1 px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-amber-500"
          />
          <button
            type="submit"
            disabled={!messageText.trim()}
            aria-label="Send chat message"
            className="px-3.5 py-2 rounded-lg bg-amber-500 text-zinc-950 font-semibold text-sm hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );

  const renderLineupList = () => (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-zinc-950 dark:text-zinc-50">
            Scheduled Programs
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Program guide only · Studio broadcasts live on schedule
          </p>
        </div>
        <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
          {programs.length} scheduled
        </span>
      </div>

      {programs.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-5 text-sm text-zinc-500 dark:text-zinc-400">
          {station.description}
        </div>
      ) : (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80 border-t border-b border-zinc-200 dark:border-zinc-800/80 select-none">
          {programs.map((prog, index) => {
            const progLive = prog.status === 'live' && isAdminPlaying;
            return (
              <div
                key={prog.id}
                className="py-3 px-2 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-5 text-right tabular-nums text-xs text-zinc-400 shrink-0">
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-medium truncate ${
                        progLive ? 'text-amber-500' : 'text-zinc-950 dark:text-zinc-100'
                      }`}
                    >
                      {prog.title}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      {prog.host} · {prog.category}
                    </p>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <p className="text-xs tabular-nums text-zinc-700 dark:text-zinc-300">
                    {prog.scheduledDate ? `${formatScheduleDate(prog.scheduledDate)} · ` : ''}
                    {prog.dayOfWeek} · {prog.startTime}
                  </p>
                  <p
                    className={`text-[11px] tabular-nums ${
                      progLive
                        ? 'text-amber-500 font-semibold'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    {progLive ? `Live Now · ${formatClock(elapsedSec)}` : 'Scheduled'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto w-full h-full px-3 sm:px-6 py-2 sm:py-4 flex flex-col md:flex-row gap-3 sm:gap-4 overflow-hidden">
      {/* Mobile Compact Tab Bar (Zero Outer Page Scroll) */}
      <div className="md:hidden shrink-0">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => onMobileViewChange('stage')}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              mobileView === 'stage'
                ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                : 'text-zinc-600 dark:text-zinc-400'
            }`}
          >
            Now Playing
          </button>
          <button
            type="button"
            onClick={() => onMobileViewChange('lineup')}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              mobileView === 'lineup'
                ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                : 'text-zinc-600 dark:text-zinc-400'
            }`}
          >
            Lineup ({programs.length})
          </button>
          <button
            type="button"
            onClick={() => onMobileViewChange('chat')}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              mobileView === 'chat'
                ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                : 'text-zinc-600 dark:text-zinc-400'
            }`}
          >
            Chat ({chat.length})
          </button>
        </div>
      </div>

      {/* Left Sidebar (Desktop Spotify Rail) */}
      <aside
        aria-label="Station Navigation"
        className="hidden md:flex md:w-56 lg:w-60 shrink-0 flex-col justify-between rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/60 p-4"
      >
        <div className="space-y-5">
          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setDesktopNav('station')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                desktopNav === 'station'
                  ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              <Radio className={`w-4 h-4 ${isAdminPlaying ? 'text-amber-500' : ''}`} />
              <span>Live Now</span>
            </button>

            <button
              type="button"
              onClick={() => setDesktopNav('lineup')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                desktopNav === 'lineup'
                  ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              <Calendar className="w-4 h-4" />
              <span>Program Lineup</span>
            </button>

            <button
              type="button"
              onClick={() => setShowDesktopChat((v) => !v)}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                showDesktopChat
                  ? 'text-zinc-950 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              <span className="inline-flex items-center gap-3">
                <MessageSquare className="w-4 h-4" />
                <span>Live Chat</span>
              </span>
              <span className="text-xs tabular-nums text-zinc-500">{chat.length}</span>
            </button>
          </nav>
        </div>

        <div className="space-y-2 pt-4 border-t border-zinc-200 dark:border-zinc-800/80 text-xs text-zinc-500 dark:text-zinc-400">
          <p className="font-medium text-zinc-700 dark:text-zinc-300 truncate">{station.tagline}</p>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Users className="w-3.5 h-3.5" />
              {listenerCount} listening
            </span>
            {wsConnected && networkRttMs > 0 && (
              <span className="tabular-nums">{networkRttMs} ms</span>
            )}
          </div>
        </div>
      </aside>

      {/* Center Stage (Desktop & Mobile Now Playing / Lineup) */}
      <section
        aria-label="Station Stage"
        className={`${
          mobileView === 'stage' || mobileView === 'lineup' ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 min-h-0 flex-col rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/60 overflow-hidden`}
      >
        {/* Mobile Lineup View (internal scroll only if needed) */}
        {mobileView === 'lineup' && (
          <div className="md:hidden flex-1 min-h-0 overflow-y-auto p-4">
            {renderLineupList()}
          </div>
        )}

        {/* Mobile Now Playing View (fits cleanly without vertical scrolling!) */}
        <div
          className={`${
            mobileView === 'stage' ? 'flex md:hidden' : 'hidden'
          } flex-1 min-h-0 flex-col justify-between p-4 overflow-hidden bg-gradient-to-b from-amber-500/10 via-transparent to-transparent`}
        >
          <div className="flex items-center gap-3.5">
            <StationLogoMark
              logoUrl={station.logoUrl}
              logoFit={station.logoFit}
              name={station.name}
              size="xl"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                <span className={isAdminPlaying ? 'text-amber-500 font-semibold' : ''}>
                  {isAdminPlaying ? 'Live Now' : isLive ? 'Paused by Studio' : 'Offline'}
                </span>
                {isLive && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums text-zinc-700 dark:text-zinc-300">
                      {formatClock(elapsedSec)}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="truncate">{broadcast.category}</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 line-clamp-2 leading-tight">
                {broadcast.title}
              </h1>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 truncate">
                {broadcast.host} · {listenerCount} listening
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-950 p-3">
            <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 mb-2">
              <span>
                {isTunedIn
                  ? isAdminPlaying
                    ? `Live Now · ${formatClock(elapsedSec)}`
                    : 'Paused by Studio'
                  : isAdminPlaying
                  ? `Click Play · ${formatClock(elapsedSec)}`
                  : 'Waiting for Studio'}
              </span>
              <span className="truncate max-w-[140px]">{broadcast.mediaTitle || station.tagline}</span>
            </div>
            <AudioSpectrum
              getFrequencyData={getFrequencyData}
              active={isTunedIn && isAdminPlaying}
              height={64}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onToggleTune}
              disabled={!isAdminPlaying && !isTunedIn}
              className={`flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-full text-sm font-semibold transition-transform ${
                !isAdminPlaying && !isTunedIn
                  ? 'bg-zinc-200 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-500 cursor-not-allowed'
                  : isTunedIn
                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 active:scale-95'
                  : 'bg-amber-500 text-zinc-950 active:scale-95'
              }`}
            >
              {isTunedIn ? (
                <>
                  <Square className="w-4 h-4 fill-current" />
                  <span>Stop Listening</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  <span>{isAdminPlaying ? 'Play Live' : 'Waiting for Studio'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Desktop Scrollable Stage */}
        <div className="hidden md:flex flex-1 min-h-0 flex-col overflow-y-auto">
          {desktopNav === 'lineup' ? (
            <div className="p-6 lg:p-7">{renderLineupList()}</div>
          ) : (
            <>
              <div className="bg-gradient-to-b from-amber-500/15 via-zinc-100/50 to-transparent dark:from-amber-500/15 dark:via-zinc-900/40 dark:to-transparent p-6 lg:p-7">
                <div className="flex items-end gap-5">
                  <StationLogoMark
                    logoUrl={station.logoUrl}
                    logoFit={station.logoFit}
                    name={station.name}
                    size="xl"
                  />

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                      {isAdminPlaying ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-500 font-semibold">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                          Live Now
                        </span>
                      ) : isLive ? (
                        <span className="text-zinc-500 dark:text-zinc-400">Paused by Studio</span>
                      ) : (
                        <span className="text-zinc-500 dark:text-zinc-400">Offline</span>
                      )}
                      {isLive && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums font-medium text-zinc-800 dark:text-zinc-200">
                            {formatClock(elapsedSec)} elapsed
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{broadcast.category}</span>
                    </div>

                    <h1 className="text-3xl lg:text-4xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 [text-wrap:balance]">
                      {broadcast.title}
                    </h1>

                    <p className="text-sm text-zinc-600 dark:text-zinc-300">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">{broadcast.host}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{station.name}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums">{listenerCount} listening</span>
                    </p>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={onToggleTune}
                    disabled={!isAdminPlaying && !isTunedIn}
                    className={`inline-flex items-center gap-2.5 px-6 py-3 rounded-full text-sm font-semibold transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                      !isAdminPlaying && !isTunedIn
                        ? 'bg-zinc-200 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-500 cursor-not-allowed'
                        : isTunedIn
                        ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950 hover:scale-[1.02] active:scale-95'
                        : 'bg-amber-500 text-zinc-950 hover:bg-amber-400 hover:scale-[1.02] active:scale-95'
                    }`}
                  >
                    {isTunedIn ? (
                      <>
                        <Square className="w-4 h-4 fill-current" />
                        <span>Stop Listening</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4 fill-current" />
                        <span>{isAdminPlaying ? 'Play Live' : 'Waiting for Studio'}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="px-6 lg:px-7 pb-6 space-y-6">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-950 p-4">
                  <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 mb-2">
                    <span>
                      {isTunedIn
                        ? isAdminPlaying
                          ? `Live Now · ${formatClock(elapsedSec)}`
                          : 'Paused by Studio'
                        : isAdminPlaying
                        ? `Click Play Live to Listen · ${formatClock(elapsedSec)}`
                        : 'Waiting for Studio Broadcast'}
                    </span>
                    <span>{broadcast.mediaTitle || station.tagline}</span>
                  </div>
                  <AudioSpectrum
                    getFrequencyData={getFrequencyData}
                    active={isTunedIn && isAdminPlaying}
                    height={68}
                  />
                </div>

                {renderLineupList()}
              </div>
            </>
          )}
        </div>
      </section>

      {/* Right Chat Panel (Spotify Activity Sidebar on Desktop, Tab on Mobile) */}
      {(showDesktopChat || mobileView === 'chat') && (
        <aside
          aria-label="Live Listener Chat"
          className={`${
            mobileView === 'chat' ? 'flex flex-1 min-h-0' : 'hidden'
          } ${
            showDesktopChat ? 'md:flex' : 'md:hidden'
          } md:w-72 lg:w-80 shrink-0 flex-col rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/60 overflow-hidden`}
        >
          {renderChatColumn()}
        </aside>
      )}
    </div>
  );
};
