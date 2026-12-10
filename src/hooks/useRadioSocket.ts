import { useCallback, useEffect, useRef, useState } from 'react';
import { getLocalCache, setLocalCache } from '../lib/cache';
import type {
  BroadcastMode,
  BroadcastState,
  ChatMessage,
  ProgramItem,
  StationProfile,
} from '../types/radio';

function detectDeviceType(): 'Desktop' | 'Mobile' | 'Tablet' {
  if (typeof navigator === 'undefined') return 'Desktop';
  const ua = navigator.userAgent;
  if (/iPad|Tablet|PlayBook/i.test(ua)) return 'Tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'Mobile';
  return 'Desktop';
}

function detectBrowser(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent;
  if (ua.includes('Firefox')) return 'Firefox';
  if (ua.includes('Edg')) return 'Edge';
  if (ua.includes('Chrome')) return 'Chrome';
  if (ua.includes('Safari')) return 'Safari';
  return 'Browser';
}

const DEFAULT_STATION: StationProfile = {
  name: '141 vybz',
  tagline: 'Live Broadcast & Studio',
  description: 'Real-time voice, prayer, music, and curated programming synced live from the studio.',
  frequencyLabel: '141.0 DIGITAL',
  logoUrl: null,
  updatedAt: 0,
};

const DEFAULT_BROADCAST: BroadcastState = {
  status: 'offline',
  mode: 'idle',
  title: 'Offline',
  host: '141 vybz Studio',
  category: 'General',
  programId: null,
  mediaId: null,
  mediaUrl: null,
  mediaTitle: null,
  startedAt: null,
  mediaOffsetSec: 0,
  mediaUpdatedAt: null,
  isMediaPlaying: false,
  sampleRate: 24000,
  channels: 1,
  bitrateKbps: 0,
};

export interface RadioSocketOptions {
  adminToken: string | null;
  onAuthRejected?: () => void;
  onPcmFrame?: (buffer: ArrayBuffer) => void;
  getMeasuredLatencyMs?: () => number;
}

function normalizeBroadcast(b: BroadcastState | undefined | null): BroadcastState {
  if (!b) return DEFAULT_BROADCAST;
  if (b.status !== 'live' && b.title === 'Studio Standby') {
    return { ...b, title: 'Offline' };
  }
  return b;
}

export function useRadioSocket({ adminToken, onAuthRejected, onPcmFrame, getMeasuredLatencyMs }: RadioSocketOptions) {
  const [station, setStation] = useState<StationProfile>(
    () => getLocalCache<{ station: StationProfile }>('station')?.data?.station || DEFAULT_STATION
  );
  const [broadcast, setBroadcast] = useState<BroadcastState>(() =>
    normalizeBroadcast(getLocalCache<{ broadcast: BroadcastState }>('station')?.data?.broadcast)
  );
  const [programs, setPrograms] = useState<ProgramItem[]>(
    () => getLocalCache<{ programs: ProgramItem[] }>('programs')?.data?.programs || []
  );
  const [chat, setChat] = useState<ChatMessage[]>(
    () => getLocalCache<{ messages: ChatMessage[] }>('chat')?.data?.messages || []
  );
  const [listenerCount, setListenerCount] = useState<number>(0);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [networkRttMs, setNetworkRttMs] = useState<number>(0);

  const wsRef = useRef<WebSocket | null>(null);
  const onPcmRef = useRef(onPcmFrame);
  onPcmRef.current = onPcmFrame;
  const getLatencyRef = useRef(getMeasuredLatencyMs);
  getLatencyRef.current = getMeasuredLatencyMs;
  const adminTokenRef = useRef(adminToken);
  adminTokenRef.current = adminToken;
  const onAuthRejectedRef = useRef(onAuthRejected);
  onAuthRejectedRef.current = onAuthRejected;

  const sendJson = useCallback((type: string, payload: Record<string, unknown> = {}) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, payload }));
    }
  }, []);

  const sendBinary = useCallback((buffer: ArrayBuffer) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1024 * 1024) {
      ws.send(buffer);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let telemetryTimer: number | null = null;
    let backoff = 1000;

    const connect = () => {
      if (disposed) return;
      const customWsUrl = (import.meta.env.VITE_WS_URL || '').trim().replace(/\/+$/, '');
      const customApiUrl = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
      let wsUrl: string;
      if (customWsUrl) {
        wsUrl = customWsUrl.endsWith('/ws') ? customWsUrl : `${customWsUrl}/ws`;
      } else if (customApiUrl) {
        wsUrl = `${customApiUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')}/ws`;
      } else {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl = `${protocol}//${window.location.host}/ws`;
      }
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        backoff = 1000;
        setWsConnected(true);

        // Register listener telemetry
        ws.send(
          JSON.stringify({
            type: 'hello',
            payload: {
              role: 'listener',
              deviceType: detectDeviceType(),
              browser: detectBrowser(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
              language: navigator.language || 'en',
            },
          })
        );

        if (adminTokenRef.current) {
          ws.send(
            JSON.stringify({
              type: 'hello',
              payload: { role: 'broadcaster', token: adminTokenRef.current },
            })
          );
        }

        // Initial clock sync ping
        ws.send(JSON.stringify({ type: 'clock:ping', payload: { clientTime: Date.now() } }));

        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'clock:ping', payload: { clientTime: Date.now() } }));
          }
        }, 12000);

        telemetryTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN && getLatencyRef.current) {
            const lat = getLatencyRef.current();
            if (lat > 0) {
              ws.send(JSON.stringify({ type: 'telemetry:report', payload: { latencyMs: lat } }));
            }
          }
        }, 10000);
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          onPcmRef.current?.(event.data);
          return;
        }
        if (typeof event.data !== 'string') return;

        let msg: { type?: string; payload?: unknown };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        const p = msg.payload as Record<string, unknown>;
        switch (msg.type) {
          case 'clock:pong': {
            const clientTime = Number(p.clientTime || 0);
            const serverTime = Number(p.serverTime || 0);
            const now = Date.now();
            const rtt = Math.max(0, now - clientTime);
            setNetworkRttMs(rtt);
            setServerOffsetMs(serverTime - (clientTime + rtt / 2));
            break;
          }

          case 'sync:state': {
            const nextStation = p.station as StationProfile;
            const nextBroadcast = p.broadcast ? normalizeBroadcast(p.broadcast as BroadcastState) : undefined;
            const nextPrograms = p.programs as ProgramItem[];
            const nextChat = p.chat as ChatMessage[];

            if (nextStation) setStation(nextStation);
            if (nextBroadcast) setBroadcast(nextBroadcast);
            if (Array.isArray(nextPrograms)) {
              setPrograms(nextPrograms);
              setLocalCache('programs', { programs: nextPrograms });
            }
            if (Array.isArray(nextChat)) {
              setChat(nextChat);
              setLocalCache('chat', { messages: nextChat });
            }
            if (typeof p.listenerCount === 'number') setListenerCount(p.listenerCount);
            if (nextStation && nextBroadcast) {
              setLocalCache('station', { station: nextStation, broadcast: nextBroadcast });
            }
            break;
          }

          case 'session:assigned': {
            if (typeof p.sessionId === 'string') setSessionId(p.sessionId);
            break;
          }

          case 'presence:update': {
            if (typeof p.listenerCount === 'number') setListenerCount(p.listenerCount);
            break;
          }

          case 'station:updated': {
            const next = msg.payload as StationProfile;
            setStation(next);
            break;
          }

          case 'broadcast:state': {
            const nextBroadcast = p.broadcast ? normalizeBroadcast(p.broadcast as BroadcastState) : undefined;
            if (nextBroadcast) setBroadcast(nextBroadcast);
            if (Array.isArray(p.programs)) {
              setPrograms(p.programs as ProgramItem[]);
              setLocalCache('programs', { programs: p.programs });
            }
            break;
          }

          case 'programs:updated': {
            const list = msg.payload as ProgramItem[];
            if (Array.isArray(list)) {
              setPrograms(list);
              setLocalCache('programs', { programs: list });
            }
            break;
          }

          case 'chat:message': {
            const incoming = msg.payload as ChatMessage;
            if (!incoming?.id) break;
            setChat((prev) => {
              if (prev.some((c) => c.id === incoming.id)) return prev;
              const next = [...prev, incoming].slice(-120);
              setLocalCache('chat', { messages: next });
              return next;
            });
            break;
          }

          case 'chat:sync': {
            const list = msg.payload as ChatMessage[];
            if (Array.isArray(list)) {
              setChat(list);
              setLocalCache('chat', { messages: list });
            }
            break;
          }

          case 'auth:rejected': {
            if (adminTokenRef.current) {
              onAuthRejectedRef.current?.();
            }
            break;
          }
        }
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (telemetryTimer) clearInterval(telemetryTimer);
        setWsConnected(false);
        wsRef.current = null;
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, backoff);
          backoff = Math.min(8000, backoff * 1.5);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (telemetryTimer) clearInterval(telemetryTimer);
      wsRef.current?.close();
    };
  }, []);

  // Re-authenticate socket when admin logs in
  useEffect(() => {
    if (adminToken && wsConnected) {
      sendJson('hello', { role: 'broadcaster', token: adminToken });
    }
  }, [adminToken, wsConnected, sendJson]);

  const sendChatMessage = useCallback(
    (sender: string, text: string) => {
      const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
      sendJson('chat:send', { id, sender, text });
    },
    [sendJson]
  );

  const pinChatMessage = useCallback(
    (id: string) => {
      sendJson('chat:pin', { id });
    },
    [sendJson]
  );

  const deleteChatMessage = useCallback(
    (id: string) => {
      sendJson('chat:delete', { id });
    },
    [sendJson]
  );

  const startBroadcast = useCallback(
    (params: {
      mode: BroadcastMode;
      title: string;
      host: string;
      category: string;
      programId?: string | null;
      mediaTitle?: string | null;
      isMediaPlaying?: boolean;
      sampleRate?: number;
    }) => {
      sendJson('broadcast:start', params);
    },
    [sendJson]
  );

  const updateBroadcast = useCallback(
    (
      params: Partial<{
        title: string;
        host: string;
        category: string;
        programId: string | null;
        mediaTitle: string | null;
        mode: BroadcastMode;
        sampleRate: number;
      }>
    ) => {
      sendJson('broadcast:update', params);
    },
    [sendJson]
  );

  const syncMediaBroadcast = useCallback(
    (params: { mediaTitle?: string | null; isMediaPlaying?: boolean }) => {
      sendJson('media:sync', params);
    },
    [sendJson]
  );

  const stopBroadcast = useCallback(() => {
    sendJson('broadcast:stop', {});
  }, [sendJson]);

  return {
    station,
    setStation,
    broadcast,
    programs,
    setPrograms,
    chat,
    listenerCount,
    sessionId,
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
  };
}
