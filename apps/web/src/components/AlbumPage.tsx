import { api, itemFor, type NewQueueItem, type OpenTarget, type Track } from '../api';
import { DownloadButton, ErrorState, Loader, useAsync, formatLongDuration } from '../ui';
import { DetailHeader } from './DetailHeader';
import { TrackList } from './TrackList';

export interface AlbumPageProps {
  id: number;
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
  onPlay: (tracks: Track[], index: number) => void;
}

export function AlbumPage({ id, open, onDownload, onPlay }: AlbumPageProps) {
  const album = useAsync(() => api.album(id), [id]);

  if (album.loading) return <Loader label="Loading album…" />;
  if (album.error) return <ErrorState message={album.error} onRetry={album.reload} />;
  if (!album.data) return null;

  const data = album.data;
  const meta: string[] = [];
  if (data.releaseDate) meta.push(data.releaseDate.slice(0, 4));
  meta.push(`${data.trackCount} tracks`);
  if (data.duration > 0) meta.push(formatLongDuration(data.duration));
  if (data.label) meta.push(data.label);
  if (data.genres.length > 0) meta.push(data.genres.join(', '));

  return (
    <div className="page">
      <DetailHeader
        image={data.cover}
        title={data.title}
        eyebrow="Album"
        subtitle={
          data.artistId ? (
            <button className="link" type="button" onClick={() => open({ kind: 'artist', id: data.artistId as number })}>
              {data.artist}
            </button>
          ) : (
            data.artist
          )
        }
        meta={meta}
        actions={
          <DownloadButton
            label="Download album"
            onClick={() => onDownload([itemFor('album', data.id, `${data.title} — ${data.artist}`, data.cover)])}
          />
        }
      />

      <TrackList
        tracks={data.tracks}
        onDownload={onDownload}
        onPlay={onPlay}
        onOpenArtist={(artistId) => open({ kind: 'artist', id: artistId })}
      />
    </div>
  );
}
