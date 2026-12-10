import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Radio,
  Square,
  Play,
  Pause,
  Trash2,
  Plus,
  Image as ImageIcon,
  Headphones,
  Circle,
  LogOut,
  ArrowLeft,
  Pin,
  Send,
  Calendar,
  Clock,
  FolderOpen,
  FileAudio,
  ListMusic,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Download,
  ChevronUp,
  ChevronDown,
  Infinity as InfinityIcon,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { StudioAudioEngine, type StudioLevels, type StudioQuality } from '../audio/StudioAudioEngine';
import { api, ApiError } from '../lib/api';
import type {
  BroadcastMode,
  BroadcastState,
  ChatMessage,
  LocalAudioTrack,
  MusicPlaylist,
  PlaylistTrackRef,
  ProgramItem,
  StationProfile,
} from '../types/radio';
import { AudioSpectrum } from './AudioSpectrum';
import { AnalyticsPanel } from './AnalyticsPanel';
import { StudioAuthGate } from './StudioAuthGate';
import { StationLogoMark } from './Header';

interface AdminStudioViewProps {
  token: string | null;
  onTokenChange: (token: string | null) => void;
  station: StationProfile;
  broadcast: BroadcastState;
  programs: ProgramItem[];
  chat: ChatMessage[];
  listenerCount: number;
  sendBinary: (buf: ArrayBuffer) => void;
  startBroadcast: (params: {
    mode: BroadcastMode;
    title: string;
    host: string;
    category: string;
    programId?: string | null;
    mediaTitle?: string | null;
    isMediaPlaying?: boolean;
    sampleRate?: number;
  }) => void;
  updateBroadcast: (
    params: Partial<{
      title: string;
      host: string;
      category: string;
      programId: string | null;
      mediaTitle: string | null;
      mode: BroadcastMode;
      sampleRate: number;
    }>
  ) => void;
  syncMediaBroadcast: (params: { mediaTitle?: string | null; isMediaPlaying?: boolean }) => void;
  stopBroadcast: () => void;
  onPinChat: (id: string) => void;
  onDeleteChat: (id: string) => void;
  onSendHostChat: (text: string) => void;
  onStationUpdated: (s: StationProfile) => void;
  onProgramsUpdated: (p: ProgramItem[]) => void;
  onOpenListener: () => void;
}

type StudioTab = 'desk' | 'library' | 'brand' | 'analytics';

const AUDIO_FILE_EXT_RE = /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus|wma)$/i;

function isAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_FILE_EXT_RE.test(file.name);
}

function parseTrackMetadata(fileName: string): { title: string; artist: string } {
  const base = fileName.replace(/\.[^.]+$/, '').trim();
  const dashIdx = base.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < base.length - 3) {
    return {
      artist: base.slice(0, dashIdx).trim(),
      title: base.slice(dashIdx + 3).trim(),
    };
  }
  return {
    title: base || fileName,
    artist: '141 vybz',
  };
}

function readAudioDurationFromUrl(url: string): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const timer = window.setTimeout(() => resolve(0), 2500);
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      resolve(0);
    };
    audio.src = url;
  });
}

function formatDurationSec(sec: number): string {
  if (!sec || sec <= 0) return '--:--';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

function formatTrackLabel(track: { title: string; artist: string }): string {
  if (track.artist && track.artist !== '141 vybz') {
    return `${track.title} — ${track.artist}`;
  }
  return track.title;
}

function getTodayDateInputValue(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatScheduleDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

const WEEKDAY_LABELS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
] as const;

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getProgramScheduledTimestampForDate(prog: ProgramItem, date: Date): number | null {
  const dateStr = toLocalDateStr(date);
  if (prog.scheduledDate) {
    if (dateStr < prog.scheduledDate) return null;
    if (prog.dayOfWeek === 'One-Time' && dateStr !== prog.scheduledDate) return null;
  }
  if (prog.dayOfWeek !== 'One-Time' && prog.dayOfWeek !== 'Daily') {
    if (WEEKDAY_LABELS[date.getDay()] !== prog.dayOfWeek) return null;
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec((prog.startTime || '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0).getTime();
}

function getNextScheduledTimestamp(prog: ProgramItem, nowMs: number): number | null {
  if (prog.dayOfWeek === 'One-Time' && prog.status === 'completed') return null;
  const base = new Date(nowMs);
  for (let offset = 0; offset <= 14; offset++) {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    const ts = getProgramScheduledTimestampForDate(prog, candidate);
    if (ts !== null && ts > nowMs) {
      return ts;
    }
  }
  return null;
}

function formatCountdownMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

export const AdminStudioView: React.FC<AdminStudioViewProps> = ({
  token,
  onTokenChange,
  station,
  broadcast,
  programs,
  chat,
  listenerCount,
  sendBinary,
  startBroadcast,
  updateBroadcast,
  syncMediaBroadcast,
  stopBroadcast,
  onPinChat,
  onDeleteChat,
  onSendHostChat,
  onStationUpdated,
  onProgramsUpdated,
  onOpenListener,
}) => {
  const [tab, setTab] = useState<StudioTab>('desk');
  const [hostChatText, setHostChatText] = useState('');

  // Studio Mixer State
  const engineRef = useRef<StudioAudioEngine | null>(null);
  const [levels, setLevels] = useState<StudioLevels>({
    micLevel: 0,
    deckALevel: 0,
    deckBLevel: 0,
    playlistLevel: 0,
    masterLevel: 0,
  });

  const [title, setTitle] = useState(broadcast.status === 'live' ? broadcast.title : '');
  const [host, setHost] = useState(broadcast.status === 'live' ? broadcast.host : '141 vybz Studio');
  const [category, setCategory] = useState(broadcast.category || 'Prayer & Word');
  const [selectedProgramId, setSelectedProgramId] = useState<string>('');
  const [quality, setQuality] = useState<StudioQuality>(48000);

  const [micEnabled, setMicEnabled] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [micVol, setMicVol] = useState(1.0);
  const [autoDuck, setAutoDuck] = useState(true);
  const [monitorOn, setMonitorOn] = useState(false);
  const [crossfader, setCrossfader] = useState(0);
  const [deckGain, setDeckGain] = useState(0.85);

  // Local-only PC / Phone Audio Files (strictly in browser memory, never uploaded/saved in app)
  const [localTracks, setLocalTracks] = useState<LocalAudioTrack[]>([]);
  const localTracksRef = useRef<LocalAudioTrack[]>([]);
  localTracksRef.current = localTracks;
  const [loadingLocalFiles, setLoadingLocalFiles] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const targetedFileInputRef = useRef<HTMLInputElement | null>(null);
  const [targetedFilePurpose, setTargetedFilePurpose] = useState<
    | { type: 'schedule' }
    | { type: 'program'; programId: string }
    | { type: 'deck'; deck: 'A' | 'B' }
    | null
  >(null);

  // Decks A & B (using local loaded tracks)
  const [deckATrackId, setDeckATrackId] = useState('');
  const [deckAPlaying, setDeckAPlaying] = useState(false);
  const [deckBTrackId, setDeckBTrackId] = useState('');
  const [deckBPlaying, setDeckBPlaying] = useState(false);

  // Music Playlists (metadata only on server; audio stays on PC / Phone)
  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([]);
  const [activePlaylistId, setActivePlaylistId] = useState<string>('__local_queue__');
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [playlistTrackIndex, setPlaylistTrackIndex] = useState<number>(0);
  const [playlistPlaying, setPlaylistPlaying] = useState(false);
  const [playlistProgress, setPlaylistProgress] = useState<{ currentTime: number; duration: number }>({
    currentTime: 0,
    duration: 0,
  });
  const [playlistShuffle, setPlaylistShuffle] = useState(false);
  const [playlistRepeat, setPlaylistRepeat] = useState(true);
  const [playlistVol, setPlaylistVol] = useState(0.9);
  const [savingPlaylist, setSavingPlaylist] = useState(false);

  // Session Recorder (local download only)
  const [isRecording, setIsRecording] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [studioStatus, setStudioStatus] = useState<string | null>(null);

  // Automatic Scheduled Program Runner
  const [autoStartPrograms, setAutoStartPrograms] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const triggeredSlotsRef = useRef<Set<string>>(new Set());
  const missingAlertedSlotsRef = useRef<Set<string>>(new Set());
  const activeAutoProgramRef = useRef<{
    programId: string;
    startedAtMs: number;
    durationMinutes: number | null;
  } | null>(null);

  // Program Form (Unlimited duration supported; pre-recorded audio file + date required)
  const [progTitle, setProgTitle] = useState('');
  const [progHost, setProgHost] = useState('141 vybz Studio');
  const [progCategory, setProgCategory] = useState('Prayer & Word');
  const [progDay, setProgDay] = useState('Daily');
  const [progDate, setProgDate] = useState<string>(getTodayDateInputValue);
  const [progTime, setProgTime] = useState('06:00');
  const [progDuration, setProgDuration] = useState<string>('');
  const [progUnlimited, setProgUnlimited] = useState(true);
  const [progAudioFileName, setProgAudioFileName] = useState<string>('');
  const [progDesc, setProgDesc] = useState('');

  // Station Branding & Logo Form
  const [brandName, setBrandName] = useState(station.name);
  const [brandTagline, setBrandTagline] = useState(station.tagline);
  const [brandFreq, setBrandFreq] = useState(station.frequencyLabel);
  const [brandDesc, setBrandDesc] = useState(station.description);
  const [logoUrlInput, setLogoUrlInput] = useState(station.logoUrl || '');
  const [logoFit, setLogoFit] = useState<'contain' | 'cover'>(station.logoFit || 'contain');
  const [uploadingLogo, setUploadingLogo] = useState(false);

  // Attach folder selection attributes safely without TS error
  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, [token]);

  useEffect(() => {
    setBrandName(station.name);
    setBrandTagline(station.tagline);
    setBrandFreq(station.frequencyLabel);
    setBrandDesc(station.description);
    setLogoUrlInput(station.logoUrl || '');
    setLogoFit(station.logoFit || 'contain');
  }, [station]);

  // Fetch saved playlists (metadata only) when studio authenticates
  useEffect(() => {
    if (!token) {
      setPlaylists([]);
      return;
    }
    let cancelled = false;
    api
      .getPlaylists(token)
      .then((res) => {
        if (!cancelled && Array.isArray(res.playlists)) {
          setPlaylists(res.playlists);
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          onTokenChange(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Meter & playlist progress loop (~20fps)
  useEffect(() => {
    let raf = 0;
    let lastUpdate = 0;
    const tick = (now: number) => {
      if (engineRef.current && now - lastUpdate >= 50) {
        lastUpdate = now;
        setLevels(engineRef.current.getLevels());
        setPlaylistProgress(engineRef.current.getPlaylistProgress());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Cleanup ObjectURLs & audio engine on unmount
  useEffect(() => {
    return () => {
      localTracksRef.current.forEach((t) => URL.revokeObjectURL(t.objectUrl));
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  const getEngine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new StudioAudioEngine();
    }
    return engineRef.current;
  }, []);

  const getMasterFrequencyData = useCallback(() => {
    return engineRef.current?.getMasterFrequencyData() || new Uint8Array(0);
  }, []);

  const isLive = broadcast.status === 'live';

  // Lookup local loaded file matching a filename
  const findLocalTrackByFileName = useCallback(
    (fileName: string | null | undefined): LocalAudioTrack | undefined => {
      if (!fileName) return undefined;
      const exact = localTracks.find((t) => t.fileName === fileName);
      if (exact) return exact;
      const lower = fileName.toLowerCase();
      return localTracks.find((t) => t.fileName.toLowerCase() === lower);
    },
    [localTracks]
  );

  const findLocalTrackForRef = useCallback(
    (ref: PlaylistTrackRef): LocalAudioTrack | undefined => findLocalTrackByFileName(ref.fileName),
    [findLocalTrackByFileName]
  );

  // Active playlist track entries resolved for UI & playback
  const selectedSavedPlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) || null,
    [playlists, activePlaylistId]
  );

  const activeQueueItems = useMemo(() => {
    if (activePlaylistId === '__local_queue__' || !selectedSavedPlaylist) {
      return localTracks.map((t) => ({
        id: t.id,
        fileName: t.fileName,
        title: t.title,
        artist: t.artist,
        durationSec: t.durationSec,
        localTrack: t as LocalAudioTrack | undefined,
      }));
    }
    return selectedSavedPlaylist.tracks.map((ref) => ({
      ...ref,
      localTrack: findLocalTrackForRef(ref),
    }));
  }, [activePlaylistId, selectedSavedPlaylist, localTracks, findLocalTrackForRef]);

  const currentQueueItem = activeQueueItems[playlistTrackIndex] || null;

  // Handle adding local PC/Phone files or folder into browser memory
  const upsertLocalAudioFiles = async (rawFiles: File[]): Promise<LocalAudioTrack[]> => {
    const nextTracks: LocalAudioTrack[] = [...localTracks];
    const touched: LocalAudioTrack[] = [];

    for (const file of rawFiles) {
      const objectUrl = URL.createObjectURL(file);
      const durationSec = await readAudioDurationFromUrl(objectUrl);
      const { title: parsedTitle, artist } = parseTrackMetadata(file.name);

      const existingIdx = nextTracks.findIndex(
        (t) => t.fileName === file.name && t.fileSizeBytes === file.size
      );
      if (existingIdx >= 0) {
        URL.revokeObjectURL(nextTracks[existingIdx].objectUrl);
        nextTracks[existingIdx] = {
          ...nextTracks[existingIdx],
          durationSec: durationSec || nextTracks[existingIdx].durationSec,
          objectUrl,
        };
        touched.push(nextTracks[existingIdx]);
      } else {
        const created: LocalAudioTrack = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
          fileName: file.name,
          title: parsedTitle,
          artist,
          durationSec,
          fileSizeBytes: file.size,
          objectUrl,
        };
        nextTracks.push(created);
        touched.push(created);
      }
    }

    setLocalTracks(nextTracks);
    return touched;
  };

  const handleLocalFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const rawFiles = Array.from(fileList).filter(isAudioFile);
    if (rawFiles.length === 0) {
      setStudioStatus('No supported audio files found in that selection.');
      return;
    }

    rawFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setLoadingLocalFiles(true);

    try {
      const touched = await upsertLocalAudioFiles(rawFiles);
      setStudioStatus(
        `Loaded ${touched.length} local audio file${touched.length === 1 ? '' : 's'} from your device (zero files saved on server).`
      );
    } finally {
      setLoadingLocalFiles(false);
    }
  };

  const openTargetedFilePicker = (
    purpose:
      | { type: 'schedule' }
      | { type: 'program'; programId: string }
      | { type: 'deck'; deck: 'A' | 'B' }
  ) => {
    setTargetedFilePurpose(purpose);
    targetedFileInputRef.current?.click();
  };

  const handleTargetedFileSelected = async (fileList: FileList | null) => {
    const purpose = targetedFilePurpose;
    setTargetedFilePurpose(null);
    if (!fileList || fileList.length === 0 || !purpose) return;
    const file = fileList[0];
    if (!isAudioFile(file)) {
      setStudioStatus('Please select a supported audio file (MP3, WAV, OGG, M4A, AAC, FLAC, or WEBM).');
      return;
    }

    setLoadingLocalFiles(true);
    try {
      const [track] = await upsertLocalAudioFiles([file]);
      if (!track) return;

      if (purpose.type === 'schedule') {
        setProgAudioFileName(track.fileName);
        setStudioStatus(`Attached "${track.fileName}" to program schedule form.`);
      } else if (purpose.type === 'deck') {
        if (purpose.deck === 'A') setDeckATrackId(track.id);
        else setDeckBTrackId(track.id);
        await getEngine().loadDeck(purpose.deck, track.objectUrl);
        setStudioStatus(`Loaded "${track.title}" onto Deck ${purpose.deck}.`);
      } else if (purpose.type === 'program') {
        if (token) {
          const res = await api.updateProgram(
            purpose.programId,
            { audioFileName: track.fileName },
            token
          );
          onProgramsUpdated(programs.map((p) => (p.id === res.program.id ? res.program : p)));
          setStudioStatus(`Attached "${track.fileName}" to "${res.program.title}".`);
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to attach audio file');
    } finally {
      setLoadingLocalFiles(false);
    }
  };

  const handleClearLocalTracks = () => {
    engineRef.current?.stopPlaylist();
    engineRef.current?.pauseDeck('A');
    engineRef.current?.pauseDeck('B');
    setPlaylistPlaying(false);
    setDeckAPlaying(false);
    setDeckBPlaying(false);
    setDeckATrackId('');
    setDeckBTrackId('');
    localTracks.forEach((t) => URL.revokeObjectURL(t.objectUrl));
    setLocalTracks([]);
    setStudioStatus('Cleared loaded local audio handles from browser memory.');
  };

  const ensureLivePcmBroadcast = useCallback(
    async (trackTitle?: string | null, trackArtist?: string | null) => {
      const eng = getEngine();
      await eng.init();
      if (!eng.isPcmStreaming()) {
        eng.startStreaming(quality, (frame) => {
          sendBinary(frame);
        });
      }

      const nextTitle =
        title.trim() ||
        (selectedSavedPlaylist ? selectedSavedPlaylist.name : '') ||
        trackTitle ||
        'Live Music & Broadcast';
      const nextHost = host.trim() || trackArtist || '141 vybz Studio';

      if (broadcast.status !== 'live') {
        startBroadcast({
          mode: 'mixed',
          title: nextTitle,
          host: nextHost,
          category: category.trim() || 'Music',
          programId: selectedProgramId || null,
          mediaTitle: trackTitle || null,
          isMediaPlaying: true,
          sampleRate: quality,
        });
      } else {
        updateBroadcast({
          mode: 'mixed',
          mediaTitle: trackTitle || broadcast.mediaTitle,
          sampleRate: quality,
        });
        syncMediaBroadcast({
          mediaTitle: trackTitle || null,
          isMediaPlaying: true,
        });
      }
    },
    [
      getEngine,
      quality,
      sendBinary,
      title,
      selectedSavedPlaylist,
      host,
      broadcast.status,
      broadcast.mediaTitle,
      category,
      selectedProgramId,
      startBroadcast,
      updateBroadcast,
      syncMediaBroadcast,
    ]
  );

  const playQueueTrackAt = useCallback(
    async (index: number) => {
      const item = activeQueueItems[index];
      if (!item) return;
      if (!item.localTrack) {
        setStudioStatus(
          `"${item.fileName}" is not loaded on this device yet. Load your PC/Phone audio folder first.`
        );
        return;
      }

      activeAutoProgramRef.current = null;
      const eng = getEngine();
      await eng.playPlaylistTrack(item.localTrack.objectUrl);
      setPlaylistTrackIndex(index);
      setPlaylistPlaying(true);

      const trackLabel = formatTrackLabel(item);
      await ensureLivePcmBroadcast(trackLabel, item.artist);
      setStudioStatus(`Streaming live from local file: ${trackLabel}`);
    },
    [activeQueueItems, getEngine, ensureLivePcmBroadcast]
  );

  const handleTogglePlaylistPlay = async () => {
    const eng = getEngine();
    if (playlistPlaying) {
      eng.pausePlaylist();
      setPlaylistPlaying(false);
      if (isLive && !micEnabled && !deckAPlaying && !deckBPlaying) {
        updateBroadcast({ mode: 'media' });
        syncMediaBroadcast({ isMediaPlaying: false });
      }
      return;
    }

    if (activeQueueItems.length === 0) {
      setStudioStatus('Load audio files or a music folder from your PC/Phone first.');
      return;
    }

    const current = activeQueueItems[playlistTrackIndex];
    if (current?.localTrack && playlistProgress.currentTime > 0 && playlistProgress.duration > 0) {
      await eng.resumePlaylist();
      setPlaylistPlaying(true);
      await ensureLivePcmBroadcast(formatTrackLabel(current), current.artist);
      return;
    }

    const playableIdx =
      current?.localTrack
        ? playlistTrackIndex
        : activeQueueItems.findIndex((item) => Boolean(item.localTrack));

    if (playableIdx < 0) {
      setStudioStatus('None of the tracks in this playlist are loaded from your local folder yet.');
      return;
    }
    await playQueueTrackAt(playableIdx);
  };

  const handleNextPlaylistTrack = useCallback(async () => {
    if (activeQueueItems.length === 0) return;
    const playableIndices = activeQueueItems
      .map((item, idx) => (item.localTrack ? idx : -1))
      .filter((idx) => idx >= 0);

    if (playableIndices.length === 0) {
      setPlaylistPlaying(false);
      return;
    }

    if (playlistShuffle && playableIndices.length > 1) {
      const candidates = playableIndices.filter((idx) => idx !== playlistTrackIndex);
      const nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
      await playQueueTrackAt(nextIdx);
      return;
    }

    const currentPos = playableIndices.indexOf(playlistTrackIndex);
    if (currentPos >= 0 && currentPos + 1 < playableIndices.length) {
      await playQueueTrackAt(playableIndices[currentPos + 1]);
    } else if (playlistRepeat) {
      await playQueueTrackAt(playableIndices[0]);
    } else {
      engineRef.current?.stopPlaylist();
      setPlaylistPlaying(false);
      if (isLive && !micEnabled && !deckAPlaying && !deckBPlaying) {
        updateBroadcast({ mode: 'media' });
        syncMediaBroadcast({ isMediaPlaying: false });
      }
      setStudioStatus('Playlist playback finished.');
    }
  }, [
    activeQueueItems,
    playlistShuffle,
    playlistTrackIndex,
    playlistRepeat,
    playQueueTrackAt,
    isLive,
    micEnabled,
    deckAPlaying,
    deckBPlaying,
    updateBroadcast,
    syncMediaBroadcast,
  ]);

  const handlePrevPlaylistTrack = async () => {
    if (activeQueueItems.length === 0) return;
    if (playlistProgress.currentTime > 4) {
      getEngine().seekPlaylist(0);
      return;
    }
    const playableIndices = activeQueueItems
      .map((item, idx) => (item.localTrack ? idx : -1))
      .filter((idx) => idx >= 0);
    if (playableIndices.length === 0) return;
    const currentPos = playableIndices.indexOf(playlistTrackIndex);
    const prevIdx =
      currentPos > 0
        ? playableIndices[currentPos - 1]
        : playableIndices[playableIndices.length - 1];
    await playQueueTrackAt(prevIdx);
  };

  // Wire stable track-ended callback for automatic playlist progression
  const playlistEndedHandlerRef = useRef<() => void>(() => {});
  playlistEndedHandlerRef.current = () => {
    handleNextPlaylistTrack().catch(() => {});
  };

  useEffect(() => {
    getEngine().setOnPlaylistTrackEnded(() => {
      playlistEndedHandlerRef.current();
    });
  }, [getEngine]);

  const handleToggleMic = async () => {
    const eng = getEngine();
    try {
      if (!micEnabled) {
        await eng.enableMic();
        setMicEnabled(true);
        if (isLive) {
          if (!eng.isPcmStreaming()) {
            eng.startStreaming(quality, (frame) => sendBinary(frame));
          }
          updateBroadcast({
            mode: playlistPlaying || deckAPlaying || deckBPlaying ? 'mixed' : 'mic',
          });
        }
        setStudioStatus(null);
      } else {
        eng.disableMic();
        setMicEnabled(false);
      }
    } catch (err) {
      setStudioStatus(err instanceof Error ? err.message : 'Microphone permission denied');
    }
  };

  const handleGoLiveStudioMix = async () => {
    const eng = getEngine();
    await eng.init();
    if (!micEnabled && !deckAPlaying && !deckBPlaying && !playlistPlaying) {
      try {
        await eng.enableMic();
        setMicEnabled(true);
      } catch {
        setStudioStatus('Enable microphone, start a playlist, or play a local deck to stream live audio.');
        return;
      }
    }

    eng.startStreaming(quality, (frame) => {
      sendBinary(frame);
    });

    const hasMediaAudio = deckAPlaying || deckBPlaying || playlistPlaying;
    const mode: BroadcastMode = hasMediaAudio ? 'mixed' : 'mic';
    const liveTrackLabel = currentQueueItem && playlistPlaying ? formatTrackLabel(currentQueueItem) : null;

    startBroadcast({
      mode,
      title: title.trim() || 'Live Studio Session',
      host: host.trim() || '141 vybz Studio',
      category: category.trim() || 'Live',
      programId: selectedProgramId || null,
      mediaTitle: liveTrackLabel,
      isMediaPlaying: hasMediaAudio,
      sampleRate: quality,
    });
    setStudioStatus('Live studio broadcast is streaming in real time.');
  };

  const handleStopBroadcast = useCallback(() => {
    activeAutoProgramRef.current = null;
    engineRef.current?.stopStreaming();
    engineRef.current?.stopPlaylist();
    engineRef.current?.pauseDeck('A');
    engineRef.current?.pauseDeck('B');
    setPlaylistPlaying(false);
    setDeckAPlaying(false);
    setDeckBPlaying(false);
    stopBroadcast();
    setStudioStatus('Station is now Offline.');
  }, [stopBroadcast]);

  const handleToggleOnlineOfflineSwitch = async () => {
    if (isLive) {
      handleStopBroadcast();
      return;
    }

    const eng = getEngine();
    await eng.init();
    const hasMediaAudio = deckAPlaying || deckBPlaying || playlistPlaying;

    if (micEnabled || hasMediaAudio) {
      eng.startStreaming(quality, (frame) => sendBinary(frame));
      const mode: BroadcastMode = hasMediaAudio ? (micEnabled ? 'mixed' : 'media') : 'mic';
      const liveTrackLabel = currentQueueItem && playlistPlaying ? formatTrackLabel(currentQueueItem) : null;
      startBroadcast({
        mode,
        title: title.trim() || 'Live Studio Session',
        host: host.trim() || '141 vybz Studio',
        category: category.trim() || 'Live',
        programId: selectedProgramId || null,
        mediaTitle: liveTrackLabel,
        isMediaPlaying: hasMediaAudio,
        sampleRate: quality,
      });
      setStudioStatus('Station switched Online — streaming live audio.');
      return;
    }

    eng.startStreaming(quality, (frame) => sendBinary(frame));
    startBroadcast({
      mode: 'media',
      title: title.trim() || 'Live Studio Session',
      host: host.trim() || '141 vybz Studio',
      category: category.trim() || 'Live',
      programId: selectedProgramId || null,
      mediaTitle: null,
      isMediaPlaying: false,
      sampleRate: quality,
    });
    setStudioStatus('Station switched Online. Play a deck, playlist, or Enable Mic to send audio.');
  };

  const handleToggleDeck = async (deck: 'A' | 'B') => {
    const eng = getEngine();
    const trackId = deck === 'A' ? deckATrackId : deckBTrackId;
    const playing = deck === 'A' ? deckAPlaying : deckBPlaying;
    const track = localTracks.find((t) => t.id === trackId);
    if (!track) return;

    await eng.loadDeck(deck, track.objectUrl);
    if (playing) {
      eng.pauseDeck(deck);
      if (deck === 'A') setDeckAPlaying(false);
      else setDeckBPlaying(false);
    } else {
      await eng.playDeck(deck);
      if (deck === 'A') setDeckAPlaying(true);
      else setDeckBPlaying(true);
    }
  };

  const handleBroadcastLocalDeck = async (deck: 'A' | 'B') => {
    activeAutoProgramRef.current = null;
    const eng = getEngine();
    const trackId = deck === 'A' ? deckATrackId : deckBTrackId;
    const track = localTracks.find((t) => t.id === trackId);
    if (!track) return;

    await eng.loadDeck(deck, track.objectUrl);
    await eng.playDeck(deck);
    if (deck === 'A') setDeckAPlaying(true);
    else setDeckBPlaying(true);
    await ensureLivePcmBroadcast(formatTrackLabel(track), track.artist);
    setStudioStatus(`Deck ${deck} ("${track.title}") is broadcasting live from your device.`);
  };

  const handleBroadcastSingleLocalTrack = async (track: LocalAudioTrack) => {
    activeAutoProgramRef.current = null;
    setActivePlaylistId('__local_queue__');
    const idx = localTracks.findIndex((t) => t.id === track.id);
    if (idx >= 0) {
      setPlaylistTrackIndex(idx);
    }
    const eng = getEngine();
    await eng.playPlaylistTrack(track.objectUrl);
    setPlaylistPlaying(true);
    await ensureLivePcmBroadcast(formatTrackLabel(track), track.artist);
    setStudioStatus(`Live Now: ${formatTrackLabel(track)}`);
  };

  const handleToggleRecord = async () => {
    const eng = getEngine();
    await eng.init();
    if (!isRecording) {
      const started = eng.startRecording();
      if (started) {
        setRecordedBlob(null);
        setIsRecording(true);
        setStudioStatus('Recording live studio output locally...');
      }
    } else {
      const blob = await eng.stopRecording();
      setIsRecording(false);
      if (blob) {
        setRecordedBlob(blob);
        setStudioStatus('Recording captured. Click "Download Recording (.webm)" to save to your device.');
      }
    }
  };

  const handleDownloadRecording = () => {
    if (!recordedBlob) return;
    const safeName = (title.trim() || '141vybz-session').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const url = URL.createObjectURL(recordedBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}-${new Date().toISOString().slice(0, 10)}.webm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setRecordedBlob(null);
    setStudioStatus('Downloaded recording directly to your PC/Phone.');
  };

  // --- Playlist CRUD Handlers ---
  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !newPlaylistName.trim()) return;
    setSavingPlaylist(true);
    try {
      const res = await api.createPlaylist({ name: newPlaylistName.trim(), tracks: [] }, token);
      setPlaylists((prev) => [res.playlist, ...prev]);
      setActivePlaylistId(res.playlist.id);
      setPlaylistTrackIndex(0);
      setNewPlaylistName('');
      setStudioStatus(`Created playlist "${res.playlist.name}".`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to create playlist');
    } finally {
      setSavingPlaylist(false);
    }
  };

  const handleDeletePlaylist = async (id: string) => {
    if (!token) return;
    try {
      await api.deletePlaylist(id, token);
      setPlaylists((prev) => prev.filter((p) => p.id !== id));
      if (activePlaylistId === id) {
        setActivePlaylistId('__local_queue__');
        setPlaylistTrackIndex(0);
      }
      setStudioStatus('Playlist deleted.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to delete playlist');
    }
  };

  const updateSavedPlaylistTracks = async (playlist: MusicPlaylist, nextTracks: PlaylistTrackRef[]) => {
    if (!token) return;
    setSavingPlaylist(true);
    try {
      const res = await api.updatePlaylist(playlist.id, { tracks: nextTracks }, token);
      setPlaylists((prev) => prev.map((p) => (p.id === playlist.id ? res.playlist : p)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to update playlist');
    } finally {
      setSavingPlaylist(false);
    }
  };

  const handleAddTrackToActivePlaylist = async (track: LocalAudioTrack) => {
    if (!selectedSavedPlaylist || !token) {
      setStudioStatus('Create or select a saved playlist first to add tracks.');
      return;
    }
    const nextRef: PlaylistTrackRef = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      fileName: track.fileName,
      title: track.title,
      artist: track.artist,
      durationSec: track.durationSec,
    };
    await updateSavedPlaylistTracks(selectedSavedPlaylist, [...selectedSavedPlaylist.tracks, nextRef]);
  };

  const handleAddAllLoadedToPlaylist = async () => {
    if (!selectedSavedPlaylist || !token || localTracks.length === 0) return;
    const existingNames = new Set(selectedSavedPlaylist.tracks.map((t) => t.fileName));
    const additions: PlaylistTrackRef[] = localTracks
      .filter((t) => !existingNames.has(t.fileName))
      .map((t) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        fileName: t.fileName,
        title: t.title,
        artist: t.artist,
        durationSec: t.durationSec,
      }));
    if (additions.length === 0) {
      setStudioStatus('All currently loaded local tracks are already in this playlist.');
      return;
    }
    await updateSavedPlaylistTracks(selectedSavedPlaylist, [
      ...selectedSavedPlaylist.tracks,
      ...additions,
    ]);
    setStudioStatus(`Added ${additions.length} local tracks to "${selectedSavedPlaylist.name}".`);
  };

  const handleMovePlaylistTrack = async (index: number, delta: -1 | 1) => {
    if (!selectedSavedPlaylist) return;
    const target = index + delta;
    if (target < 0 || target >= selectedSavedPlaylist.tracks.length) return;
    const copy = [...selectedSavedPlaylist.tracks];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    await updateSavedPlaylistTracks(selectedSavedPlaylist, copy);
  };

  const handleRemovePlaylistTrack = async (trackId: string) => {
    if (!selectedSavedPlaylist) return;
    const next = selectedSavedPlaylist.tracks.filter((t) => t.id !== trackId);
    await updateSavedPlaylistTracks(selectedSavedPlaylist, next);
  };

  // --- Program Schedule Handlers (Unlimited Length + Required Date & Pre-Recorded Audio) ---
  const handleCreateProgram = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !progTitle.trim()) return;
    if (!progDate.trim()) {
      setStudioStatus('Please select a scheduled date for this program.');
      return;
    }
    if (!progAudioFileName.trim()) {
      setStudioStatus('Please attach a pre-recorded program audio file before scheduling.');
      return;
    }
    const parsedDur = Number(progDuration);
    const durationMinutes =
      progUnlimited || !progDuration.trim() || !Number.isFinite(parsedDur) || parsedDur <= 0
        ? null
        : Math.round(parsedDur);

    try {
      getEngine().init().catch(() => {});
      const res = await api.createProgram(
        {
          title: progTitle.trim(),
          host: progHost.trim() || '141 vybz Studio',
          category: progCategory.trim() || 'Broadcast',
          description: progDesc.trim(),
          dayOfWeek: progDay,
          scheduledDate: progDate,
          startTime: progTime,
          durationMinutes,
          audioFileName: progAudioFileName.trim(),
          mediaId: null,
        },
        token
      );
      onProgramsUpdated([res.program, ...programs]);
      setProgTitle('');
      setProgDesc('');
      setProgAudioFileName('');
      setStudioStatus(
        `Scheduled "${res.program.title}" for ${formatScheduleDate(res.program.scheduledDate)} at ${res.program.startTime} — will auto-start with "${res.program.audioFileName}".`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to create program');
    }
  };

  const handleDeleteProgram = async (id: string) => {
    if (!token) return;
    try {
      await api.deleteProgram(id, token);
      onProgramsUpdated(programs.filter((p) => p.id !== id));
    } catch {
      // ignore
    }
  };

  const handleLoadProgramIntoStudio = async (prog: ProgramItem) => {
    setSelectedProgramId(prog.id);
    setTitle(prog.title);
    setHost(prog.host);
    setCategory(prog.category);
    setTab('desk');

    const attachedTrack = findLocalTrackByFileName(prog.audioFileName);
    if (attachedTrack) {
      setDeckATrackId(attachedTrack.id);
      await getEngine().loadDeck('A', attachedTrack.objectUrl);
      setStudioStatus(
        `Loaded program "${prog.title}" and attached "${attachedTrack.fileName}" to Deck A.`
      );
    } else if (prog.audioFileName) {
      setStudioStatus(
        `Loaded "${prog.title}". Locate local file "${prog.audioFileName}" to play its pre-recorded audio.`
      );
    } else {
      setStudioStatus(
        `Loaded "${prog.title}". Attach a pre-recorded audio file or select any track on the Broadcast Desk to play.`
      );
    }
  };

  const launchProgramLive = useCallback(
    async (prog: ProgramItem, isAuto: boolean) => {
      const attachedTrack = findLocalTrackByFileName(prog.audioFileName);
      if (!prog.audioFileName || !attachedTrack) {
        setStudioStatus(
          prog.audioFileName
            ? `Cannot play "${prog.title}" until local file "${prog.audioFileName}" is loaded.`
            : `Cannot play "${prog.title}" — no pre-recorded audio file attached.`
        );
        return false;
      }

      const eng = getEngine();
      try {
        await eng.init();
      } catch {
        // ignore if suspended until interaction
      }

      // Stop playlist or Deck B if active so scheduled program broadcasts cleanly
      eng.stopPlaylist();
      eng.pauseDeck('B');
      setPlaylistPlaying(false);
      setDeckBPlaying(false);

      setSelectedProgramId(prog.id);
      setTitle(prog.title);
      setHost(prog.host);
      setCategory(prog.category);
      setDeckATrackId(attachedTrack.id);

      try {
        await eng.loadDeck('A', attachedTrack.objectUrl);
        eng.seekDeck('A', 0);
        await eng.playDeck('A');
        setDeckAPlaying(true);
      } catch (err) {
        setStudioStatus(
          isAuto
            ? `Scheduled program "${prog.title}" could not auto-play (${err instanceof Error ? err.message : 'audio blocked'}). Click Play Live to start.`
            : err instanceof Error
            ? err.message
            : 'Failed to play program audio.'
        );
        return false;
      }

      if (!eng.isPcmStreaming()) {
        eng.startStreaming(quality, (frame) => sendBinary(frame));
      }

      activeAutoProgramRef.current = isAuto
        ? {
            programId: prog.id,
            startedAtMs: Date.now(),
            durationMinutes: prog.durationMinutes,
          }
        : null;

      startBroadcast({
        mode: micEnabled ? 'mixed' : 'media',
        title: prog.title,
        host: prog.host,
        category: prog.category,
        programId: prog.id,
        mediaTitle: formatTrackLabel(attachedTrack),
        isMediaPlaying: true,
        sampleRate: quality,
      });

      setStudioStatus(
        isAuto
          ? `Auto-started scheduled program "${prog.title}" live (${formatTrackLabel(attachedTrack)}).`
          : `Scheduled program "${prog.title}" is now broadcasting live from Deck A.`
      );
      return true;
    },
    [findLocalTrackByFileName, getEngine, quality, sendBinary, micEnabled, startBroadcast]
  );

  const handlePlayProgramLive = async (prog: ProgramItem) => {
    await launchProgramLive(prog, false);
  };

  const completeActiveAutoProgram = useCallback(
    (reason: 'ended' | 'duration') => {
      const active = activeAutoProgramRef.current;
      if (!active) return;
      activeAutoProgramRef.current = null;
      engineRef.current?.pauseDeck('A');
      setDeckAPlaying(false);

      if (micEnabled || deckBPlaying || playlistPlaying) {
        updateBroadcast({ programId: null });
        setStudioStatus(
          reason === 'duration'
            ? 'Scheduled program duration ended. Studio mic/mixer remains live.'
            : 'Scheduled program audio finished. Studio mic/mixer remains live.'
        );
      } else {
        engineRef.current?.stopStreaming();
        stopBroadcast();
        setStudioStatus(
          reason === 'duration'
            ? 'Scheduled program completed its scheduled duration and returned Offline.'
            : 'Scheduled program finished playing and returned Offline.'
        );
      }
    },
    [micEnabled, deckBPlaying, playlistPlaying, updateBroadcast, stopBroadcast]
  );

  const deckAEndedRef = useRef<() => void>(() => {});
  deckAEndedRef.current = () => {
    setDeckAPlaying(false);
    if (activeAutoProgramRef.current) {
      completeActiveAutoProgram('ended');
    }
  };

  useEffect(() => {
    const eng = getEngine();
    eng.setOnDeckEnded('A', () => deckAEndedRef.current());
    eng.setOnDeckEnded('B', () => setDeckBPlaying(false));
  }, [getEngine]);

  // Pre-unlock Studio AudioContext on any user gesture while authenticated so auto-scheduled programs play seamlessly
  useEffect(() => {
    if (!token) return;
    const unlockAudio = () => {
      getEngine().init().catch(() => {});
    };
    window.addEventListener('pointerdown', unlockAudio, { passive: true, once: true });
    window.addEventListener('keydown', unlockAudio, { passive: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, [token, getEngine]);

  // 1-second studio scheduler clock
  useEffect(() => {
    if (!token) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [token]);

  // Evaluate due scheduled programs & active program durations every second
  useEffect(() => {
    if (!token) return;

    const activeAuto = activeAutoProgramRef.current;
    if (
      activeAuto &&
      activeAuto.durationMinutes !== null &&
      activeAuto.durationMinutes > 0 &&
      nowTick - activeAuto.startedAtMs >= activeAuto.durationMinutes * 60_000
    ) {
      completeActiveAutoProgram('duration');
    }

    if (!autoStartPrograms || programs.length === 0) return;

    const nowDate = new Date(nowTick);
    const todayStr = toLocalDateStr(nowDate);

    for (const prog of programs) {
      if (prog.dayOfWeek === 'One-Time' && prog.status === 'completed') continue;
      if (prog.status === 'live' && broadcast.status === 'live' && broadcast.programId === prog.id) {
        continue;
      }

      const scheduledMs = getProgramScheduledTimestampForDate(prog, nowDate);
      if (scheduledMs === null) continue;

      const elapsedSinceStartMs = nowTick - scheduledMs;
      if (elapsedSinceStartMs < 0 || elapsedSinceStartMs >= 90_000) continue;

      const slotKey = `${prog.id}|${todayStr}|${prog.startTime}`;
      if (triggeredSlotsRef.current.has(slotKey)) continue;

      const attachedTrack = findLocalTrackByFileName(prog.audioFileName);
      if (!attachedTrack) {
        if (!missingAlertedSlotsRef.current.has(slotKey)) {
          missingAlertedSlotsRef.current.add(slotKey);
          setStudioStatus(
            `Scheduled program "${prog.title}" (${prog.startTime}) is due now — locate local file "${prog.audioFileName}" to start it.`
          );
        }
        continue;
      }

      triggeredSlotsRef.current.add(slotKey);
      launchProgramLive(prog, true).catch(() => {});
      break;
    }
  }, [
    token,
    autoStartPrograms,
    nowTick,
    programs,
    broadcast.status,
    broadcast.programId,
    findLocalTrackByFileName,
    launchProgramLive,
    completeActiveAutoProgram,
  ]);

  const nextUpcomingProgram = useMemo(() => {
    let best: { program: ProgramItem; timestamp: number } | null = null;
    for (const prog of programs) {
      const ts = getNextScheduledTimestamp(prog, nowTick);
      if (ts !== null && (!best || ts < best.timestamp)) {
        best = { program: prog, timestamp: ts };
      }
    }
    return best;
  }, [programs, nowTick]);

  // --- Station Branding & Logo Handlers ---
  const handleLogoUpload = async (file: File) => {
    if (!token) return;
    setUploadingLogo(true);
    try {
      const res = await api.uploadLogo(file, token);
      onStationUpdated(res.station);
      setStudioStatus('Station logo updated across all connected listeners.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Logo upload failed');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    if (!token) return;
    try {
      const res = await api.deleteLogo(token);
      onStationUpdated(res.station);
      setStudioStatus('Custom logo removed.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
      }
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    try {
      const res = await api.updateStation(
        {
          name: brandName.trim() || '141 vybz',
          tagline: brandTagline.trim() || 'Live Broadcast & Studio',
          frequencyLabel: brandFreq.trim() || '141.0 DIGITAL',
          description: brandDesc.trim(),
        },
        token
      );
      onStationUpdated(res.station);
      setStudioStatus('Station details saved.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onTokenChange(null);
        return;
      }
      setStudioStatus(err instanceof Error ? err.message : 'Failed to update station');
    }
  };

  const handleLogout = async () => {
    await api.logoutAdmin(token).catch(() => {});
    onTokenChange(null);
  };

  return (
    <div className="min-h-[calc(100vh-5rem)]">
      {/* Hidden PC Folder & Phone/PC Audio Pickers (Zero server audio uploads) */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm,.opus"
        className="hidden"
        onChange={(e) => {
          handleLocalFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={filesInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm,.opus"
        className="hidden"
        onChange={(e) => {
          handleLocalFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={targetedFileInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm,.opus"
        className="hidden"
        onChange={(e) => {
          handleTargetedFileSelected(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Dedicated Sticky Admin Top Bar & Broadcast Control Room Navigation */}
      <header className="sticky top-0 z-40 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-100/95 dark:bg-zinc-950/95 backdrop-blur-md">
        <div
          className={`w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-6 ${
            token ? 'border-b border-zinc-200/70 dark:border-zinc-800/70' : ''
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <StationLogoMark
              logoUrl={station.logoUrl}
              logoFit={station.logoFit}
              name={station.name}
              size="sm"
            />
            <div className="min-w-0">
              <span className="text-base font-bold text-zinc-950 dark:text-zinc-50 block truncate">
                {station.name} Studio
              </span>
              <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {isLive ? 'Online · Live Now' : 'Offline'} · {listenerCount} listeners
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {token && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/90">
                <span
                  className={`text-xs font-semibold ${
                    isLive ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {isLive ? 'Online' : 'Offline'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isLive}
                  aria-label="Toggle studio online or offline"
                  onClick={handleToggleOnlineOfflineSwitch}
                  className={`relative inline-flex h-5 w-10 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    isLive ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      isLive ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onOpenListener}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Listener View</span>
            </button>
          </div>
        </div>

        {token && (
          <div className="w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-zinc-950 dark:text-zinc-50 leading-tight">
                Broadcast Control Room
              </h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Stream live audio directly from your PC or phone storage, manage playlists, schedule unlimited programs, and view analytics
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-900 overflow-x-auto max-w-full">
                {(
                  [
                    { id: 'desk', label: 'Broadcast Desk' },
                    { id: 'library', label: 'Playlists & Programs' },
                    { id: 'brand', label: 'Logo & Station' },
                    { id: 'analytics', label: 'Analytics' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      tab === item.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Lock</span>
              </button>
            </div>
          </div>
        )}
      </header>

      <StudioAuthGate token={token} onAuthenticated={(t) => onTokenChange(t)}>
        <div className="w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {studioStatus && (
            <div className="px-4 py-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-4">
              <span>{studioStatus}</span>
              <button
                type="button"
                onClick={() => setStudioStatus(null)}
                className="underline text-[11px] shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: LIVE BROADCAST DESK */}
          {tab === 'desk' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left 5 Cols: Program Metadata, Master Output Bus Visualizer, Transmission, Mic & Local Recorder */}
              <div className="lg:col-span-5 space-y-5">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-5">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      Program Metadata &amp; Transmission
                    </h2>
                    {programs.length > 0 && (
                      <select
                        value={selectedProgramId}
                        onChange={(e) => {
                          const prog = programs.find((p) => p.id === e.target.value);
                          if (prog) handleLoadProgramIntoStudio(prog);
                          else setSelectedProgramId('');
                        }}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-800 dark:text-zinc-200 max-w-[190px]"
                      >
                        <option value="">Load scheduled program...</option>
                        {programs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({p.startTime})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2 space-y-1">
                      <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Broadcast / Prayer Title
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        onBlur={() => isLive && updateBroadcast({ title })}
                        placeholder="e.g., Morning Prayer Session"
                        className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Host / Minister
                      </label>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        onBlur={() => isLive && updateBroadcast({ host })}
                        className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Category
                      </label>
                      <input
                        type="text"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        onBlur={() => isLive && updateBroadcast({ category })}
                        className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  {/* Master Output Spectrum & VU */}
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-950 p-4 space-y-3">
                    <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      <span>MASTER OUTPUT BUS</span>
                      <span>{Math.round(levels.masterLevel * 100)}% RMS</span>
                    </div>
                    <AudioSpectrum
                      getFrequencyData={getMasterFrequencyData}
                      active={micEnabled || deckAPlaying || deckBPlaying || playlistPlaying}
                      height={72}
                    />
                  </div>

                  {/* Live Transmission Primary Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <div className="flex items-center gap-2">
                      <select
                        value={quality}
                        onChange={(e) => {
                          const q = Number(e.target.value) as StudioQuality;
                          setQuality(q);
                          engineRef.current?.setTargetSampleRate(q);
                          if (isLive) updateBroadcast({ sampleRate: q });
                        }}
                        className="px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-800 dark:text-zinc-200"
                      >
                        <option value={24000}>24 kHz · Low-Latency Voice</option>
                        <option value={48000}>48 kHz · Studio HD</option>
                      </select>

                      <button
                        type="button"
                        onClick={async () => {
                          const next = !monitorOn;
                          setMonitorOn(next);
                          const eng = getEngine();
                          await eng.init();
                          eng.setMonitorEnabled(next);
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors ${
                          monitorOn
                            ? 'border-amber-500/60 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300'
                        }`}
                      >
                        <Headphones className="w-3.5 h-3.5" />
                        <span>Monitor</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2.5">
                      {isLive && (
                        <button
                          type="button"
                          onClick={handleStopBroadcast}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-500 transition-colors"
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                          <span>End Broadcast</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleGoLiveStudioMix}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 transition-colors"
                      >
                        <Radio className="w-4 h-4" />
                        <span>{isLive ? 'Streaming Live' : 'Go Live (Mic / Mixer)'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Microphone & Local Session Recorder Card */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                        Microphone &amp; Session Recorder
                      </h3>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Capture live voice or download mix directly to your PC/Phone
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleToggleMic}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                          micEnabled
                            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                            : 'border border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {micEnabled ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                        <span>{micEnabled ? 'Mic Active' : 'Enable Mic'}</span>
                      </button>

                      {micEnabled && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = !micMuted;
                            setMicMuted(next);
                            getEngine().setMicMuted(next);
                          }}
                          className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors ${
                            micMuted
                              ? 'border-red-500/40 bg-red-500/10 text-red-500'
                              : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300'
                          }`}
                        >
                          {micMuted ? 'Muted' : 'Mute'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Mic Gain + VU */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-600 dark:text-zinc-400">Mic Input Gain</span>
                        <span className="tabular-nums text-zinc-900 dark:text-zinc-200">
                          {Math.round(micVol * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={micVol}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMicVol(v);
                          getEngine().setMicVolume(v);
                        }}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-600 dark:text-zinc-400">Input Level</span>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={autoDuck}
                            onChange={(e) => {
                              setAutoDuck(e.target.checked);
                              getEngine().setAutoDuck(e.target.checked);
                            }}
                            className="accent-amber-500"
                          />
                          <span className="text-zinc-600 dark:text-zinc-400">Auto-duck music</span>
                        </label>
                      </div>
                      <div className="h-2.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-75"
                          style={{ width: `${Math.min(100, Math.round(levels.micLevel * 100))}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Local Live Recorder */}
                  <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={handleToggleRecord}
                      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                        isRecording
                          ? 'border-red-500 bg-red-500/15 text-red-500'
                          : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <Circle
                        className={`w-3 h-3 ${isRecording ? 'fill-red-500 text-red-500' : 'fill-current'}`}
                      />
                      <span>{isRecording ? 'Stop Recording' : 'Record Live Mix'}</span>
                    </button>

                    {recordedBlob && (
                      <button
                        type="button"
                        onClick={handleDownloadRecording}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Recording (.webm)</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Middle 4 Cols: Local Music Playlist Broadcast Player, Dual Local Decks & Chat Moderation */}
              <div className="lg:col-span-4 space-y-5">
                {/* Music Playlist Broadcast Deck */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                        <ListMusic className="w-4 h-4 text-amber-500" />
                        <span>Music Playlist Broadcast</span>
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Stream local PC/Phone folders live without saving audio files in the app
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => folderInputRef.current?.click()}
                        disabled={loadingLocalFiles}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        title="Load entire music folder from PC"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-amber-500" />
                        <span>Folder</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => filesInputRef.current?.click()}
                        disabled={loadingLocalFiles}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        title="Select audio files from PC or Phone"
                      >
                        <FileAudio className="w-3.5 h-3.5 text-amber-500" />
                        <span>Files</span>
                      </button>
                    </div>
                  </div>

                  {/* Active Playlist Selector */}
                  <div className="flex items-center gap-2">
                    <select
                      value={activePlaylistId}
                      onChange={(e) => {
                        setActivePlaylistId(e.target.value);
                        setPlaylistTrackIndex(0);
                      }}
                      className="flex-1 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    >
                      <option value="__local_queue__">
                        Loaded Device Folder / Files ({localTracks.length} ready)
                      </option>
                      {playlists.map((pl) => (
                        <option key={pl.id} value={pl.id}>
                          Playlist: {pl.name} ({pl.tracks.length} tracks)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setTab('library')}
                      className="px-2.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
                    >
                      Manage
                    </button>
                  </div>

                  {/* Now Playing Track Box */}
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/80 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                          {currentQueueItem ? currentQueueItem.title : 'No Track Selected'}
                        </p>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                          {currentQueueItem
                            ? `${currentQueueItem.artist} · Track ${playlistTrackIndex + 1} of ${activeQueueItems.length}`
                            : 'Pick a PC folder or phone audio files to begin broadcasting'}
                        </p>
                      </div>
                      <div className="w-20 h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden shrink-0">
                        <div
                          className="h-full bg-amber-500 transition-all duration-75"
                          style={{
                            width: `${Math.min(100, Math.round(levels.playlistLevel * 100))}%`,
                          }}
                        />
                      </div>
                    </div>

                    {/* Progress Scrubber */}
                    <div className="space-y-1">
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, playlistProgress.duration || 1)}
                        step={0.5}
                        value={Math.min(playlistProgress.currentTime, playlistProgress.duration || 1)}
                        disabled={!playlistPlaying && playlistProgress.duration === 0}
                        onChange={(e) => getEngine().seekPlaylist(Number(e.target.value))}
                        className="studio-slider w-full"
                      />
                      <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        <span>{formatDurationSec(playlistProgress.currentTime)}</span>
                        <span>{formatDurationSec(playlistProgress.duration)}</span>
                      </div>
                    </div>

                    {/* Transport Controls */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPlaylistShuffle((s) => !s)}
                          aria-label="Toggle shuffle"
                          className={`p-2 rounded-lg border transition-colors ${
                            playlistShuffle
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-500'
                              : 'border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          <Shuffle className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlaylistRepeat((r) => !r)}
                          aria-label="Toggle repeat playlist"
                          className={`p-2 rounded-lg border transition-colors ${
                            playlistRepeat
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-500'
                              : 'border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          <Repeat className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handlePrevPlaylistTrack}
                          disabled={activeQueueItems.length === 0}
                          aria-label="Previous track"
                          className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <SkipBack className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={handleTogglePlaylistPlay}
                          disabled={activeQueueItems.length === 0}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 disabled:opacity-40 transition-colors"
                        >
                          {playlistPlaying ? (
                            <>
                              <Pause className="w-3.5 h-3.5 fill-current" />
                              <span>Pause</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Play Live</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNextPlaylistTrack()}
                          disabled={activeQueueItems.length === 0}
                          aria-label="Next track"
                          className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <SkipForward className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Playlist Volume */}
                    <div className="space-y-1 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-500 dark:text-zinc-400">Playlist Level</span>
                        <span className="tabular-nums text-zinc-800 dark:text-zinc-200">
                          {Math.round(playlistVol * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.2}
                        step={0.02}
                        value={playlistVol}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setPlaylistVol(v);
                          getEngine().setPlaylistVolume(v);
                        }}
                        className="studio-slider w-full"
                      />
                    </div>
                  </div>

                  {/* Quick Clickable Queue Preview */}
                  {activeQueueItems.length > 0 && (
                    <div className="max-h-36 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 rounded-lg border border-zinc-200 dark:border-zinc-800">
                      {activeQueueItems.map((item, idx) => {
                        const isActiveRow = idx === playlistTrackIndex && playlistPlaying;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => playQueueTrackAt(idx)}
                            className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                              isActiveRow
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold'
                                : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/60 text-zinc-800 dark:text-zinc-200'
                            }`}
                          >
                            <span className="truncate">
                              {idx + 1}. {item.title}
                            </span>
                            <span className="tabular-nums text-[11px] text-zinc-500 shrink-0">
                              {item.localTrack ? formatDurationSec(item.durationSec) : 'Load file'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Dual Local Audio Decks A & B */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      Dual Local Decks &amp; Crossfader
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      In live mode, select any song of your choice on Deck A or B to play &amp; mix live
                    </p>
                  </div>

                  {(['A', 'B'] as const).map((deck) => {
                    const selectedId = deck === 'A' ? deckATrackId : deckBTrackId;
                    const setSelectedId = deck === 'A' ? setDeckATrackId : setDeckBTrackId;
                    const playing = deck === 'A' ? deckAPlaying : deckBPlaying;
                    const level = deck === 'A' ? levels.deckALevel : levels.deckBLevel;
                    const track = localTracks.find((t) => t.id === selectedId);

                    return (
                      <div
                        key={deck}
                        className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/80 p-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                            DECK {deck}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openTargetedFilePicker({ type: 'deck', deck })}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            >
                              <FileAudio className="w-3 h-3 text-amber-500" />
                              <span>Pick Song</span>
                            </button>
                            <div className="w-20 h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                              <div
                                className="h-full bg-amber-500 transition-all duration-75"
                                style={{ width: `${Math.min(100, Math.round(level * 100))}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        <select
                          value={selectedId}
                          onChange={(e) => setSelectedId(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                        >
                          <option value="">
                            {localTracks.length === 0
                              ? 'Attach a song using Pick Song or Folder...'
                              : 'Select attached song for Deck ' + deck + '...'}
                          </option>
                          {localTracks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.title} — {t.artist}
                            </option>
                          ))}
                        </select>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={!track}
                            onClick={() => handleToggleDeck(deck)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                          >
                            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                            <span>{playing ? 'Pause Mix' : 'Play in Mix'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={!track}
                            onClick={() => handleBroadcastLocalDeck(deck)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40 hover:opacity-90 transition-opacity"
                          >
                            <Radio className="w-3.5 h-3.5" />
                            <span>Broadcast Live</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                        <span>Deck A</span>
                        <span>Crossfader</span>
                        <span>Deck B</span>
                      </div>
                      <input
                        type="range"
                        min={-1}
                        max={1}
                        step={0.02}
                        value={crossfader}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setCrossfader(v);
                          getEngine().setCrossfader(v);
                        }}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-600 dark:text-zinc-400">Deck Master Level</span>
                        <span className="tabular-nums text-zinc-900 dark:text-zinc-200">
                          {Math.round(deckGain * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.2}
                        step={0.02}
                        value={deckGain}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setDeckGain(v);
                          getEngine().setDeckMasterGain(v);
                        }}
                        className="studio-slider w-full"
                      />
                    </div>
                  </div>
                </div>

                {/* Studio Host Chat Moderation */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      Listener Chat Desk
                    </h2>
                    <span className="text-xs tabular-nums text-zinc-500">{chat.length} messages</span>
                  </div>

                  <div className="max-h-52 overflow-y-auto space-y-3 pr-1">
                    {chat.length === 0 ? (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center">
                        No listener chat messages yet.
                      </p>
                    ) : (
                      chat.slice(-20).map((msg) => (
                        <div key={msg.id} className="flex items-start justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span
                              className={
                                msg.role === 'host'
                                  ? 'font-semibold text-amber-500'
                                  : 'font-semibold text-zinc-900 dark:text-zinc-100'
                              }
                            >
                              {msg.sender}:{' '}
                            </span>
                            <span className="text-zinc-700 dark:text-zinc-300 break-words">{msg.text}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => onPinChat(msg.id)}
                              title={msg.pinned ? 'Unpin' : 'Pin announcement'}
                              className={`p-1 rounded ${
                                msg.pinned ? 'text-amber-500' : 'text-zinc-400 hover:text-amber-500'
                              }`}
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteChat(msg.id)}
                              title="Delete message"
                              className="p-1 text-zinc-400 hover:text-red-500 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!hostChatText.trim()) return;
                      onSendHostChat(hostChatText.trim());
                      setHostChatText('');
                    }}
                    className="flex items-center gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800"
                  >
                    <input
                      type="text"
                      value={hostChatText}
                      onChange={(e) => setHostChatText(e.target.value)}
                      placeholder="Reply as Studio Host..."
                      maxLength={500}
                      className="flex-1 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="submit"
                      disabled={!hostChatText.trim()}
                      className="px-3 py-2 rounded-lg bg-amber-500 text-zinc-950 font-semibold text-xs hover:bg-amber-400 disabled:opacity-40"
                      aria-label="Send host reply"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>
                </div>
              </div>

              {/* Right 3 Cols (Sticky): Scheduled Programs Lineup */}
              <div className="lg:col-span-3 lg:sticky lg:top-36 space-y-5">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-amber-500" />
                        <span>Scheduled Programs</span>
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Auto-starts on schedule · {programs.length} slots
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setAutoStartPrograms((v) => !v)}
                        aria-pressed={autoStartPrograms}
                        className={`px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors ${
                          autoStartPrograms
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {autoStartPrograms ? 'Auto: On' : 'Auto: Off'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab('library')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Schedule</span>
                      </button>
                    </div>
                  </div>

                  {nextUpcomingProgram && (
                    <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/80 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-zinc-700 dark:text-zinc-300">
                        <span className="font-semibold text-amber-500">Next:</span>{' '}
                        {nextUpcomingProgram.program.title} ({nextUpcomingProgram.program.startTime})
                      </span>
                      <span className="tabular-nums font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">
                        {autoStartPrograms
                          ? `in ${formatCountdownMs(nextUpcomingProgram.timestamp - nowTick)}`
                          : 'Auto paused'}
                      </span>
                    </div>
                  )}

                  {programs.length === 0 ? (
                    <div className="py-8 px-3 text-center space-y-3 border border-dashed border-zinc-200 dark:border-zinc-800 rounded-lg">
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        No programs scheduled yet.
                      </p>
                      <button
                        type="button"
                        onClick={() => setTab('library')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Program</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-[calc(100vh-14rem)] overflow-y-auto pr-1">
                      {programs.map((prog) => {
                        const progLive = prog.status === 'live' && isLive;
                        const attachedTrack = findLocalTrackByFileName(prog.audioFileName);
                        return (
                          <div
                            key={prog.id}
                            className={`rounded-lg border p-3.5 space-y-2.5 transition-colors ${
                              progLive
                                ? 'border-amber-500/60 bg-amber-500/10'
                                : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                              <span className="inline-flex items-center gap-1 font-medium text-zinc-700 dark:text-zinc-300 truncate">
                                <Clock className="w-3 h-3 text-amber-500 shrink-0" />
                                <span className="truncate">
                                  {prog.scheduledDate ? `${formatScheduleDate(prog.scheduledDate)} · ` : ''}
                                  {prog.dayOfWeek} · {prog.startTime}
                                </span>
                              </span>
                              <span
                                className={
                                  progLive
                                    ? 'text-amber-500 font-semibold'
                                    : 'text-zinc-500 dark:text-zinc-400'
                                }
                              >
                                {progLive
                                  ? 'Live Now'
                                  : prog.durationMinutes
                                  ? `${prog.durationMinutes} min`
                                  : 'Unlimited'}
                              </span>
                            </div>

                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                                {prog.title}
                              </p>
                              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                                {prog.host} · {prog.category}
                              </p>
                              <p className="text-[11px] mt-1 flex items-center gap-1 truncate">
                                {attachedTrack ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 truncate">
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{attachedTrack.fileName}</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 truncate">
                                    <AlertCircle className="w-3 h-3 shrink-0" />
                                    <span className="truncate">
                                      {prog.audioFileName
                                        ? `Locate: ${prog.audioFileName}`
                                        : 'No audio attached'}
                                    </span>
                                  </span>
                                )}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() => handleLoadProgramIntoStudio(prog)}
                                className="flex-1 px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                              >
                                Load to Desk
                              </button>
                              {attachedTrack ? (
                                <button
                                  type="button"
                                  onClick={() => handlePlayProgramLive(prog)}
                                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-500 text-zinc-950 text-[11px] font-semibold hover:bg-amber-400 transition-colors shrink-0"
                                >
                                  <Radio className="w-3 h-3" />
                                  <span>Play Live</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openTargetedFilePicker({ type: 'program', programId: prog.id })
                                  }
                                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md border border-amber-500/50 text-amber-600 dark:text-amber-400 text-[11px] font-semibold hover:bg-amber-500/10 transition-colors shrink-0"
                                >
                                  <FileAudio className="w-3 h-3" />
                                  <span>{prog.audioFileName ? 'Locate' : 'Attach'}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: LOCAL FOLDERS, MUSIC PLAYLISTS & UNLIMITED PROGRAM SCHEDULER */}
          {tab === 'library' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 6 Cols: Local Device Audio Loader & Playlist Builder */}
              <div className="lg:col-span-6 space-y-5">
                {/* Local PC / Phone Folder Loader */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                        Local PC &amp; Phone Audio Source
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                        No audio files are saved in this app. Select a music folder or audio files from your device to broadcast live.
                      </p>
                    </div>
                    {localTracks.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearLocalTracks}
                        className="text-xs text-zinc-500 hover:text-red-500 shrink-0"
                      >
                        Clear ({localTracks.length})
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      disabled={loadingLocalFiles}
                      className="flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 hover:border-amber-500 text-xs font-semibold text-zinc-800 dark:text-zinc-200 transition-colors"
                    >
                      <FolderOpen className="w-4 h-4 text-amber-500 shrink-0" />
                      <span>{loadingLocalFiles ? 'Scanning...' : 'Load Folder from PC'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => filesInputRef.current?.click()}
                      disabled={loadingLocalFiles}
                      className="flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 hover:border-amber-500 text-xs font-semibold text-zinc-800 dark:text-zinc-200 transition-colors"
                    >
                      <FileAudio className="w-4 h-4 text-amber-500 shrink-0" />
                      <span>Select Files (PC / Phone)</span>
                    </button>
                  </div>

                  {localTracks.length > 0 && (
                    <div className="divide-y divide-zinc-200 dark:divide-zinc-800 rounded-lg border border-zinc-200 dark:border-zinc-800 max-h-60 overflow-y-auto">
                      {localTracks.map((t) => (
                        <div key={t.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {t.title}
                            </p>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                              {t.artist} · {formatDurationSec(t.durationSec)}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {selectedSavedPlaylist && (
                              <button
                                type="button"
                                onClick={() => handleAddTrackToActivePlaylist(t)}
                                className="px-2 py-1 text-[11px] rounded border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                              >
                                + Playlist
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleBroadcastSingleLocalTrack(t)}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded bg-amber-500 text-zinc-950 hover:bg-amber-400"
                            >
                              Broadcast
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Music Playlists Builder */}
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                        Music Playlists
                      </h3>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Organize track order while keeping all audio files strictly on your local storage
                      </p>
                    </div>
                    <span className="text-xs tabular-nums text-zinc-500">{playlists.length} saved</span>
                  </div>

                  <form onSubmit={handleCreatePlaylist} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newPlaylistName}
                      onChange={(e) => setNewPlaylistName(e.target.value)}
                      placeholder="New playlist name (e.g. Morning Worship Mix)"
                      className="flex-1 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="submit"
                      disabled={!newPlaylistName.trim() || savingPlaylist}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Create</span>
                    </button>
                  </form>

                  {playlists.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {playlists.map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => {
                            setActivePlaylistId(pl.id);
                            setPlaylistTrackIndex(0);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            activePlaylistId === pl.id
                              ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                          }`}
                        >
                          {pl.name} ({pl.tracks.length})
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedSavedPlaylist ? (
                    <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {selectedSavedPlaylist.name}
                        </span>
                        <div className="flex items-center gap-2">
                          {localTracks.length > 0 && (
                            <button
                              type="button"
                              onClick={handleAddAllLoadedToPlaylist}
                              disabled={savingPlaylist}
                              className="px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            >
                              + Add All Loaded ({localTracks.length})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeletePlaylist(selectedSavedPlaylist.id)}
                            className="p-1.5 text-zinc-400 hover:text-red-500 rounded"
                            aria-label={`Delete ${selectedSavedPlaylist.name}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {selectedSavedPlaylist.tracks.length === 0 ? (
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center border border-dashed border-zinc-200 dark:border-zinc-800 rounded-lg">
                          Load audio files above and click &ldquo;+ Playlist&rdquo; or &ldquo;+ Add All Loaded&rdquo;.
                        </p>
                      ) : (
                        <div className="divide-y divide-zinc-200 dark:divide-zinc-800 rounded-lg border border-zinc-200 dark:border-zinc-800 max-h-72 overflow-y-auto">
                          {selectedSavedPlaylist.tracks.map((tr, idx) => {
                            const matchedLocal = findLocalTrackForRef(tr);
                            return (
                              <div
                                key={tr.id}
                                className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <span className="tabular-nums text-zinc-400 w-4">{idx + 1}.</span>
                                  <div className="min-w-0">
                                    <p className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                      {tr.title}
                                    </p>
                                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5 truncate">
                                      <span>{tr.artist}</span>
                                      <span>·</span>
                                      {matchedLocal ? (
                                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                          <CheckCircle2 className="w-3 h-3" /> Ready on device
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                                          <AlertCircle className="w-3 h-3" /> Load folder to play
                                        </span>
                                      )}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  {matchedLocal && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActivePlaylistId(selectedSavedPlaylist.id);
                                        playQueueTrackAt(idx);
                                      }}
                                      className="px-2 py-1 rounded bg-amber-500 text-zinc-950 font-semibold text-[11px]"
                                    >
                                      Play
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleMovePlaylistTrack(idx, -1)}
                                    disabled={idx === 0}
                                    className="p-1 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 disabled:opacity-30"
                                    aria-label="Move track up"
                                  >
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleMovePlaylistTrack(idx, 1)}
                                    disabled={idx === selectedSavedPlaylist.tracks.length - 1}
                                    className="p-1 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 disabled:opacity-30"
                                    aria-label="Move track down"
                                  >
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRemovePlaylistTrack(tr.id)}
                                    className="p-1 text-zinc-400 hover:text-red-500"
                                    aria-label="Remove track from playlist"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 pt-2">
                      Create a named playlist above to organize tracks from your PC or phone folders.
                    </p>
                  )}
                </div>
              </div>

              {/* Right 6 Cols: Unlimited Program Schedule Manager */}
              <div className="lg:col-span-6 space-y-5">
                <form
                  onSubmit={handleCreateProgram}
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      Schedule Program
                    </h2>
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-500">
                      <InfinityIcon className="w-3.5 h-3.5" />
                      Unlimited length supported
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      required
                      value={progTitle}
                      onChange={(e) => setProgTitle(e.target.value)}
                      placeholder="Program title (e.g. All-Night Prayer & Worship)"
                      className="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                    <input
                      type="text"
                      value={progHost}
                      onChange={(e) => setProgHost(e.target.value)}
                      placeholder="Host"
                      className="px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                    <input
                      type="text"
                      value={progCategory}
                      onChange={(e) => setProgCategory(e.target.value)}
                      placeholder="Category"
                      className="px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                    <select
                      value={progDay}
                      onChange={(e) => setProgDay(e.target.value)}
                      className="px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    >
                      {[
                        'One-Time',
                        'Daily',
                        'Sundays',
                        'Mondays',
                        'Tuesdays',
                        'Wednesdays',
                        'Thursdays',
                        'Fridays',
                        'Saturdays',
                      ].map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="date"
                        required
                        value={progDate}
                        onChange={(e) => setProgDate(e.target.value)}
                        aria-label="Scheduled broadcast date"
                        className="px-2.5 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                      />
                      <input
                        type="time"
                        value={progTime}
                        onChange={(e) => setProgTime(e.target.value)}
                        aria-label="Scheduled start time"
                        className="px-2.5 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                      />
                    </div>

                    <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 px-3 py-2">
                      <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={progUnlimited}
                          onChange={(e) => setProgUnlimited(e.target.checked)}
                          className="accent-amber-500"
                        />
                        <span>Unlimited program length</span>
                      </label>

                      {!progUnlimited && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={1}
                            value={progDuration}
                            onChange={(e) => setProgDuration(e.target.value)}
                            placeholder="Minutes (any length)"
                            className="w-36 px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                          />
                          <span className="text-xs text-zinc-500">min</span>
                        </div>
                      )}
                    </div>

                    {/* Required Pre-Recorded Program Audio File Input */}
                    <div className="sm:col-span-2 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-950/60 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                          Pre-Recorded Program Audio File <span className="text-amber-500">*</span>
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Required to schedule (streams from local PC/Phone)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openTargetedFilePicker({ type: 'schedule' })}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:border-amber-500 transition-colors"
                        >
                          <FileAudio className="w-3.5 h-3.5 text-amber-500" />
                          <span>
                            {progAudioFileName ? 'Change Audio File' : 'Select Program Audio File'}
                          </span>
                        </button>

                        {localTracks.length > 0 && (
                          <select
                            value={progAudioFileName}
                            onChange={(e) => setProgAudioFileName(e.target.value)}
                            className="flex-1 min-w-[180px] px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                          >
                            <option value="">Or pick from loaded local files...</option>
                            {localTracks.map((t) => (
                              <option key={t.id} value={t.fileName}>
                                {t.fileName} ({formatDurationSec(t.durationSec)})
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {progAudioFileName ? (
                        <div className="flex items-center justify-between gap-2 text-xs text-emerald-600 dark:text-emerald-400">
                          <span className="inline-flex items-center gap-1.5 truncate">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate font-medium">{progAudioFileName}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => setProgAudioFileName('')}
                            className="text-[11px] text-zinc-500 hover:text-red-500 shrink-0"
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Attach a pre-recorded program audio file to enable saving.</span>
                        </p>
                      )}
                    </div>

                    <textarea
                      rows={2}
                      value={progDesc}
                      onChange={(e) => setProgDesc(e.target.value)}
                      placeholder="Short program description..."
                      className="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!progTitle.trim() || !progAudioFileName.trim()}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Program to Schedule</span>
                  </button>
                </form>

                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 divide-y divide-zinc-200 dark:divide-zinc-800">
                  <div className="px-5 py-3.5 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Scheduled Programs
                    </h3>
                    <span className="text-xs tabular-nums text-zinc-500">{programs.length} slots</span>
                  </div>
                  {programs.length === 0 ? (
                    <p className="p-6 text-xs text-zinc-500 dark:text-zinc-400">
                      No programs scheduled yet.
                    </p>
                  ) : (
                    programs.map((p) => {
                      const attachedTrack = findLocalTrackByFileName(p.audioFileName);
                      return (
                        <div key={p.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {p.title}
                            </p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                              {p.scheduledDate ? `${formatScheduleDate(p.scheduledDate)} · ` : ''}
                              {p.dayOfWeek} · {p.startTime} ·{' '}
                              {p.durationMinutes ? `${p.durationMinutes} min` : 'Unlimited'} · {p.host}
                            </p>
                            <p className="text-[11px] mt-0.5 flex items-center gap-1 truncate">
                              {attachedTrack ? (
                                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 truncate">
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  <span className="truncate">{attachedTrack.fileName}</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 truncate">
                                  <AlertCircle className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {p.audioFileName
                                      ? `Audio: ${p.audioFileName} (load local file to play)`
                                      : 'No audio attached yet'}
                                  </span>
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {attachedTrack ? (
                              <button
                                type="button"
                                onClick={() => handlePlayProgramLive(p)}
                                className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md bg-amber-500 text-zinc-950 hover:bg-amber-400"
                              >
                                Play Live
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openTargetedFilePicker({ type: 'program', programId: p.id })}
                                className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                              >
                                {p.audioFileName ? 'Locate File' : 'Attach Audio'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleLoadProgramIntoStudio(p)}
                              className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
                            >
                              Load
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteProgram(p.id)}
                              aria-label={`Delete ${p.title}`}
                              className="p-1.5 text-zinc-400 hover:text-red-500 rounded"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: LOGO UPLOAD & STATION BRANDING */}
          {tab === 'brand' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-5">
                <div>
                  <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                    Flexible Station Logo
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Upload any image format (PNG, JPG, WEBP, SVG, GIF, AVIF) or link an external logo URL.
                  </p>
                </div>

                <div className="flex items-center gap-4 p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                  <StationLogoMark
                    logoUrl={station.logoUrl}
                    logoFit={logoFit}
                    name={station.name}
                    size="lg"
                  />
                  <div className="min-w-0">
                    <p className="text-lg font-bold text-zinc-950 dark:text-zinc-50 truncate">
                      {station.name}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {station.logoUrl ? `Active (${logoFit})` : 'No custom logo uploaded'}
                    </p>
                  </div>
                </div>

                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file) handleLogoUpload(file);
                  }}
                  className="flex flex-col items-center justify-center gap-2 px-4 py-5 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 cursor-pointer hover:border-amber-500 transition-colors text-center"
                >
                  <ImageIcon className="w-5 h-5 text-amber-500" />
                  <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    {uploadingLogo ? 'Uploading logo...' : 'Click or drop any logo image here (up to 10 MB)'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={uploadingLogo}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleLogoUpload(file);
                    }}
                  />
                </label>

                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-zinc-600 dark:text-zinc-400 font-medium">Logo Fit</span>
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-200/70 dark:bg-zinc-950">
                    {(['contain', 'cover'] as const).map((fit) => (
                      <button
                        key={fit}
                        type="button"
                        onClick={async () => {
                          setLogoFit(fit);
                          if (!token) return;
                          try {
                            const res = await api.updateStation({ logoFit: fit }, token);
                            onStationUpdated(res.station);
                          } catch {
                            // ignore
                          }
                        }}
                        className={`px-3 py-1 rounded-md capitalize font-medium transition-colors ${
                          logoFit === fit
                            ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                            : 'text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        {fit}
                      </button>
                    ))}
                  </div>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!token) return;
                    try {
                      const res = await api.updateStation({ logoUrl: logoUrlInput.trim() }, token);
                      onStationUpdated(res.station);
                      setStudioStatus('Station logo URL updated.');
                    } catch (err) {
                      setStudioStatus(err instanceof Error ? err.message : 'Invalid logo URL');
                    }
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="url"
                    value={logoUrlInput}
                    onChange={(e) => setLogoUrlInput(e.target.value)}
                    placeholder="Or paste https://... logo image URL"
                    className="flex-1 px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="submit"
                    className="px-3 py-2 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold shrink-0"
                  >
                    Apply
                  </button>
                </form>

                {station.logoUrl && (
                  <button
                    type="button"
                    onClick={handleRemoveLogo}
                    className="w-full px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Clear Custom Logo
                  </button>
                )}
              </div>

              <form
                onSubmit={handleSaveBranding}
                className="lg:col-span-7 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-6 space-y-4"
              >
                <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                  Station Identity
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      Station Name
                    </label>
                    <input
                      type="text"
                      value={brandName}
                      onChange={(e) => setBrandName(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      Frequency / Channel Tag
                    </label>
                    <input
                      type="text"
                      value={brandFreq}
                      onChange={(e) => setBrandFreq(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      Tagline
                    </label>
                    <input
                      type="text"
                      value={brandTagline}
                      onChange={(e) => setBrandTagline(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      Station Description
                    </label>
                    <textarea
                      rows={3}
                      value={brandDesc}
                      onChange={(e) => setBrandDesc(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 transition-opacity"
                >
                  Save Station Profile
                </button>
              </form>
            </div>
          )}

          {/* TAB 4: ANALYTICS */}
          {tab === 'analytics' && token && <AnalyticsPanel token={token} />}
        </div>
      </StudioAuthGate>
    </div>
  );
};
