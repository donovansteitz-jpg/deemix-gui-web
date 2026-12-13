export const BITRATES = ['128', '320', 'flac'] as const;
export type Bitrate = (typeof BITRATES)[number];

export interface Settings {
  downloadDir: string;
  deemixBin: string;
  deemixConfigDir: string;
  bitrate: Bitrate;
  maxConcurrency: number;
  /** True when other devices must type an access password. */
  accessPasswordSet: boolean;
}

export interface AccessState {
  passwordRequired: boolean;
  unlocked: boolean;
  /** True when another device has the app open and no password is set. */
  openToNetwork?: boolean;
}

export interface User {
  id: number;
  name: string;
  picture: string | null;
  country: string | null;
}

export interface Session {
  loggedIn: boolean;
  user: User | null;
  reason?: string;
}

export interface Track {
  id: number;
  title: string;
  duration: number;
  explicit: boolean;
  artist: string;
  artistId: number | null;
  album: string;
  albumId: number | null;
  cover: string | null;
  url: string;
  /** 30-second MP3 preview, or null when Deezer has none. */
  preview: string | null;
}

export interface AlbumSummary {
  id: number;
  title: string;
  artist: string;
  artistId: number | null;
  cover: string | null;
  trackCount: number;
  releaseDate: string | null;
  url: string;
}

export interface ArtistSummary {
  id: number;
  name: string;
  picture: string | null;
  albumCount: number;
  fans: number;
  url: string;
}

export interface PlaylistSummary {
  id: number;
  title: string;
  creator: string;
  cover: string | null;
  trackCount: number;
  url: string;
}

export interface LibraryTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  trackNumber: number | null;
  year: string | null;
  addedAt: string;
  size: number;
  cover: string | null;
  /** Stream URL on this server. */
  src: string;
}

export interface LibrarySnapshot {
  tracks: LibraryTrack[];
  scannedAt: string | null;
  totalBytes: number;
}

export interface SharedTrack {
  url: string;
  title: string;
  artist: string;
  cover: string | null;
}

export interface SharedPlaylist {
  id: string;
  title: string;
  creator: string | null;
  cover: string | null;
  trackCount: number;
  tracks: SharedTrack[];
  createdAt: string;
  /** ISO time when the link stops working, or null when it never expires. */
  expiresAt: string | null;
}

/** A share in the owner's list, without the track list. */
export interface ShareSummary {
  id: string;
  title: string;
  creator: string | null;
  cover: string | null;
  trackCount: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface SearchResults {
  tracks: Track[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

export interface AlbumDetail extends AlbumSummary {
  label: string | null;
  duration: number;
  genres: string[];
  tracks: Track[];
}

export interface ArtistDetail extends ArtistSummary {
  topTracks: Track[];
  albums: AlbumSummary[];
}

export interface PlaylistDetail extends PlaylistSummary {
  description: string;
  duration: number;
  tracks: Track[];
}

export type SearchType = 'all' | 'track' | 'album' | 'artist' | 'playlist';

export type OpenTarget =
  | { kind: 'album'; id: number }
  | { kind: 'artist'; id: number }
  | { kind: 'playlist'; id: number };

export type QueueStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';

export interface NewQueueItem {
  url: string;
  title?: string;
  cover?: string;
}

export interface QueueItem {
  id: string;
  url: string;
  title?: string;
  cover?: string;
  status: QueueStatus;
  progress: number;
  message: string;
  error?: string;
  /** Name of the saved file, when the server saved exactly one. */
  fileName?: string;
  /** Number of saved files. Several files come back as one ZIP. */
  fileCount?: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface QueueSnapshot {
  paused: boolean;
  concurrency: number;
  counts: Record<QueueStatus, number>;
  items: QueueItem[];
}

interface ApiErrorBody {
  error?: string;
  details?: string[];
  code?: string;
}

/** The server stopped trusting this browser; the app must ask for the password again. */
const LOCKED_EVENT = 'deemix-gui:locked';

export class ApiError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'ApiError';
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check that it is running.');
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const errorBody = (body ?? {}) as ApiErrorBody;
    if (errorBody.code === 'locked') window.dispatchEvent(new Event(LOCKED_EVENT));
    const message = errorBody.error ?? `Request failed with status ${response.status}.`;
    throw new ApiError(message, errorBody.details ?? []);
  }

  return body as T;
}

function query(params: Record<string, string | number>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) search.set(key, String(value));
  return search.toString();
}

export const api = {
  access: () => request<AccessState>('/api/access'),
  unlock: (password: string) =>
    request<AccessState>('/api/access/login', { method: 'POST', body: JSON.stringify({ password }) }),
  setAccessPassword: (password: string) =>
    request<AccessState>('/api/access/password', {
      method: 'PUT',
      body: JSON.stringify({ password }),
    }),

  session: () => request<Session>('/api/auth/session'),
  login: (arl: string) =>
    request<Session>('/api/auth/login', { method: 'POST', body: JSON.stringify({ arl }) }),
  loginFromBrowser: () =>
    request<Session>('/api/auth/login-from-browser', { method: 'POST' }),
  logout: () => request<Session>('/api/auth/logout', { method: 'POST' }),

  getSettings: () => request<Settings>('/api/settings'),
  saveSettings: (patch: Partial<Settings>) =>
    request<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  charts: () => request<SearchResults>('/api/browse/charts'),
  search: (q: string, type: SearchType = 'all', index = 0) =>
    request<SearchResults>(`/api/browse/search?${query({ q, type, index })}`),
  album: (id: number) => request<AlbumDetail>(`/api/browse/album/${id}`),
  artist: (id: number) => request<ArtistDetail>(`/api/browse/artist/${id}`),
  playlist: (id: number) => request<PlaylistDetail>(`/api/browse/playlist/${id}`),
  playlists: () => request<{ playlists: PlaylistSummary[] }>('/api/browse/playlists'),

  library: () => request<LibrarySnapshot>('/api/library'),
  rescanLibrary: () => request<LibrarySnapshot>('/api/library/rescan', { method: 'POST' }),

  createShare: (input: {
    title: string;
    creator?: string;
    cover?: string;
    /** 0 keeps the link forever. */
    expiresInDays?: number;
    tracks: SharedTrack[];
  }) =>
    request<{ share: SharedPlaylist }>('/api/shares', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  share: (id: string) =>
    request<{ share: SharedPlaylist }>(`/api/shares/${encodeURIComponent(id)}`),
  shares: () => request<{ shares: ShareSummary[] }>('/api/shares'),
  deleteShare: (id: string) =>
    request<void>(`/api/shares/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getQueue: () => request<QueueSnapshot>('/api/queue'),
  enqueue: (items: NewQueueItem[]) =>
    request<{ items: QueueItem[] }>('/api/queue', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  pause: () => request<QueueSnapshot>('/api/queue/pause', { method: 'POST' }),
  resume: () => request<QueueSnapshot>('/api/queue/resume', { method: 'POST' }),
  clearFinished: () =>
    request<{ removed: number; queue: QueueSnapshot }>('/api/queue/clear-finished', {
      method: 'POST',
    }),
  retry: (id: string) => request<QueueItem>(`/api/queue/${id}/retry`, { method: 'POST' }),
  cancel: (id: string) => request<QueueItem>(`/api/queue/${id}/cancel`, { method: 'POST' }),
  removeItem: (id: string) => request<void>(`/api/queue/${id}`, { method: 'DELETE' }),
};

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    return [error.message, ...error.details].join(' ');
  }
  if (error instanceof Error) return error.message;
  return 'Unexpected error.';
}

export function itemFor(kind: string, id: number, title: string, cover: string | null): NewQueueItem {
  const item: NewQueueItem = { url: `https://www.deezer.com/${kind}/${id}`, title };
  if (cover) item.cover = cover;
  return item;
}
