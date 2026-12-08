import crypto from 'crypto';
import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyAdminToken } from './auth.ts';
import { store } from './store.ts';
import type {
  BroadcastMode,
  BroadcastSessionRecord,
  ChatMessage,
  ListenerSessionRecord,
} from '../src/types/radio.ts';

interface ClientMeta {
  id: string;
  sessionId: string | null;
  isBroadcaster: boolean;
  isAuthenticatedAdmin: boolean;
}

const clients = new Map<WebSocket, ClientMeta>();
let activeBroadcastRecordId: string | null = null;
let metricsTimer: NodeJS.Timeout | null = null;

function safeString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sendJson(ws: WebSocket, type: string, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, payload }));
  }
}

export function broadcastEvent(type: string, payload: unknown): void {
  const msg = JSON.stringify({ type, payload });
  for (const [ws] of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

export function getConcurrentListenerCount(): number {
  let count = 0;
  for (const [ws, meta] of clients) {
    if (ws.readyState === WebSocket.OPEN && !meta.isBroadcaster) {
      count += 1;
    }
  }
  return count;
}

function broadcastPresence(): void {
  broadcastEvent('presence:update', {
    listenerCount: getConcurrentListenerCount(),
    serverTime: Date.now(),
  });
}

function finalizeActiveBroadcastRecord(): void {
  if (!activeBroadcastRecordId) return;
  const rec = store.state.broadcastHistory.find((b) => b.id === activeBroadcastRecordId);
  if (rec && !rec.endedAt) {
    rec.endedAt = Date.now();
    store.saveSoon();
  }
  activeBroadcastRecordId = null;
}

function startOrUpdateBroadcastRecord(title: string, host: string, mode: BroadcastMode): void {
  const now = Date.now();
  const listeners = getConcurrentListenerCount();
  if (activeBroadcastRecordId) {
    const existing = store.state.broadcastHistory.find((b) => b.id === activeBroadcastRecordId);
    if (existing && !existing.endedAt) {
      existing.title = title;
      existing.host = host;
      existing.mode = mode;
      existing.peakListeners = Math.max(existing.peakListeners, listeners);
      store.saveSoon();
      return;
    }
  }
  const record: BroadcastSessionRecord = {
    id: crypto.randomUUID(),
    title,
    host,
    mode,
    startedAt: now,
    endedAt: null,
    peakListeners: listeners,
    avgLatencyMs: 0,
  };
  activeBroadcastRecordId = record.id;
  store.state.broadcastHistory.unshift(record);
  if (store.state.broadcastHistory.length > 100) {
    store.state.broadcastHistory = store.state.broadcastHistory.slice(0, 100);
  }
  store.saveSoon();
}

function recordMetricSample(): void {
  const concurrent = getConcurrentListenerCount();
  if (concurrent === 0 && store.state.broadcast.status !== 'live') {
    return;
  }
  const activeSessions = store.state.sessions.filter((s) => s.disconnectedAt === null);
  const latencies = activeSessions.map((s) => s.latencyMsAvg).filter((n) => n > 0);
  const avgLatencyMs = latencies.length > 0
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : 0;

  store.state.performanceSeries.push({
    timestamp: Date.now(),
    concurrentListeners: concurrent,
    avgLatencyMs,
    bitrateKbps: store.state.broadcast.status === 'live' ? store.state.broadcast.bitrateKbps : 0,
  });
  if (store.state.performanceSeries.length > 120) {
    store.state.performanceSeries = store.state.performanceSeries.slice(-120);
  }

  if (activeBroadcastRecordId) {
    const rec = store.state.broadcastHistory.find((b) => b.id === activeBroadcastRecordId);
    if (rec && !rec.endedAt) {
      rec.peakListeners = Math.max(rec.peakListeners, concurrent);
      if (avgLatencyMs > 0) rec.avgLatencyMs = avgLatencyMs;
    }
  }
  store.saveSoon();
}

export function initRealtimeServer(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  if (!metricsTimer) {
    metricsTimer = setInterval(recordMetricSample, 15000);
  }

  wss.on('connection', (ws) => {
    const clientId = crypto.randomUUID();
    clients.set(ws, {
      id: clientId,
      sessionId: null,
      isBroadcaster: false,
      isAuthenticatedAdmin: false,
    });

    // Send initial authoritative state immediately
    sendJson(ws, 'sync:state', {
      station: store.state.station,
      broadcast: store.state.broadcast,
      programs: store.state.programs,
      chat: store.state.chat.slice(-100),
      listenerCount: getConcurrentListenerCount(),
      serverTime: Date.now(),
    });

    ws.on('message', (data, isBinary) => {
      const meta = clients.get(ws);
      if (!meta) return;

      // Binary live audio stream relay: only authenticated broadcaster sockets may push audio
      if (isBinary) {
        if (!meta.isAuthenticatedAdmin || !meta.isBroadcaster) {
          return;
        }
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        for (const [peer, peerMeta] of clients) {
          if (peer !== ws && !peerMeta.isBroadcaster && peer.readyState === WebSocket.OPEN) {
            peer.send(buf, { binary: true });
          }
        }
        return;
      }

      let parsed: { type?: string; payload?: Record<string, unknown> };
      try {
        parsed = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      const type = parsed.type;
      const payload = parsed.payload || {};

      switch (type) {
        case 'clock:ping': {
          sendJson(ws, 'clock:pong', {
            clientTime: typeof payload.clientTime === 'number' ? payload.clientTime : Date.now(),
            serverTime: Date.now(),
          });
          break;
        }

        case 'hello': {
          const role = payload.role === 'broadcaster' ? 'broadcaster' : 'listener';
          if (role === 'broadcaster') {
            const token = typeof payload.token === 'string' ? payload.token : null;
            const verified = verifyAdminToken(token);
            if (verified) {
              meta.isBroadcaster = true;
              meta.isAuthenticatedAdmin = true;
              sendJson(ws, 'auth:confirmed', { role: 'broadcaster' });
            } else {
              sendJson(ws, 'auth:rejected', { error: 'Invalid admin session token' });
            }
            broadcastPresence();
            break;
          }

          // Listener session registration
          if (!meta.sessionId) {
            const sessionId = crypto.randomUUID();
            meta.sessionId = sessionId;
            const deviceRaw = safeString(payload.deviceType, 20);
            const deviceType: ListenerSessionRecord['deviceType'] =
              deviceRaw === 'Mobile' || deviceRaw === 'Tablet' || deviceRaw === 'Desktop'
                ? deviceRaw
                : 'Unknown';

            const session: ListenerSessionRecord = {
              id: sessionId,
              connectedAt: Date.now(),
              disconnectedAt: null,
              durationSec: 0,
              deviceType,
              browser: safeString(payload.browser, 40) || 'Browser',
              timezone: safeString(payload.timezone, 80) || 'UTC',
              language: safeString(payload.language, 24) || 'en',
              regionLabel: safeString(payload.regionLabel, 80) || null,
              ageGroup: safeString(payload.ageGroup, 32) || null,
              listeningContext: safeString(payload.listeningContext, 48) || null,
              latencyMsAvg: 0,
              latencySamples: 0,
            };
            store.state.sessions.push(session);
            if (store.state.sessions.length > 1000) {
              store.state.sessions = store.state.sessions.slice(-1000);
            }
            store.saveSoon();
            sendJson(ws, 'session:assigned', { sessionId });
          }
          broadcastPresence();
          break;
        }

        case 'telemetry:report': {
          if (!meta.sessionId) break;
          const latencyMs = typeof payload.latencyMs === 'number' && payload.latencyMs >= 0 && payload.latencyMs < 10000
            ? payload.latencyMs
            : null;
          if (latencyMs !== null) {
            const session = store.state.sessions.find((s) => s.id === meta.sessionId);
            if (session) {
              const total = session.latencyMsAvg * session.latencySamples + latencyMs;
              session.latencySamples += 1;
              session.latencyMsAvg = Math.round(total / session.latencySamples);
              session.durationSec = Math.max(0, Math.round((Date.now() - session.connectedAt) / 1000));
              store.saveSoon();
            }
          }
          break;
        }

        case 'broadcast:start': {
          if (!meta.isAuthenticatedAdmin) break;
          const modeRaw = safeString(payload.mode, 16);
          const mode: BroadcastMode =
            modeRaw === 'mic' || modeRaw === 'media' || modeRaw === 'mixed' ? modeRaw : 'mixed';
          const title = safeString(payload.title, 120) || 'Live Studio Broadcast';
          const host = safeString(payload.host, 80) || '141 vybz Studio';
          const category = safeString(payload.category, 48) || 'Live';
          const programId = typeof payload.programId === 'string' ? payload.programId : null;
          const mediaTitle = safeString(payload.mediaTitle, 160) || null;
          const sampleRate = typeof payload.sampleRate === 'number' ? payload.sampleRate : 24000;
          const bitrateKbps = Math.round((sampleRate * 16) / 1000);

          const now = Date.now();
          store.state.broadcast = {
            status: 'live',
            mode,
            title,
            host,
            category,
            programId,
            mediaId: null,
            mediaUrl: null,
            mediaTitle,
            startedAt: now,
            mediaOffsetSec: 0,
            mediaUpdatedAt: now,
            isMediaPlaying: Boolean(payload.isMediaPlaying),
            sampleRate,
            channels: 1,
            bitrateKbps,
          };

          if (programId) {
            store.state.programs = store.state.programs.map((p) => ({
              ...p,
              status: p.id === programId ? 'live' : p.status === 'live' ? 'completed' : p.status,
            }));
          }

          startOrUpdateBroadcastRecord(title, host, mode);
          store.saveImmediate();
          broadcastEvent('broadcast:state', {
            broadcast: store.state.broadcast,
            programs: store.state.programs,
            serverTime: Date.now(),
          });
          break;
        }

        case 'broadcast:update': {
          if (!meta.isAuthenticatedAdmin) break;
          const b = store.state.broadcast;
          if (typeof payload.title === 'string' && payload.title.trim()) {
            b.title = safeString(payload.title, 120);
          }
          if (typeof payload.host === 'string' && payload.host.trim()) {
            b.host = safeString(payload.host, 80);
          }
          if (typeof payload.category === 'string' && payload.category.trim()) {
            b.category = safeString(payload.category, 48);
          }
          if (payload.mediaTitle !== undefined) {
            b.mediaTitle = typeof payload.mediaTitle === 'string' ? safeString(payload.mediaTitle, 160) || null : null;
          }
          if (payload.programId !== undefined) {
            const nextProgId = typeof payload.programId === 'string' && payload.programId ? payload.programId : null;
            b.programId = nextProgId;
            store.state.programs = store.state.programs.map((p) => ({
              ...p,
              status: nextProgId && p.id === nextProgId ? 'live' : p.status === 'live' ? 'completed' : p.status,
            }));
          }
          if (typeof payload.mode === 'string') {
            const m = payload.mode as BroadcastMode;
            if (m === 'mic' || m === 'media' || m === 'mixed') {
              b.mode = m;
            }
          }
          if (typeof payload.sampleRate === 'number') {
            b.sampleRate = payload.sampleRate;
            b.bitrateKbps = Math.round((payload.sampleRate * 16) / 1000);
          }
          if (b.status === 'live') {
            startOrUpdateBroadcastRecord(b.title, b.host, b.mode);
          }
          store.saveSoon();
          broadcastEvent('broadcast:state', {
            broadcast: store.state.broadcast,
            programs: store.state.programs,
            serverTime: Date.now(),
          });
          break;
        }

        case 'media:sync': {
          if (!meta.isAuthenticatedAdmin) break;
          const b = store.state.broadcast;
          const now = Date.now();
          if (payload.mediaTitle !== undefined) {
            b.mediaTitle = typeof payload.mediaTitle === 'string' ? safeString(payload.mediaTitle, 160) || null : null;
          }
          if (typeof payload.isMediaPlaying === 'boolean') {
            b.isMediaPlaying = payload.isMediaPlaying;
          }
          b.mediaUpdatedAt = now;
          store.saveSoon();
          broadcastEvent('broadcast:state', {
            broadcast: store.state.broadcast,
            programs: store.state.programs,
            serverTime: now,
          });
          break;
        }

        case 'broadcast:stop': {
          if (!meta.isAuthenticatedAdmin) break;
          store.state.broadcast = {
            ...store.state.broadcast,
            status: 'offline',
            mode: 'idle',
            title: 'Offline',
            programId: null,
            mediaId: null,
            mediaUrl: null,
            mediaTitle: null,
            startedAt: null,
            mediaOffsetSec: 0,
            mediaUpdatedAt: null,
            isMediaPlaying: false,
            bitrateKbps: 0,
          };
          store.state.programs = store.state.programs.map((p) =>
            p.status === 'live' ? { ...p, status: 'completed' } : p
          );
          finalizeActiveBroadcastRecord();
          store.saveImmediate();
          broadcastEvent('broadcast:state', {
            broadcast: store.state.broadcast,
            programs: store.state.programs,
            serverTime: Date.now(),
          });
          break;
        }

        case 'chat:send': {
          const text = safeString(payload.text, 500);
          const sender = safeString(payload.sender, 40) || (meta.isAuthenticatedAdmin ? 'Studio Host' : 'Listener');
          if (!text) break;

          const id = safeString(payload.id, 64) || crypto.randomUUID();
          // Idempotent check
          if (store.state.chat.some((c) => c.id === id)) break;

          const msg: ChatMessage = {
            id,
            sender,
            role: meta.isAuthenticatedAdmin ? 'host' : 'listener',
            text,
            timestamp: Date.now(),
            pinned: false,
          };
          store.state.chat.push(msg);
          if (store.state.chat.length > 200) {
            store.state.chat = store.state.chat.slice(-200);
          }
          store.saveSoon();
          broadcastEvent('chat:message', msg);
          break;
        }

        case 'chat:pin': {
          if (!meta.isAuthenticatedAdmin) break;
          const id = safeString(payload.id, 64);
          const target = store.state.chat.find((c) => c.id === id);
          if (target) {
            const nextPin = !target.pinned;
            store.state.chat.forEach((c) => {
              c.pinned = c.id === id ? nextPin : false;
            });
            store.saveSoon();
            broadcastEvent('chat:sync', store.state.chat.slice(-100));
          }
          break;
        }

        case 'chat:delete': {
          if (!meta.isAuthenticatedAdmin) break;
          const id = safeString(payload.id, 64);
          store.state.chat = store.state.chat.filter((c) => c.id !== id);
          store.saveSoon();
          broadcastEvent('chat:sync', store.state.chat.slice(-100));
          break;
        }
      }
    });

    ws.on('close', () => {
      const meta = clients.get(ws);
      if (meta?.sessionId) {
        const session = store.state.sessions.find((s) => s.id === meta.sessionId);
        if (session && session.disconnectedAt === null) {
          session.disconnectedAt = Date.now();
          session.durationSec = Math.max(0, Math.round((session.disconnectedAt - session.connectedAt) / 1000));
          store.saveSoon();
        }
      }
      // If the active live mic broadcaster disconnects unexpectedly, drop live mic safely
      if (meta?.isBroadcaster && (store.state.broadcast.mode === 'mic' || store.state.broadcast.mode === 'mixed')) {
        const hasOtherBroadcaster = Array.from(clients.entries()).some(
          ([peer, m]) => peer !== ws && m.isBroadcaster && peer.readyState === WebSocket.OPEN
        );
        if (!hasOtherBroadcaster && store.state.broadcast.status === 'live') {
          store.state.broadcast.status = 'offline';
          store.state.broadcast.mode = 'idle';
          store.state.broadcast.bitrateKbps = 0;
          store.state.broadcast.startedAt = null;
          finalizeActiveBroadcastRecord();
          store.saveImmediate();
          broadcastEvent('broadcast:state', {
            broadcast: store.state.broadcast,
            programs: store.state.programs,
            serverTime: Date.now(),
          });
        }
      }
      clients.delete(ws);
      broadcastPresence();
    });
  });
}
