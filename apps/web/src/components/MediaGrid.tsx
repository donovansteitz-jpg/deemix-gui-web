import type { AlbumSummary, ArtistSummary, NewQueueItem, PlaylistSummary } from '../api';
import { itemFor } from '../api';
import { Cover, DownloadIcon, formatCount } from '../ui';

function CardDownload({
  title,
  items,
  onDownload,
}: {
  title: string;
  items: NewQueueItem[];
  onDownload: (items: NewQueueItem[]) => void;
}) {
  return (
    <button
      className="card-download"
      type="button"
      title={`Download ${title}`}
      aria-label={`Download ${title}`}
      onClick={(event) => {
        event.stopPropagation();
        onDownload(items);
      }}
    >
      <DownloadIcon />
    </button>
  );
}

export function AlbumGrid({
  albums,
  onOpen,
  onDownload,
}: {
  albums: AlbumSummary[];
  onOpen: (id: number) => void;
  onDownload: (items: NewQueueItem[]) => void;
}) {
  if (albums.length === 0) return <p className="muted empty-line">No albums found.</p>;
  return (
    <div className="media-grid">
      {albums.map((album) => (
        <article className="media-card" key={album.id}>
          <button className="media-art" type="button" onClick={() => onOpen(album.id)} aria-label={`Open ${album.title}`}>
            <Cover src={album.cover} alt={album.title} />
            <CardDownload
              title={album.title}
              items={[itemFor('album', album.id, `${album.title} — ${album.artist}`, album.cover)]}
              onDownload={onDownload}
            />
          </button>
          <button className="media-title" type="button" onClick={() => onOpen(album.id)} title={album.title}>
            {album.title}
          </button>
          <span className="media-sub">{album.artist}</span>
          <span className="media-tag">
            {album.releaseDate?.slice(0, 4) ?? 'Album'}
            {album.trackCount > 0 ? ` · ${album.trackCount} tracks` : ''}
          </span>
        </article>
      ))}
    </div>
  );
}

export function ArtistGrid({
  artists,
  onOpen,
  onDownload,
}: {
  artists: ArtistSummary[];
  onOpen: (id: number) => void;
  onDownload: (items: NewQueueItem[]) => void;
}) {
  if (artists.length === 0) return <p className="muted empty-line">No artists found.</p>;
  return (
    <div className="media-grid">
      {artists.map((artist) => (
        <article className="media-card is-artist" key={artist.id}>
          <button className="media-art" type="button" onClick={() => onOpen(artist.id)} aria-label={`Open ${artist.name}`}>
            <Cover src={artist.picture} alt={artist.name} round />
            <CardDownload
              title={artist.name}
              items={[itemFor('artist', artist.id, artist.name, artist.picture)]}
              onDownload={onDownload}
            />
          </button>
          <button className="media-title" type="button" onClick={() => onOpen(artist.id)} title={artist.name}>
            {artist.name}
          </button>
          <span className="media-tag">
            {artist.fans > 0 ? `${formatCount(artist.fans)} fans` : 'Artist'}
          </span>
        </article>
      ))}
    </div>
  );
}

export function PlaylistGrid({
  playlists,
  onOpen,
  onDownload,
}: {
  playlists: PlaylistSummary[];
  onOpen: (id: number) => void;
  onDownload: (items: NewQueueItem[]) => void;
}) {
  if (playlists.length === 0) return <p className="muted empty-line">No playlists found.</p>;
  return (
    <div className="media-grid">
      {playlists.map((playlist) => (
        <article className="media-card" key={playlist.id}>
          <button className="media-art" type="button" onClick={() => onOpen(playlist.id)} aria-label={`Open ${playlist.title}`}>
            <Cover src={playlist.cover} alt={playlist.title} />
            <CardDownload
              title={playlist.title}
              items={[itemFor('playlist', playlist.id, playlist.title, playlist.cover)]}
              onDownload={onDownload}
            />
          </button>
          <button className="media-title" type="button" onClick={() => onOpen(playlist.id)} title={playlist.title}>
            {playlist.title}
          </button>
          <span className="media-sub">{playlist.creator}</span>
          <span className="media-tag">
            {playlist.trackCount > 0 ? `${playlist.trackCount} tracks` : 'Playlist'}
          </span>
        </article>
      ))}
    </div>
  );
}

