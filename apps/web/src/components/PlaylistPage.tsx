import { useState } from 'react';
import {
  api,
  errorText,
  itemFor,
  type NewQueueItem,
  type OpenTarget,
  type Track,
} from '../api';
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
  const [shareOpen, setShareOpen] = useState(false);
  const [shareDays, setShareDays] = useState(30);
  const [sharing, setSharing] = useState(false);
  const [shareId, setShareId] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareExpiresAt, setShareExpiresAt] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState(false);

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
        expiresInDays: shareDays,
        tracks: data.tracks.map((track) => ({
          url: track.url,
          title: track.title,
          artist: track.artist,
          cover: track.cover,
        })),
      });
      setShareId(result.share.id);
      setShareUrl(`${window.location.origin}/#/share/${result.share.id}`);
      setShareExpiresAt(result.share.expiresAt);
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

  const revoke = async (): Promise<void> => {
    if (shareId === null) return;
    if (!window.confirm('Revoke this link? It stops working for everyone.')) return;

    setRevoking(true);
    setShareError(null);
    try {
      await api.deleteShare(shareId);
      setShareUrl(null);
      setShareExpiresAt(null);
      setShareId(null);
      setShareOpen(false);
    } catch (error) {
      setShareError(errorText(error));
    } finally {
      setRevoking(false);
    }
  };

  const closeShare = (): void => {
    setShareOpen(false);
    setShareUrl(null);
    setShareExpiresAt(null);
    setShareId(null);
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
            <button className="button" type="button" onClick={() => setShareOpen(true)}>
              Share link
            </button>
          </>
        }
      />

      <TrackList
        tracks={data.tracks}
        onDownload={onDownload}
        onPlay={onPlay}
        onOpenArtist={(artistId) => open({ kind: 'artist', id: artistId })}
        onOpenAlbum={(albumId) => open({ kind: 'album', id: albumId })}
      />

      {shareOpen ? (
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

            {shareUrl === null ? (
              <>
                <label className="field">
                  <span className="field-label">Link expiry</span>
                  <select
                    className="input"
                    value={shareDays}
                    onChange={(event) => setShareDays(Number(event.target.value))}
                  >
                    <option value={7}>7 days</option>
                    <option value={30}>30 days</option>
                    <option value={90}>90 days</option>
                    <option value={0}>Never</option>
                  </select>
                  <span className="hint">
                    After that day the link shows that it has expired. You can also revoke it sooner,
                    here or in Settings.
                  </span>
                </label>

                {shareError !== null ? (
                  <p className="inline-error" role="alert">
                    {shareError}
                  </p>
                ) : null}

                <div className="modal-actions">
                  <button className="button ghost" type="button" onClick={closeShare}>
                    Cancel
                  </button>
                  <button
                    className="button primary"
                    type="button"
                    disabled={sharing}
                    onClick={() => void share()}
                  >
                    {sharing ? 'Making link…' : 'Create link'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <input
                  className="input share-link"
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label="Share link"
                  onFocus={(event) => event.currentTarget.select()}
                />

                <p className="hint">
                  {shareExpiresAt === null
                    ? 'This link never expires. Revoke it here or in Settings.'
                    : `This link stops working on ${new Date(shareExpiresAt).toLocaleDateString()}.`}
                </p>

                {shareError !== null ? (
                  <p className="inline-error" role="alert">
                    {shareError}
                  </p>
                ) : null}

                <div className="modal-actions">
                  <button
                    className="button ghost"
                    type="button"
                    disabled={revoking}
                    onClick={() => void revoke()}
                  >
                    {revoking ? 'Revoking…' : 'Revoke link'}
                  </button>
                  <button className="button primary" type="button" onClick={() => void copy()}>
                    {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
