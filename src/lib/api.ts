import { getLocalCache, setLocalCache } from './cache';
import type {
  AnalyticsSummary,
  AuthStatusResponse,
  ChatMessage,
  MusicPlaylist,
  PlaylistTrackRef,
  ProgramItem,
  StationBootstrapResponse,
  StationProfile,
} from '../types/radio';

const API_BASE_URL = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!API_BASE_URL || !path.startsWith('/')) return path;
  return `${API_BASE_URL}${path}`;
}

export function resolveAssetUrl(url: string | null): string | null {
  if (!url) return null;
  if (API_BASE_URL && url.startsWith('/api/')) {
    return `${API_BASE_URL}${url}`;
  }
  return url;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
  cacheKey?: string
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(resolveApiUrl(url), { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        (data as { error?: string }).error || `Request failed (${res.status})`,
        res.status
      );
    }
    if (cacheKey) {
      setLocalCache(cacheKey, data);
    }
    return data as T;
  } catch (err) {
    if (cacheKey && (!options.method || options.method === 'GET')) {
      const cached = getLocalCache<T>(cacheKey);
      if (cached) {
        return cached.data;
      }
    }
    throw err;
  }
}

export const api = {
  getAuthStatus: (token?: string | null) =>
    requestJson<AuthStatusResponse>('/api/auth/status', {}, token),

  setupAdmin: (passcode: string) =>
    requestJson<{ token: string; authenticated: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  loginAdmin: (passcode: string) =>
    requestJson<{ token: string; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  logoutAdmin: (token: string | null) =>
    requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, token),

  getStation: () =>
    requestJson<StationBootstrapResponse>('/api/station', {}, null, 'station'),

  updateStation: (
    payload: Partial<
      Pick<StationProfile, 'name' | 'tagline' | 'description' | 'frequencyLabel' | 'logoUrl' | 'logoFit'>
    >,
    token: string
  ) =>
    requestJson<{ station: StationProfile }>(
      '/api/station',
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  uploadLogo: (file: File, token: string) => {
    const form = new FormData();
    form.append('logo', file);
    return requestJson<{ station: StationProfile }>(
      '/api/station/logo',
      { method: 'POST', body: form },
      token
    );
  },

  deleteLogo: (token: string) =>
    requestJson<{ station: StationProfile }>('/api/station/logo', { method: 'DELETE' }, token),

  getPrograms: () =>
    requestJson<{ programs: ProgramItem[] }>('/api/programs', {}, null, 'programs'),

  createProgram: (
    payload: Omit<ProgramItem, 'id' | 'status' | 'createdAt'>,
    token: string
  ) =>
    requestJson<{ program: ProgramItem }>(
      '/api/programs',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  updateProgram: (id: string, payload: Partial<ProgramItem>, token: string) =>
    requestJson<{ program: ProgramItem }>(
      `/api/programs/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  deleteProgram: (id: string, token: string) =>
    requestJson<{ ok: boolean }>(
      `/api/programs/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
    ),

  getPlaylists: (token: string) =>
    requestJson<{ playlists: MusicPlaylist[] }>('/api/playlists', {}, token),

  createPlaylist: (
    payload: { name: string; tracks?: PlaylistTrackRef[] },
    token: string
  ) =>
    requestJson<{ playlist: MusicPlaylist }>(
      '/api/playlists',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  updatePlaylist: (
    id: string,
    payload: Partial<{ name: string; tracks: PlaylistTrackRef[] }>,
    token: string
  ) =>
    requestJson<{ playlist: MusicPlaylist }>(
      `/api/playlists/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  deletePlaylist: (id: string, token: string) =>
    requestJson<{ ok: boolean }>(
      `/api/playlists/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
    ),

  getChat: () =>
    requestJson<{ messages: ChatMessage[] }>('/api/chat', {}, null, 'chat'),

  getAnalytics: (token: string) =>
    requestJson<AnalyticsSummary>('/api/analytics', {}, token),
};
