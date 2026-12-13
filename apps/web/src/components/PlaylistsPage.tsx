import { api, type NewQueueItem, type OpenTarget } from '../api';
import { Empty, ErrorState, Loader, useAsync } from '../ui';
import { PlaylistGrid } from './MediaGrid';

export interface PlaylistsPageProps {
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
}

export function PlaylistsPage({ open, onDownload }: PlaylistsPageProps) {
  const playlists = useAsync(() => api.playlists(), []);

  return (
    <div className="page">
      <div className="page-heading">
        <span className="eyebrow">Your account</span>
        <h1>My playlists</h1>
        <p className="muted">Public playlists on the Deezer account you logged in with.</p>
      </div>

      {playlists.loading ? <Loader label="Loading playlists…" /> : null}
      {playlists.error ? <ErrorState message={playlists.error} onRetry={playlists.reload} /> : null}
      {playlists.data ? (
        playlists.data.playlists.length === 0 ? (
          <Empty>This account has no public playlists.</Empty>
        ) : (
          <PlaylistGrid
            playlists={playlists.data.playlists}
            onOpen={(id) => open({ kind: 'playlist', id })}
            onDownload={onDownload}
          />
        )
      ) : null}
    </div>
  );
}
