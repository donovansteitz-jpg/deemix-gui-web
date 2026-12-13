import { createHash } from 'node:crypto';
import type {
  AlbumDetail,
  AlbumSummary,
  ArtistDetail,
  ArtistSummary,
  DeezerUser,
  PlaylistDetail,
  PlaylistSummary,
  SearchResults,
  SearchType,
  TrackSummary,
} from './types.js';

const API_BASE = 'https://api.deezer.com';
const WEB_BASE = 'https://www.deezer.com';
const USER_DATA_URL =
  'https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData&api_version=1.0&api_token=null&input=3';
const REQUEST_TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 3 * 60_000;
const ACCOUNT_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 250;

export class DeezerError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
  ) {
    super(message);
    this.name = 'DeezerError';
  }
}

type Json = Record<string, unknown>;

function rec(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function int(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function recList(value: unknown): Json[] {
  const holder = rec(value);
  const data = holder?.data;
  if (!Array.isArray(data)) return [];
  return data.map(rec).filter((entry): entry is Json => entry !== null);
}

function link(kind: string, id: number): string {
  return `${WEB_BASE}/${kind}/${id}`;
}

function picture(value: unknown): string | null {
  const value2 = text(value);
  return value2 === '' ? null : value2;
}

function previewUrl(value: unknown): string | null {
  const raw = text(value);
  if (raw === '') return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.hostname.toLowerCase();
    if (host !== 'dzcdn.net' && !host.endsWith('.dzcdn.net')) return null;
    return raw;
  } catch {
    return null;
  }
}

function mapTrack(raw: Json): TrackSummary {
  const artist = rec(raw.artist);
  const album = rec(raw.album);
  const id = int(raw.id);
  return {
    id,
    title: text(raw.title) || text(raw.title_short) || `Track ${id}`,
    duration: int(raw.duration),
    explicit: raw.explicit_lyrics === true || int(raw.explicit_content_lyrics) > 0,
    artist: text(artist?.name),
    artistId: artist ? int(artist.id) || null : null,
    album: text(album?.title),
    albumId: album ? int(album.id) || null : null,
    cover: picture(album?.cover_medium ?? raw.cover_medium ?? raw.md5_image),
    url: text(raw.link) || link('track', id),
    preview: previewUrl(raw.preview),
  };
}

function mapAlbum(raw: Json): AlbumSummary {
  const artist = rec(raw.artist) ?? rec(raw.contributor);
  const id = int(raw.id);
  return {
    id,
    title: text(raw.title) || `Album ${id}`,
    artist: text(artist?.name),
    artistId: artist ? int(artist.id) || null : null,
    cover: picture(raw.cover_big ?? raw.cover_medium ?? raw.cover_xl),
    trackCount: int(raw.nb_tracks),
    releaseDate: text(raw.release_date) || null,
    url: text(raw.link) || link('album', id),
  };
}

function mapArtist(raw: Json): ArtistSummary {
  const id = int(raw.id);
  return {
    id,
    name: text(raw.name) || `Artist ${id}`,
    picture: picture(raw.picture_big ?? raw.picture_medium ?? raw.picture_xl),
    albumCount: int(raw.nb_album),
    fans: int(raw.nb_fan),
    url: text(raw.link) || link('artist', id),
  };
}

function mapPlaylist(raw: Json): PlaylistSummary {
  const id = int(raw.id);
  const owner = rec(raw.user) ?? rec(raw.creator);
  return {
    id,
    title: text(raw.title) || `Playlist ${id}`,
    creator: text(owner?.name),
    cover: picture(raw.picture_big ?? raw.picture_medium ?? raw.picture_xl),
    trackCount: int(raw.nb_tracks),
    url: text(raw.link) || link('playlist', id),
  };
}

function emptyResults(): SearchResults {
  return { tracks: [], albums: [], artists: [], playlists: [] };
}

async function deezerFetch(url: string): Promise<Json> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'deemix-gui-web/1.0' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new DeezerError('Cannot reach the Deezer API. Check the network connection.', 502);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const record = rec(body);
  const error = rec(record?.error);
  if (error) {
    const message = text(error.message) || 'Deezer API error.';
    throw new DeezerError(message, response.status === 404 || int(error.code) === 800 ? 404 : 502);
  }
  if (!response.ok || !record) {
    throw new DeezerError(`Deezer API request failed with status ${response.status}.`, 502);
  }
  return record;
}

const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as T;

  const value = await load();
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

function avatarUrl(raw: string): string | null {
  if (raw === '') return null;
  if (raw.startsWith('http')) return raw;
  return `https://e-cdns-images.dzcdn.net/images/user/${raw}/250x250-000000-80-0-0.jpg`;
}

export class DeezerApi {
  private readonly accounts = new Map<string, { at: number; user: DeezerUser }>();

  async getAccount(arl: string, fresh = false): Promise<DeezerUser> {
    const key = createHash('sha256').update(arl).digest('hex');
    if (!fresh) {
      const hit = this.accounts.get(key);
      if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.user;
    }

    let response: Response;
    try {
      response = await fetch(USER_DATA_URL, {
        headers: {
          Accept: 'application/json',
          Cookie: `arl=${arl}`,
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) deemix-gui-web/1.0',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new DeezerError('Cannot reach Deezer to check the ARL. Try again later.', 502);
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    const results = rec(rec(body)?.results);
    const user = rec(results?.USER);
    const id = int(user?.USER_ID);
    if (!response.ok || !user || id === 0) {
      throw new DeezerError('This ARL is not valid or has expired.', 401);
    }

    const account: DeezerUser = {
      id,
      name: text(user?.BLOG_NAME) || text(user?.USER_NAME) || `User ${id}`,
      picture: avatarUrl(text(user?.USER_PICTURE)),
      country: text(results?.COUNTRY) || null,
    };

    this.accounts.set(key, { at: Date.now(), user: account });
    return account;
  }

  clearAccount(arl: string): void {
    this.accounts.delete(createHash('sha256').update(arl).digest('hex'));
  }

  async search(query: string, type: SearchType = 'all', index = 0): Promise<SearchResults> {
    const q = query.trim();
    if (q === '') return emptyResults();
    const encoded = encodeURIComponent(q);
    const safeIndex = Math.max(0, index);

    const tracks = async (): Promise<TrackSummary[]> =>
      recList(await deezerFetch(`${API_BASE}/search?q=${encoded}&limit=25&index=${safeIndex}`)).map(mapTrack);
    const albums = async (): Promise<AlbumSummary[]> =>
      recList(await deezerFetch(`${API_BASE}/search/album?q=${encoded}&limit=24`)).map(mapAlbum);
    const artists = async (): Promise<ArtistSummary[]> =>
      recList(await deezerFetch(`${API_BASE}/search/artist?q=${encoded}&limit=12`)).map(mapArtist);
    const playlists = async (): Promise<PlaylistSummary[]> =>
      recList(await deezerFetch(`${API_BASE}/search/playlist?q=${encoded}&limit=12`)).map(mapPlaylist);

    const cacheKey = `search:${type}:${safeIndex}:${q.toLowerCase()}`;
    return cached(cacheKey, async () => {
      if (type === 'track') return { ...emptyResults(), tracks: await tracks() };
      if (type === 'album') return { ...emptyResults(), albums: await albums() };
      if (type === 'artist') return { ...emptyResults(), artists: await artists() };
      if (type === 'playlist') return { ...emptyResults(), playlists: await playlists() };

      const [trackList, albumList, artistList, playlistList] = await Promise.all([
        tracks(),
        albums(),
        artists(),
        playlists(),
      ]);
      return {
        tracks: trackList,
        albums: albumList,
        artists: artistList,
        playlists: playlistList,
      };
    });
  }

  async charts(): Promise<SearchResults> {
    return cached('charts', async () => {
      const raw = await deezerFetch(`${API_BASE}/chart`);
      return {
        tracks: recList(raw.tracks).map(mapTrack),
        albums: recList(raw.albums).map(mapAlbum),
        artists: recList(raw.artists).map(mapArtist),
        playlists: recList(raw.playlists).map(mapPlaylist),
      };
    });
  }

  async track(id: number): Promise<TrackSummary> {
    return cached(`track:${id}`, async () => mapTrack(await deezerFetch(`${API_BASE}/track/${id}`)));
  }

  async album(id: number): Promise<AlbumDetail> {
    return cached(`album:${id}`, async () => {
      const raw = await deezerFetch(`${API_BASE}/album/${id}`);
      const genres = recList(raw.genres)
        .map((genre) => text(genre.name))
        .filter((name) => name !== '');
      return {
        ...mapAlbum(raw),
        label: text(raw.label) || null,
        duration: int(raw.duration),
        genres,
        tracks: recList(raw.tracks).map(mapTrack),
      };
    });
  }

  async artist(id: number): Promise<ArtistDetail> {
    return cached(`artist:${id}`, async () => {
      const [raw, top, albums] = await Promise.all([
        deezerFetch(`${API_BASE}/artist/${id}`),
        deezerFetch(`${API_BASE}/artist/${id}/top?limit=20`),
        deezerFetch(`${API_BASE}/artist/${id}/albums?limit=60`),
      ]);
      return {
        ...mapArtist(raw),
        topTracks: recList(top).map(mapTrack),
        albums: recList(albums).map(mapAlbum),
      };
    });
  }

  async playlist(id: number): Promise<PlaylistDetail> {
    return cached(`playlist:${id}`, async () => {
      const raw = await deezerFetch(`${API_BASE}/playlist/${id}`);
      return {
        ...mapPlaylist(raw),
        description: text(raw.description),
        duration: int(raw.duration),
        tracks: recList(raw.tracks).map(mapTrack),
      };
    });
  }

  async userPlaylists(userId: number): Promise<PlaylistSummary[]> {
    return cached(`userPlaylists:${userId}`, async () => {
      const raw = await deezerFetch(`${API_BASE}/user/${userId}/playlists?limit=100`);
      return recList(raw).map(mapPlaylist);
    });
  }
}
