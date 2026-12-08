import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { WifiOff } from 'lucide-react';
import { ListenerAudioEngine, type EqSettings } from './audio/ListenerAudioEngine';
import { AdminStudioView } from './components/AdminStudioView';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { LiveListenerView } from './components/LiveListenerView';
import { SpotifyStickyPlayer } from './components/SpotifyStickyPlayer';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useRadioSocket } from './hooks/useRadioSocket';
import { useTheme } from './hooks/useTheme';

type AppMode = 'listener' | 'admin';

function resolveInitialMode(): AppMode {
  if (typeof window === 'undefined') return 'listener';
  const p = window.location.pathname.toLowerCase();
  if (p.startsWith('/admin') || p.startsWith('/studio')) return 'admin';
  return 'listener';
}

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const isOnline = useOnlineStatus();

  const [mode, setMode] = useState<AppMode>(resolveInitialMode);
  const [mobileView, setMobileView] = useState<'stage' | 'lineup' | 'chat'>('stage');
  // Bearer token held strictly in React memory (never persisted in localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);

  // Listener audio playback state
  const listenerEngineRef = useRef<ListenerAudioEngine | null>(null);
  const [isTunedIn, setIsTunedIn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [eq, setEq] = useState<EqSettings>({ bassDb: 0, midDb: 0, trebleDb: 0 });
  const [measuredLatencyMs, setMeasuredLatencyMs] = useState(0);

  const navigateMode = useCallback((next: AppMode) => {
    setMode(next);
    const targetPath = next === 'admin' ? '/studio' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setMode(resolveInitialMode());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const getListenerEngine = useCallback(() => {
    if (!listenerEngineRef.current) {
      listenerEngineRef.current = new ListenerAudioEngine();
    }
    return listenerEngineRef.current;
  }, []);

  const handlePcmFrame = useCallback((buffer: ArrayBuffer) => {
    listenerEngineRef.current?.handlePcmFrame(buffer);
  }, []);

  const getLatency = useCallback(() => {
    return listenerEngineRef.current?.getMeasuredLatencyMs() || 0;
  }, []);

  const {
    station,
    setStation,
    broadcast,
    programs,
    setPrograms,
    chat,
    listenerCount,
    wsConnected,
    serverOffsetMs,
    networkRttMs,
    sendBinary,
    sendChatMessage,
    pinChatMessage,
    deleteChatMessage,
    startBroadcast,
    updateBroadcast,
    syncMediaBroadcast,
    stopBroadcast,
  } = useRadioSocket({
    adminToken,
    onAuthRejected: () => setAdminToken(null),
    onPcmFrame: handlePcmFrame,
    getMeasuredLatencyMs: getLatency,
  });

  const isAdminPlaying =
    broadcast.status === 'live' &&
    (broadcast.mode !== 'media' || broadcast.isMediaPlaying);

  useEffect(() => {
    if (broadcast.status !== 'live' && isTunedIn) {
      listenerEngineRef.current?.tuneOut();
      setIsTunedIn(false);
    }
  }, [broadcast.status, isTunedIn]);

  useEffect(() => {
    if (isTunedIn) {
      getListenerEngine()
        .syncBroadcast(broadcast, serverOffsetMs)
        .catch(() => {});
    }
  }, [isTunedIn, broadcast, serverOffsetMs, getListenerEngine]);

  useEffect(() => {
    if (!isTunedIn) {
      setMeasuredLatencyMs(0);
      return;
    }
    const id = window.setInterval(() => {
      setMeasuredLatencyMs(getListenerEngine().getMeasuredLatencyMs());
    }, 1000);
    return () => clearInterval(id);
  }, [isTunedIn, getListenerEngine]);

  useEffect(() => {
    return () => {
      listenerEngineRef.current?.dispose();
      listenerEngineRef.current = null;
    };
  }, []);

  const handleToggleTune = async () => {
    const engine = getListenerEngine();
    if (isTunedIn) {
      engine.tuneOut();
      setIsTunedIn(false);
      return;
    }
    if (!isAdminPlaying) {
      return;
    }
    await engine.tuneIn(broadcast, serverOffsetMs);
    setIsTunedIn(true);
  };

  const handleVolumeChange = (v: number) => {
    setVolume(v);
    if (muted && v > 0) {
      setMuted(false);
      getListenerEngine().setMuted(false);
    }
    getListenerEngine().setVolume(v);
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    getListenerEngine().setMuted(next);
  };

  const handleEqChange = (next: EqSettings) => {
    setEq(next);
    getListenerEngine().setEq(next);
  };

  const getFrequencyData = useCallback(() => {
    return listenerEngineRef.current?.getFrequencyData() || new Uint8Array(0);
  }, []);

  return (
    <div
      className={
        mode === 'listener'
          ? 'h-dvh flex flex-col overflow-hidden bg-zinc-50 text-zinc-950 dark:bg-zinc-950 dark:text-zinc-100'
          : 'min-h-screen flex flex-col bg-zinc-50 text-zinc-950 dark:bg-zinc-950 dark:text-zinc-100'
      }
    >
      {mode === 'listener' && (
        <Header
          station={station}
          isLive={isAdminPlaying}
          listenerCount={listenerCount}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
      )}

      {!isOnline && (
        <div className="shrink-0 bg-amber-500/15 border-b border-amber-500/30 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-center gap-2">
          <WifiOff className="w-3.5 h-3.5" />
          <span>Offline Mode — Cached station info remains available.</span>
        </div>
      )}

      <main className={mode === 'listener' ? 'flex-1 min-h-0 overflow-hidden flex flex-col' : 'flex-1'}>
        <AnimatePresence mode="wait">
          <motion.div
            key={mode}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className={mode === 'listener' ? 'flex-1 min-h-0 flex flex-col' : ''}
          >
            {mode === 'listener' ? (
              <LiveListenerView
                station={station}
                broadcast={broadcast}
                programs={programs}
                chat={chat}
                listenerCount={listenerCount}
                wsConnected={wsConnected}
                networkRttMs={networkRttMs}
                serverOffsetMs={serverOffsetMs}
                isAdminPlaying={isAdminPlaying}
                isTunedIn={isTunedIn}
                mobileView={mobileView}
                onMobileViewChange={setMobileView}
                getFrequencyData={getFrequencyData}
                onToggleTune={handleToggleTune}
                onSendChat={sendChatMessage}
              />
            ) : (
              <AdminStudioView
                token={adminToken}
                onTokenChange={setAdminToken}
                station={station}
                broadcast={broadcast}
                programs={programs}
                chat={chat}
                listenerCount={listenerCount}
                sendBinary={sendBinary}
                startBroadcast={startBroadcast}
                updateBroadcast={updateBroadcast}
                syncMediaBroadcast={syncMediaBroadcast}
                stopBroadcast={stopBroadcast}
                onPinChat={pinChatMessage}
                onDeleteChat={deleteChatMessage}
                onSendHostChat={(text) => sendChatMessage('Studio Host', text)}
                onStationUpdated={setStation}
                onProgramsUpdated={setPrograms}
                onOpenListener={() => navigateMode('listener')}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {mode === 'listener' ? (
        <SpotifyStickyPlayer
          station={station}
          broadcast={broadcast}
          isAdminPlaying={isAdminPlaying}
          isTunedIn={isTunedIn}
          muted={muted}
          volume={volume}
          eq={eq}
          latencyMs={measuredLatencyMs}
          serverOffsetMs={serverOffsetMs}
          onToggleTune={handleToggleTune}
          onToggleMute={handleToggleMute}
          onVolumeChange={handleVolumeChange}
          onEqChange={handleEqChange}
          onOpenAdmin={() => navigateMode('admin')}
        />
      ) : (
        <Footer
          stationName={station.name}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
      )}
    </div>
  );
}
