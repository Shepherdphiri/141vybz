export type BroadcastStatus = 'offline' | 'live';
export type BroadcastMode = 'idle' | 'mic' | 'media' | 'mixed';

export interface StationProfile {
  name: string;
  tagline: string;
  description: string;
  frequencyLabel: string;
  logoUrl: string | null;
  logoFit?: 'contain' | 'cover';
  updatedAt: number;
}

export interface BroadcastState {
  status: BroadcastStatus;
  mode: BroadcastMode;
  title: string;
  host: string;
  category: string;
  programId: string | null;
  mediaId: string | null;
  mediaUrl: string | null;
  mediaTitle: string | null;
  startedAt: number | null;
  mediaOffsetSec: number;
  mediaUpdatedAt: number | null;
  isMediaPlaying: boolean;
  sampleRate: number;
  channels: number;
  bitrateKbps: number;
}

export interface ProgramItem {
  id: string;
  title: string;
  host: string;
  category: string;
  description: string;
  dayOfWeek: string;
  /** YYYY-MM-DD scheduled broadcast date */
  scheduledDate: string | null;
  startTime: string;
  /** null or 0 means unlimited program duration */
  durationMinutes: number | null;
  /** Attached pre-recorded audio filename (loaded from local PC/Phone, never saved on server) */
  audioFileName: string | null;
  mediaId: string | null;
  status: 'scheduled' | 'live' | 'completed';
  createdAt: number;
}

/** Local-only audio file handle loaded in browser memory from PC or Phone (never saved in app/server) */
export interface LocalAudioTrack {
  id: string;
  fileName: string;
  title: string;
  artist: string;
  durationSec: number;
  fileSizeBytes: number;
  objectUrl: string;
}

/** Playlist metadata referencing track titles/filenames only (audio bytes remain on local PC/Phone storage) */
export interface PlaylistTrackRef {
  id: string;
  fileName: string;
  title: string;
  artist: string;
  durationSec: number;
}

export interface MusicPlaylist {
  id: string;
  name: string;
  tracks: PlaylistTrackRef[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  sender: string;
  role: 'listener' | 'host';
  text: string;
  timestamp: number;
  pinned?: boolean;
}

export interface ListenerSessionRecord {
  id: string;
  connectedAt: number;
  disconnectedAt: number | null;
  durationSec: number;
  deviceType: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown';
  browser: string;
  timezone: string;
  language: string;
  regionLabel: string | null;
  ageGroup: string | null;
  listeningContext: string | null;
  latencyMsAvg: number;
  latencySamples: number;
}

export interface BroadcastSessionRecord {
  id: string;
  title: string;
  host: string;
  mode: BroadcastMode;
  startedAt: number;
  endedAt: number | null;
  peakListeners: number;
  avgLatencyMs: number;
}

export interface StreamMetricPoint {
  timestamp: number;
  concurrentListeners: number;
  avgLatencyMs: number;
  bitrateKbps: number;
}

export interface AnalyticsSummary {
  concurrentListeners: number;
  peakListenersToday: number;
  totalSessions: number;
  avgListenDurationSec: number;
  avgLatencyMs: number;
  currentBitrateKbps: number;
  demographics: {
    devices: Array<{ label: string; count: number; percentage: number }>;
    timezones: Array<{ label: string; count: number; percentage: number }>;
    regions: Array<{ label: string; count: number; percentage: number }>;
    ageGroups: Array<{ label: string; count: number; percentage: number }>;
  };
  performanceSeries: StreamMetricPoint[];
  recentBroadcasts: BroadcastSessionRecord[];
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  authenticated: boolean;
  envManaged: boolean;
}

export interface StationBootstrapResponse {
  station: StationProfile;
  broadcast: BroadcastState;
  listenerCount: number;
  serverTime: number;
}
