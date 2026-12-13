import { api, itemFor, type NewQueueItem, type OpenTarget, type Track } from '../api';
import { DownloadButton, ErrorState, Loader, Section, useAsync, formatCount } from '../ui';
import { DetailHeader } from './DetailHeader';
import { AlbumGrid } from './MediaGrid';
import { TrackList } from './TrackList';

export interface ArtistPageProps {
  id: number;
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
  onPlay: (tracks: Track[], index: number) => void;
}

export function ArtistPage({ id, open, onDownload, onPlay }: ArtistPageProps) {
  const artist = useAsync(() => api.artist(id), [id]);

  if (artist.loading) return <Loader label="Loading artist…" />;
  if (artist.error) return <ErrorState message={artist.error} onRetry={artist.reload} />;
  if (!artist.data) return null;

  const data = artist.data;
  const meta = [
    data.albumCount > 0 ? `${data.albumCount} albums` : '',
    data.fans > 0 ? `${formatCount(data.fans)} fans` : '',
  ].filter((entry) => entry !== '');

  return (
    <div className="page">
      <DetailHeader
        image={data.picture}
        title={data.name}
        eyebrow="Artist"
        round
        meta={meta}
        actions={
          <DownloadButton
            label="Download discography"
            onClick={() => onDownload([itemFor('artist', data.id, data.name, data.picture)])}
          />
        }
      />

      <Section title="Top tracks">
        <TrackList
          tracks={data.topTracks}
          onDownload={onDownload}
          onPlay={onPlay}
          onOpenAlbum={(albumId) => open({ kind: 'album', id: albumId })}
        />
      </Section>

      <Section title="Albums">
        <AlbumGrid albums={data.albums} onOpen={(albumId) => open({ kind: 'album', id: albumId })} onDownload={onDownload} />
      </Section>
    </div>
  );
}
