import { useState } from 'react';
import { api, errorText, type NewQueueItem, type SharedTrack } from '../api';
import { Cover, DownloadIcon, ErrorState, Loader, useAsync } from '../ui';
import { DetailHeader } from './DetailHeader';

export interface SharePageProps {
  id: string;
  onDownload: (items: NewQueueItem[]) => void;
  /** False for a visitor without a session: read and copy links only. */
  canDownload?: boolean;
}

function toQueueItem(track: SharedTrack): NewQueueItem {
  const item: NewQueueItem = {
    url: track.url,
    title: track.artist === '' ? track.title : `${track.title} — ${track.artist}`,
  };
  if (track.cover) item.cover = track.cover;
  return item;
}

export function SharePage({ id, onDownload, canDownload = true }: SharePageProps) {
  const share = useAsync(() => api.share(id), [id]);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);

  if (share.loading) return <Loader label="Opening the shared playlist…" />;
  if (share.error) return <ErrorState message={share.error} onRetry={share.reload} />;
  if (!share.data) return null;

  if (revoked) {
    return (
      <div className="page">
        <p className="share-note" role="status">
          This link is revoked. It no longer works for anyone.
        </p>
      </div>
    );
  }

  const data = share.data.share;
  const meta = [
    `${data.trackCount} tracks`,
    data.creator ? `Shared by ${data.creator}` : 'Shared playlist',
    new Date(data.createdAt).toLocaleDateString(),
    data.expiresAt === null
      ? 'No expiry'
      : `Expires ${new Date(data.expiresAt).toLocaleDateString()}`,
  ];

  const revoke = async (): Promise<void> => {
    if (!window.confirm('Revoke this link? It stops working for everyone.')) return;
    setRevokeBusy(true);
    setCopyError(null);
    try {
      await api.deleteShare(id);
      setRevoked(true);
    } catch (error) {
      setCopyError(errorText(error));
    } finally {
      setRevokeBusy(false);
    }
  };

  const copyLinks = async (): Promise<void> => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(data.tracks.map((track) => track.url).join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } catch {
      setCopyError('Cannot copy. Open the list and copy the links one by one.');
    }
  };

  return (
    <div className="page">
      <DetailHeader
        image={data.cover}
        title={data.title}
        eyebrow="Shared playlist"
        meta={meta}
        actions={
          <>
            {canDownload ? (
              <button
                className="button primary"
                type="button"
                onClick={() => onDownload(data.tracks.map(toQueueItem))}
              >
                <DownloadIcon />
                <span>Download all</span>
              </button>
            ) : null}
            <button className="button ghost" type="button" onClick={() => void copyLinks()}>
              {copied ? 'Links copied' : 'Copy links'}
            </button>
            {canDownload ? (
              <button
                className="button ghost"
                type="button"
                disabled={revokeBusy}
                onClick={() => void revoke()}
              >
                {revokeBusy ? 'Revoking…' : 'Revoke link'}
              </button>
            ) : null}
          </>
        }
      />

      <p className="share-note">
        This link holds Deezer links only. No music files are shared.{' '}
        {canDownload
          ? 'Each person downloads the songs with their own Deezer account.'
          : 'Copy the links, add them to your own queue, and download them with your account.'}
      </p>
      {copyError ? (
        <p className="inline-error" role="alert">
          {copyError}
        </p>
      ) : null}

      <ol className="track-list">
        {data.tracks.map((track, index) => (
          <li className="track-row" key={`${track.url}-${index}`}>
            <span className="track-index">{index + 1}</span>
            <Cover src={track.cover} alt="" className="track-cover" />
            <div className="track-main">
              <span className="track-title" title={track.title}>
                {track.title}
              </span>
              <span className="track-meta">{track.artist === '' ? 'Unknown artist' : track.artist}</span>
            </div>
            {canDownload ? (
              <button
                className="icon-button"
                type="button"
                title={`Download ${track.title}`}
                aria-label={`Download ${track.title}`}
                onClick={() => onDownload([toQueueItem(track)])}
              >
                <DownloadIcon />
              </button>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
