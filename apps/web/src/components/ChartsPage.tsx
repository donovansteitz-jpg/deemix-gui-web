import { api, type NewQueueItem, type OpenTarget, type Track } from '../api';
import { Empty, ErrorState, Loader, Section, useAsync } from '../ui';
import { AlbumGrid, ArtistGrid, PlaylistGrid } from './MediaGrid';
import { TrackList } from './TrackList';

export interface BrowseProps {
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
  onPlay: (tracks: Track[], index: number) => void;
}

export function ChartsPage({ open, onDownload, onPlay }: BrowseProps) {
  const charts = useAsync(() => api.charts(), []);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Charts</h1>
          <p className="muted">Top tracks, albums, artists and playlists on Deezer right now.</p>
        </div>
      </header>

      {charts.loading ? <Loader label="Loading charts…" /> : null}
      {charts.error ? <ErrorState message={charts.error} onRetry={charts.reload} /> : null}
      {charts.data ? (
        <>
          {charts.data.tracks.length === 0 && charts.data.albums.length === 0 ? (
            <Empty>Charts are empty right now.</Empty>
          ) : null}

          <Section title="Top tracks">
            <TrackList
              tracks={charts.data.tracks.slice(0, 10)}
              compact
              onDownload={onDownload}
              onPlay={onPlay}
              onOpenArtist={(id) => open({ kind: 'artist', id })}
              onOpenAlbum={(id) => open({ kind: 'album', id })}
            />
          </Section>

          <Section title="Top albums">
            <AlbumGrid albums={charts.data.albums} onOpen={(id) => open({ kind: 'album', id })} onDownload={onDownload} />
          </Section>

          <Section title="Top artists">
            <ArtistGrid artists={charts.data.artists} onOpen={(id) => open({ kind: 'artist', id })} onDownload={onDownload} />
          </Section>

          <Section title="Top playlists">
            <PlaylistGrid playlists={charts.data.playlists} onOpen={(id) => open({ kind: 'playlist', id })} onDownload={onDownload} />
          </Section>
        </>
      ) : null}
    </div>
  );
}
