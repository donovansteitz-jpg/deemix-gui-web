export interface DeezerUser {
  id: number;
  name: string;
  picture: string | null;
  country: string | null;
}

export interface TrackSummary {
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
  /** 30-second MP3 preview on the Deezer CDN, when one exists. */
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

export interface SearchResults {
  tracks: TrackSummary[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

export interface AlbumDetail extends AlbumSummary {
  label: string | null;
  duration: number;
  genres: string[];
  tracks: TrackSummary[];
}

export interface ArtistDetail extends ArtistSummary {
  topTracks: TrackSummary[];
  albums: AlbumSummary[];
}

export interface PlaylistDetail extends PlaylistSummary {
  description: string;
  duration: number;
  tracks: TrackSummary[];
}

export type SearchType = 'all' | 'track' | 'album' | 'artist' | 'playlist';
