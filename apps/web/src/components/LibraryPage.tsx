import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText, type LibrarySnapshot, type LibraryTrack } from '../api';
import { fromLibraryTrack, usePlayer } from '../player';
import {
  Cover,
  Empty,
  Equalizer,
  ErrorState,
  Loader,
  PlayIcon,
  formatDuration,
  formatLongDuration,
} from '../ui';

export interface LibraryPageProps {
  /** Starts the whole list at this row. */
  onPlay: (tracks: LibraryTrack[], index: number) => void;
  /** Changes when a download finishes, so the list reloads. */
  refreshKey: number;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function shuffled(tracks: LibraryTrack[]): LibraryTrack[] {
  const copy = [...tracks];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(Math.random() * (index + 1));
    const value = copy[index] as LibraryTrack;
    copy[index] = copy[pick] as LibraryTrack;
    copy[pick] = value;
  }
  return copy;
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
      <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function LibraryPage({ onPlay, refreshKey }: LibraryPageProps) {
  const { current, playing, addToQueue } = usePlayer();
  const [data, setData] = useState<LibrarySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [rescanning, setRescanning] = useState(false);
  const [query, setQuery] = useState('');
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    setLoading(true);
    api
      .library()
      .then((snapshot) => {
        if (!activeRef.current) return;
        setData(snapshot);
        setError(null);
      })
      .catch((loadError: unknown) => {
        if (activeRef.current) setError(errorText(loadError));
      })
      .finally(() => {
        if (activeRef.current) setLoading(false);
      });
    return () => {
      activeRef.current = false;
    };
  }, [refreshKey]);

  const all = data?.tracks ?? [];

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return all;
    return all.filter((track) =>
      `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(needle),
    );
  }, [all, query]);

  const rescan = async (): Promise<void> => {
    setRescanning(true);
    try {
      setData(await api.rescanLibrary());
      setError(null);
    } catch (scanError) {
      setError(errorText(scanError));
    } finally {
      setRescanning(false);
    }
  };

  const totalSeconds = all.reduce((sum, track) => sum + track.duration, 0);
  const summary =
    all.length === 0
      ? 'Tracks you download appear here.'
      : `${all.length} tracks · ${formatLongDuration(totalSeconds)} · ${formatSize(data?.totalBytes ?? 0)}`;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Library</h1>
          <p className="muted">{summary}</p>
        </div>
        <div className="library-actions">
          <button
            className="button primary"
            type="button"
            disabled={all.length === 0}
            onClick={() => onPlay(all, 0)}
          >
            Play all
          </button>
          <button
            className="button"
            type="button"
            disabled={all.length === 0}
            onClick={() => onPlay(shuffled(all), 0)}
          >
            Shuffle
          </button>
          <button className="button ghost" type="button" disabled={rescanning} onClick={() => void rescan()}>
            {rescanning ? 'Scanning…' : 'Scan folder'}
          </button>
        </div>
      </header>

      {loading && data === null ? <Loader label="Reading your library…" /> : null}
      {error !== null ? <ErrorState message={error} onRetry={() => void rescan()} /> : null}

      {data !== null ? (
        <>
          <div className="library-toolbar">
            <input
              className="input library-search"
              type="search"
              value={query}
              placeholder="Filter by title, artist or album"
              aria-label="Filter your library"
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="muted small">
              {filtered.length === all.length ? `${all.length} in the library` : `${filtered.length} of ${all.length}`}
            </span>
          </div>

          {all.length === 0 ? (
            <Empty>
              Your library is empty. Download a track, an album or a playlist, and it appears here to play.
            </Empty>
          ) : filtered.length === 0 ? (
            <Empty>No tracks match your filter.</Empty>
          ) : (
            <ol className="track-list library-list">
              {filtered.map((track, index) => (
                <li
                  className={`track-row library-row ${current?.id === track.id ? 'is-playing' : ''}`}
                  key={track.id}
                >
                  <button
                    className="icon-button track-play"
                    type="button"
                    title={`Play ${track.title}`}
                    aria-label={`Play ${track.title}`}
                    onClick={() => onPlay(filtered, index)}
                  >
                    <PlayIcon />
                  </button>
                  <Cover src={track.cover} alt="" className="track-cover" />
                  <div className="track-main">
                    <span className="track-title" title={track.title}>
                      {track.title}
                      {current?.id === track.id ? <Equalizer active={playing} /> : null}
                    </span>
                    <span className="track-meta">
                      {track.artist}
                      {track.year ? ` · ${track.year}` : ''}
                    </span>
                  </div>
                  <span className="library-album" title={track.album}>
                    {track.album === '' ? '—' : track.album}
                  </span>
                  <span className="track-duration">
                    {track.duration > 0 ? formatDuration(track.duration) : '—'}
                  </span>
                  <button
                    className="icon-button"
                    type="button"
                    title={`Add ${track.title} to the queue`}
                    aria-label={`Add ${track.title} to the queue`}
                    onClick={() => addToQueue([fromLibraryTrack(track)])}
                  >
                    <PlusIcon />
                  </button>
                </li>
              ))}
            </ol>
          )}
        </>
      ) : null}
    </div>
  );
}
