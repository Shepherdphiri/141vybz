import fs from 'fs';
import path from 'path';
import type {
  BroadcastSessionRecord,
  BroadcastState,
  ChatMessage,
  ListenerSessionRecord,
  MusicPlaylist,
  ProgramItem,
  StationProfile,
  StreamMetricPoint,
} from '../src/types/radio.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
export const LOGOS_DIR = path.resolve(UPLOADS_DIR, 'logos');
const DB_FILE = path.resolve(DATA_DIR, 'station-db.json');

export interface AdminAuthRecord {
  passwordHash: string | null;
  salt: string | null;
  claimedAt: number | null;
  sessionSecret?: string | null;
}

export interface StationDatabase {
  station: StationProfile;
  adminAuth: AdminAuthRecord;
  broadcast: BroadcastState;
  programs: ProgramItem[];
  playlists: MusicPlaylist[];
  chat: ChatMessage[];
  sessions: ListenerSessionRecord[];
  broadcastHistory: BroadcastSessionRecord[];
  performanceSeries: StreamMetricPoint[];
}

function ensureDirectories(): void {
  for (const dir of [DATA_DIR, UPLOADS_DIR, LOGOS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function createInitialDb(): StationDatabase {
  return {
    station: {
      name: '141 vybz',
      tagline: 'Live Broadcast & Studio',
      description: 'Real-time voice, prayer, music, and curated programming synced live from the studio.',
      frequencyLabel: '141.0 DIGITAL',
      logoUrl: null,
      updatedAt: Date.now(),
    },
    adminAuth: {
      passwordHash: null,
      salt: null,
      claimedAt: null,
      sessionSecret: null,
    },
    broadcast: {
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
    },
    programs: [],
    playlists: [],
    chat: [],
    sessions: [],
    broadcastHistory: [],
    performanceSeries: [],
  };
}

class StationStore {
  private db: StationDatabase;
  private writeTimer: NodeJS.Timeout | null = null;

  constructor() {
    ensureDirectories();
    this.db = this.load();
    // Ensure server restarts cleanly reset transient live stream state when no broadcaster socket is connected
    if (this.db.broadcast.status === 'live') {
      this.db.broadcast = {
        ...this.db.broadcast,
        status: 'offline',
        mode: 'idle',
        mediaTitle: null,
        startedAt: null,
        isMediaPlaying: false,
        bitrateKbps: 0,
      };
    }
    if (this.db.broadcast.status !== 'live' && this.db.broadcast.title === 'Studio Standby') {
      this.db.broadcast = {
        ...this.db.broadcast,
        title: 'Offline',
      };
      this.saveImmediate();
    }
  }

  private load(): StationDatabase {
    if (!fs.existsSync(DB_FILE)) {
      const initial = createInitialDb();
      this.writeSync(initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StationDatabase>;
      const base = createInitialDb();
      return {
        ...base,
        ...parsed,
        station: { ...base.station, ...(parsed.station ?? {}) },
        adminAuth: { ...base.adminAuth, ...(parsed.adminAuth ?? {}) },
        broadcast: { ...base.broadcast, ...(parsed.broadcast ?? {}) },
        programs: Array.isArray(parsed.programs)
          ? parsed.programs.map((p) => ({
              ...p,
              scheduledDate: p.scheduledDate ?? null,
              audioFileName: p.audioFileName ?? null,
            }))
          : [],
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
        chat: Array.isArray(parsed.chat) ? parsed.chat.slice(-200) : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(-1000) : [],
        broadcastHistory: Array.isArray(parsed.broadcastHistory) ? parsed.broadcastHistory.slice(-100) : [],
        performanceSeries: Array.isArray(parsed.performanceSeries) ? parsed.performanceSeries.slice(-120) : [],
      };
    } catch {
      const fallback = createInitialDb();
      this.writeSync(fallback);
      return fallback;
    }
  }

  private writeSync(data: StationDatabase): void {
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, DB_FILE);
  }

  public saveSoon(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
    }
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.writeSync(this.db);
    }, 150);
  }

  public saveImmediate(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.writeSync(this.db);
  }

  public get state(): StationDatabase {
    return this.db;
  }
}

export const store = new StationStore();
