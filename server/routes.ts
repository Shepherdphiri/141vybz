import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import {
  claimAdminPasscode,
  extractBearerToken,
  isEnvPasscodeConfigured,
  needsAdminSetup,
  requireAdminAuth,
  revokeAdminToken,
  signAdminToken,
  verifyAdminToken,
  verifyPasscode,
} from './auth.ts';
import { broadcastEvent, getConcurrentListenerCount } from './realtime.ts';
import { LOGOS_DIR, store } from './store.ts';
import type { AnalyticsSummary, MusicPlaylist, PlaylistTrackRef, ProgramItem } from '../src/types/radio.ts';

function safeString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

const ALLOWED_LOGO_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ico', '.svg']);

function sanitizeSvg(svgRaw: string): string {
  return svgRaw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, '');
}

const logoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, LOGOS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_LOGO_EXT.has(ext) ? ext : '.png';
    cb(null, `logo-${crypto.randomUUID()}${safeExt}`);
  },
});

const uploadLogo = multer({
  storage: logoStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const validMime = file.mimetype.startsWith('image/');
    if (validMime && (ALLOWED_LOGO_EXT.has(ext) || ext === '')) {
      cb(null, true);
    } else {
      cb(new Error('Please upload a valid image file (PNG, JPG, WEBP, SVG, GIF, or AVIF).'));
    }
  },
});

function sanitizeTrackRefs(rawTracks: unknown): PlaylistTrackRef[] {
  if (!Array.isArray(rawTracks)) return [];
  const clean: PlaylistTrackRef[] = [];
  for (const item of rawTracks.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fileName = safeString(obj.fileName, 240);
    const title = safeString(obj.title, 160) || fileName;
    if (!title) continue;
    const artist = safeString(obj.artist, 100) || '141 vybz';
    const durationSec = Number(obj.durationSec) > 0 ? Math.round(Number(obj.durationSec)) : 0;
    clean.push({
      id: safeString(obj.id, 64) || crypto.randomUUID(),
      fileName: fileName || title,
      title,
      artist,
      durationSec,
    });
  }
  return clean;
}

function buildDistribution(values: Array<string | null | undefined>): Array<{ label: string; count: number; percentage: number }> {
  const counts = new Map<string, number>();
  let total = 0;
  for (const v of values) {
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
    total += 1;
  }
  if (total === 0) return [];
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, count]) => ({
      label,
      count,
      percentage: Math.round((count / total) * 100),
    }));
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, serverTime: Date.now() });
  });

  // --- Auth Routes ---
  router.get('/auth/status', (req, res) => {
    const token = extractBearerToken(req);
    const authenticated = Boolean(verifyAdminToken(token));
    res.json({
      needsSetup: needsAdminSetup(),
      authenticated,
      envManaged: isEnvPasscodeConfigured(),
    });
  });

  router.post('/auth/setup', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 128) {
      res.status(400).json({ error: 'Studio passphrase must be between 6 and 128 characters.' });
      return;
    }
    if (!needsAdminSetup()) {
      res.status(409).json({ error: 'Admin passphrase is already configured.' });
      return;
    }
    const ok = claimAdminPasscode(passcode);
    if (!ok) {
      res.status(409).json({ error: 'Unable to claim admin passphrase.' });
      return;
    }
    const token = signAdminToken();
    res.json({ token, authenticated: true });
  });

  router.post('/auth/login', (req, res) => {
    if (needsAdminSetup()) {
      res.status(400).json({ error: 'Studio passphrase not claimed yet. Complete setup first.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode || !verifyPasscode(passcode)) {
      res.status(401).json({ error: 'Invalid studio passphrase.' });
      return;
    }
    const token = signAdminToken();
    res.json({ token, authenticated: true });
  });

  router.post('/auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    revokeAdminToken(token);
    res.json({ ok: true });
  });

  // --- Station Profile & Logo ---
  router.get('/station', (_req, res) => {
    res.json({
      station: store.state.station,
      broadcast: store.state.broadcast,
      listenerCount: getConcurrentListenerCount(),
      serverTime: Date.now(),
    });
  });

  router.patch('/station', requireAdminAuth, (req, res) => {
    const name = safeString(req.body?.name, 60);
    const tagline = safeString(req.body?.tagline, 100);
    const description = safeString(req.body?.description, 400);
    const frequencyLabel = safeString(req.body?.frequencyLabel, 32);
    const logoFit = req.body?.logoFit === 'cover' ? 'cover' : req.body?.logoFit === 'contain' ? 'contain' : undefined;
    const rawLogoUrl = typeof req.body?.logoUrl === 'string' ? req.body.logoUrl.trim() : undefined;

    if (name) store.state.station.name = name;
    if (tagline) store.state.station.tagline = tagline;
    if (typeof req.body?.description === 'string') store.state.station.description = description;
    if (frequencyLabel) store.state.station.frequencyLabel = frequencyLabel;
    if (logoFit) store.state.station.logoFit = logoFit;
    if (rawLogoUrl !== undefined) {
      if (rawLogoUrl === '') {
        store.state.station.logoUrl = null;
      } else {
        try {
          const parsed = new URL(rawLogoUrl);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            store.state.station.logoUrl = parsed.toString();
          }
        } catch {
          res.status(400).json({ error: 'Logo URL must be a valid http or https URL.' });
          return;
        }
      }
    }
    store.state.station.updatedAt = Date.now();
    store.saveImmediate();

    broadcastEvent('station:updated', store.state.station);
    res.json({ station: store.state.station });
  });

  router.post('/station/logo', requireAdminAuth, (req, res) => {
    uploadLogo.single('logo')(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || 'Logo upload failed.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No logo file provided.' });
        return;
      }

      if (path.extname(req.file.filename).toLowerCase() === '.svg') {
        try {
          const raw = fs.readFileSync(req.file.path, 'utf-8');
          fs.writeFileSync(req.file.path, sanitizeSvg(raw), 'utf-8');
        } catch {
          // ignore
        }
      }

      const prevUrl = store.state.station.logoUrl;
      if (prevUrl && prevUrl.startsWith('/api/uploads/logos/')) {
        const prevName = path.basename(prevUrl);
        const prevPath = path.resolve(LOGOS_DIR, prevName);
        if (prevPath.startsWith(LOGOS_DIR + path.sep) && fs.existsSync(prevPath)) {
          try {
            fs.unlinkSync(prevPath);
          } catch {
            // ignore
          }
        }
      }

      const nextUrl = `/api/uploads/logos/${req.file.filename}`;
      store.state.station.logoUrl = nextUrl;
      if (!store.state.station.logoFit) {
        store.state.station.logoFit = 'contain';
      }
      store.state.station.updatedAt = Date.now();
      store.saveImmediate();

      broadcastEvent('station:updated', store.state.station);
      res.json({ station: store.state.station });
    });
  });

  router.delete('/station/logo', requireAdminAuth, (_req, res) => {
    const prevUrl = store.state.station.logoUrl;
    if (prevUrl) {
      const prevName = path.basename(prevUrl);
      const prevPath = path.resolve(LOGOS_DIR, prevName);
      if (prevPath.startsWith(LOGOS_DIR + path.sep) && fs.existsSync(prevPath)) {
        try {
          fs.unlinkSync(prevPath);
        } catch {
          // ignore
        }
      }
    }
    store.state.station.logoUrl = null;
    store.state.station.updatedAt = Date.now();
    store.saveImmediate();
    broadcastEvent('station:updated', store.state.station);
    res.json({ station: store.state.station });
  });

  // --- Programs & Schedule (Unlimited duration supported) ---
  router.get('/programs', (_req, res) => {
    res.json({ programs: store.state.programs });
  });

  router.post('/programs', requireAdminAuth, (req, res) => {
    const title = safeString(req.body?.title, 120);
    const host = safeString(req.body?.host, 80) || '141 vybz Studio';
    const category = safeString(req.body?.category, 48) || 'Broadcast';
    const description = safeString(req.body?.description, 600);
    const dayOfWeek = safeString(req.body?.dayOfWeek, 24) || 'Daily';
    const rawDate = safeString(req.body?.scheduledDate, 16);
    const scheduledDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
    const startTime = safeString(req.body?.startTime, 16) || '12:00';
    const rawDuration = req.body?.durationMinutes;
    const durationMinutes =
      rawDuration === null || rawDuration === '' || rawDuration === 0 || Number(rawDuration) <= 0
        ? null
        : Math.round(Number(rawDuration));
    const mediaId = typeof req.body?.mediaId === 'string' && req.body.mediaId ? req.body.mediaId : null;
    const audioFileName = safeString(req.body?.audioFileName, 240);

    if (!title) {
      res.status(400).json({ error: 'Program title is required.' });
      return;
    }
    if (!scheduledDate) {
      res.status(400).json({ error: 'A program broadcast date is required.' });
      return;
    }
    if (!audioFileName) {
      res.status(400).json({ error: 'A pre-recorded program audio file must be attached before scheduling.' });
      return;
    }

    const program: ProgramItem = {
      id: crypto.randomUUID(),
      title,
      host,
      category,
      description,
      dayOfWeek,
      scheduledDate,
      startTime,
      durationMinutes,
      audioFileName,
      mediaId,
      status: 'scheduled',
      createdAt: Date.now(),
    };

    store.state.programs.unshift(program);
    store.saveImmediate();
    broadcastEvent('programs:updated', store.state.programs);
    res.status(201).json({ program });
  });

  router.patch('/programs/:id', requireAdminAuth, (req, res) => {
    const target = store.state.programs.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Program not found.' });
      return;
    }
    if (typeof req.body?.title === 'string' && req.body.title.trim()) target.title = safeString(req.body.title, 120);
    if (typeof req.body?.host === 'string' && req.body.host.trim()) target.host = safeString(req.body.host, 80);
    if (typeof req.body?.category === 'string' && req.body.category.trim()) target.category = safeString(req.body.category, 48);
    if (typeof req.body?.description === 'string') target.description = safeString(req.body.description, 600);
    if (typeof req.body?.dayOfWeek === 'string') target.dayOfWeek = safeString(req.body.dayOfWeek, 24);
    if (req.body?.scheduledDate !== undefined) {
      const nextDate = safeString(req.body.scheduledDate, 16);
      target.scheduledDate = /^\d{4}-\d{2}-\d{2}$/.test(nextDate) ? nextDate : null;
    }
    if (typeof req.body?.startTime === 'string') target.startTime = safeString(req.body.startTime, 16);
    if (req.body?.durationMinutes !== undefined) {
      const rawDur = req.body.durationMinutes;
      target.durationMinutes =
        rawDur === null || rawDur === '' || Number(rawDur) <= 0
          ? null
          : Math.round(Number(rawDur));
    }
    if (req.body?.audioFileName !== undefined) {
      const nextAudio = safeString(req.body.audioFileName, 240);
      if (!nextAudio) {
        res.status(400).json({ error: 'Program audio file cannot be empty.' });
        return;
      }
      target.audioFileName = nextAudio;
    }
    if (req.body?.mediaId !== undefined) {
      target.mediaId = typeof req.body.mediaId === 'string' && req.body.mediaId ? req.body.mediaId : null;
    }

    store.saveImmediate();
    broadcastEvent('programs:updated', store.state.programs);
    res.json({ program: target });
  });

  router.delete('/programs/:id', requireAdminAuth, (req, res) => {
    const before = store.state.programs.length;
    store.state.programs = store.state.programs.filter((p) => p.id !== req.params.id);
    if (store.state.programs.length === before) {
      res.status(404).json({ error: 'Program not found.' });
      return;
    }
    store.saveImmediate();
    broadcastEvent('programs:updated', store.state.programs);
    res.json({ ok: true });
  });

  // --- Music Playlists (Metadata only: audio files stay strictly on Admin PC / Phone) ---
  router.get('/playlists', requireAdminAuth, (_req, res) => {
    res.json({ playlists: store.state.playlists });
  });

  router.post('/playlists', requireAdminAuth, (req, res) => {
    const name = safeString(req.body?.name, 100);
    if (!name) {
      res.status(400).json({ error: 'Playlist name is required.' });
      return;
    }
    const now = Date.now();
    const playlist: MusicPlaylist = {
      id: crypto.randomUUID(),
      name,
      tracks: sanitizeTrackRefs(req.body?.tracks),
      createdAt: now,
      updatedAt: now,
    };
    store.state.playlists.unshift(playlist);
    store.saveImmediate();
    res.status(201).json({ playlist });
  });

  router.patch('/playlists/:id', requireAdminAuth, (req, res) => {
    const playlist = store.state.playlists.find((p) => p.id === req.params.id);
    if (!playlist) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      playlist.name = safeString(req.body.name, 100);
    }
    if (req.body?.tracks !== undefined) {
      playlist.tracks = sanitizeTrackRefs(req.body.tracks);
    }
    playlist.updatedAt = Date.now();
    store.saveImmediate();
    res.json({ playlist });
  });

  router.delete('/playlists/:id', requireAdminAuth, (req, res) => {
    const before = store.state.playlists.length;
    store.state.playlists = store.state.playlists.filter((p) => p.id !== req.params.id);
    if (store.state.playlists.length === before) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    store.saveImmediate();
    res.json({ ok: true });
  });

  // --- Safe Static Serving for Logos Only ---
  router.get('/uploads/logos/:file', (req, res) => {
    const safeName = path.basename(req.params.file);
    const resolved = path.resolve(LOGOS_DIR, safeName);
    if (!resolved.startsWith(LOGOS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.sendFile(resolved);
  });

  // --- Chat ---
  router.get('/chat', (_req, res) => {
    res.json({ messages: store.state.chat.slice(-100) });
  });

  // --- Listener Demographics & Real Analytics ---
  router.post('/analytics/demographics', (req, res) => {
    const sessionId = safeString(req.body?.sessionId, 64);
    if (!sessionId) {
      res.status(400).json({ error: 'Active session ID is required.' });
      return;
    }
    const session = store.state.sessions.find((s) => s.id === sessionId);
    if (!session) {
      res.status(404).json({ error: 'Listener session not found.' });
      return;
    }
    const regionLabel = safeString(req.body?.regionLabel, 80);
    const ageGroup = safeString(req.body?.ageGroup, 32);
    const listeningContext = safeString(req.body?.listeningContext, 48);

    if (regionLabel) session.regionLabel = regionLabel;
    if (ageGroup) session.ageGroup = ageGroup;
    if (listeningContext) session.listeningContext = listeningContext;
    store.saveSoon();
    res.json({ ok: true });
  });

  router.get('/analytics', requireAdminAuth, (_req, res) => {
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    const sessions = store.state.sessions;
    const concurrentListeners = getConcurrentListenerCount();

    const durations = sessions.map((s) =>
      s.disconnectedAt === null
        ? Math.max(0, Math.round((now - s.connectedAt) / 1000))
        : s.durationSec
    );
    const avgListenDurationSec = durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;

    const latencyValues = sessions.filter((s) => s.latencySamples > 0).map((s) => s.latencyMsAvg);
    const avgLatencyMs = latencyValues.length > 0
      ? Math.round(latencyValues.reduce((a, b) => a + b, 0) / latencyValues.length)
      : 0;

    const recentPoints = store.state.performanceSeries.filter((p) => p.timestamp >= oneDayAgo);
    const peakFromSeries = recentPoints.reduce((max, p) => Math.max(max, p.concurrentListeners), 0);
    const peakListenersToday = Math.max(concurrentListeners, peakFromSeries);

    const summary: AnalyticsSummary = {
      concurrentListeners,
      peakListenersToday,
      totalSessions: sessions.length,
      avgListenDurationSec,
      avgLatencyMs,
      currentBitrateKbps: store.state.broadcast.status === 'live' ? store.state.broadcast.bitrateKbps : 0,
      demographics: {
        devices: buildDistribution(sessions.map((s) => s.deviceType)),
        timezones: buildDistribution(sessions.map((s) => s.timezone)),
        regions: buildDistribution(sessions.map((s) => s.regionLabel || s.timezone.split('/')[0])),
        ageGroups: buildDistribution(sessions.map((s) => s.ageGroup)),
      },
      performanceSeries: store.state.performanceSeries.slice(-40),
      recentBroadcasts: store.state.broadcastHistory.slice(0, 20),
    };

    res.json(summary);
  });

  return router;
}
