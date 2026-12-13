import { useState } from 'react';
import { api, errorText, itemFor, type NewQueueItem, type OpenTarget, type Track } from '../api';
import { DownloadButton, ErrorState, Loader, useAsync, formatLongDuration } from '../ui';
import { DetailHeader } from './DetailHeader';
import { TrackList } from './TrackList';

export interface PlaylistPageProps {
  id: number;
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
  onPlay: (tracks: Track[], index: number) => void;
}

export function PlaylistPage({ id, open, onDownload, onPlay }: PlaylistPageProps) {
  const playlist = useAsync(() => api.playlist(id), [id]);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (playlist.loading) return <Loader label="Loading playlist…" />;
  if (playlist.error) return <ErrorState message={playlist.error} onRetry={playlist.reload} />;
  if (!playlist.data) return null;

  const data = playlist.data;
  const meta = [
    data.creator ? `by ${data.creator}` : '',
    data.trackCount > 0 ? `${data.trackCount} tracks` : '',
    data.duration > 0 ? formatLongDuration(data.duration) : '',
  ].filter((entry) => entry !== '');

  const share = async (): Promise<void> => {
    setSharing(true);
    setShareError(null);
    try {
      const result = await api.createShare({
        title: data.title,
        ...(data.creator ? { creator: data.creator } : {}),
        ...(data.cover ? { cover: data.cover } : {}),
        tracks: data.tracks.map((track) => ({
          url: track.url,
          title: track.title,
          artist: track.artist,
          cover: track.cover,
        })),
      });
      setShareUrl(`${window.location.origin}/#/share/${result.share.id}`);
      setCopied(false);
    } catch (error) {
      setShareError(errorText(error));
    } finally {
      setSharing(false);
    }
  };

  const copy = async (): Promise<void> => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
    } catch {
      setShareError('Cannot copy. Select the link and copy it yourself.');
    }
  };

  const closeShare = (): void => {
    setShareUrl(null);
    setShareError(null);
    setCopied(false);
  };

  return (
    <div className="page">
      <DetailHeader
        image={data.cover}
        title={data.title}
        eyebrow="Playlist"
        subtitle={data.description ? <span className="clamp">{data.description}</span> : undefined}
        meta={meta}
        actions={
          <>
            <DownloadButton
              label="Download playlist"
              onClick={() => onDownload([itemFor('playlist', data.id, data.title, data.cover)])}
            />
            <button className="button" type="button" disabled={sharing} onClick={() => void share()}>
              {sharing ? 'Making link…' : 'Share link'}
            </button>
          </>
        }
      />

      {shareError !== null && shareUrl === null ? (
        <p className="inline-error" role="alert">
          {shareError}
        </p>
      ) : null}

      <TrackList
        tracks={data.tracks}
        onDownload={onDownload}
        onPlay={onPlay}
        onOpenArtist={(artistId) => open({ kind: 'artist', id: artistId })}
        onOpenAlbum={(albumId) => open({ kind: 'album', id: albumId })}
      />

      {shareUrl !== null ? (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeShare();
          }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="share-title">
            <div className="modal-head">
              <h2 id="share-title">Share this playlist</h2>
              <button className="button ghost small" type="button" onClick={closeShare}>
                Close
              </button>
            </div>

            <p className="share-note">
              The link holds Deezer links only, no music files. Each person downloads the songs with
              their own Deezer account.
            </p>

            <input
              className="input share-link"
              type="text"
              readOnly
              value={shareUrl}
              aria-label="Share link"
              onFocus={(event) => event.currentTarget.select()}
            />

            {shareError !== null ? (
              <p className="inline-error" role="alert">
                {shareError}
              </p>
            ) : null}

            <div className="modal-actions">
              <button className="button ghost" type="button" onClick={closeShare}>
                Close
              </button>
              <button className="button primary" type="button" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
