import { itemFor, type NewQueueItem, type Track } from '../api';
import { usePlayer } from '../player';
import { Cover, DownloadIcon, Equalizer, PlayIcon, formatDuration } from '../ui';

export interface TrackListProps {
  tracks: Track[];
  onDownload: (items: NewQueueItem[]) => void;
  /** Starts playback of the whole list, from this index. */
  onPlay?: (tracks: Track[], index: number) => void;
  onOpenArtist?: (id: number) => void;
  onOpenAlbum?: (id: number) => void;
  compact?: boolean;
}

export function TrackList({
  tracks,
  onDownload,
  onPlay,
  onOpenArtist,
  onOpenAlbum,
  compact = false,
}: TrackListProps) {
  const { current, playing } = usePlayer();

  if (tracks.length === 0) {
    return <p className="muted empty-line">No tracks here.</p>;
  }

  return (
    <ol className={`track-list ${compact ? 'is-compact' : ''}`}>
      {tracks.map((track, index) => (
        <li
          className={`track-row ${current?.id === track.id ? 'is-playing' : ''}`}
          key={`${track.id}-${index}`}
        >
          {onPlay ? (
            <button
              className="icon-button track-play"
              type="button"
              title={track.preview ? `Play a preview of ${track.title}` : `No preview for ${track.title}`}
              aria-label={track.preview ? `Play a preview of ${track.title}` : `No preview for ${track.title}`}
              disabled={!track.preview}
              onClick={() => onPlay(tracks, index)}
            >
              <PlayIcon />
            </button>
          ) : (
            <span className="track-index">{index + 1}</span>
          )}
          {compact ? null : (
            <Cover src={track.cover} alt="" className="track-cover" />
          )}
          <div className="track-main">
            <span className="track-title" title={track.title}>
              {track.title}
              {track.explicit ? <span className="explicit">E</span> : null}
              {current?.id === track.id ? <Equalizer active={playing} /> : null}
            </span>
            <span className="track-meta">
              {onOpenArtist && track.artistId ? (
                <button className="link" type="button" onClick={() => onOpenArtist(track.artistId as number)}>
                  {track.artist}
                </button>
              ) : (
                track.artist
              )}
              {track.album && onOpenAlbum && track.albumId ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <button className="link" type="button" onClick={() => onOpenAlbum(track.albumId as number)}>
                    {track.album}
                  </button>
                </>
              ) : null}
            </span>
          </div>
          <span className="track-duration">{formatDuration(track.duration)}</span>
          <button
            className="icon-button"
            type="button"
            title={`Download ${track.title}`}
            aria-label={`Download ${track.title}`}
            onClick={() =>
              onDownload([
                {
                  ...itemFor('track', track.id, `${track.title} — ${track.artist}`, track.cover),
                },
              ])
            }
          >
            <DownloadIcon />
          </button>
        </li>
      ))}
    </ol>
  );
}
