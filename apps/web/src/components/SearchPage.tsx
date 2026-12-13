import { useEffect, useState } from 'react';
import { api, type NewQueueItem, type OpenTarget, type SearchType, type Track } from '../api';
import { Empty, ErrorState, Loader, Section, useAsync } from '../ui';
import { AlbumGrid, ArtistGrid, PlaylistGrid } from './MediaGrid';
import { TrackList } from './TrackList';

export interface SearchPageProps {
  query: string;
  open: (target: OpenTarget) => void;
  onDownload: (items: NewQueueItem[]) => void;
  onPlay: (tracks: Track[], index: number) => void;
}

const TABS: { key: SearchType; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'track', label: 'Tracks' },
  { key: 'album', label: 'Albums' },
  { key: 'artist', label: 'Artists' },
  { key: 'playlist', label: 'Playlists' },
];

export function SearchPage({ query, open, onDownload, onPlay }: SearchPageProps) {
  const [type, setType] = useState<SearchType>('all');
  const results = useAsync(() => api.search(query, type), [query, type]);

  useEffect(() => {
    setType('all');
  }, [query]);

  const total = results.data
    ? results.data.tracks.length +
      results.data.albums.length +
      results.data.artists.length +
      results.data.playlists.length
    : 0;

  return (
    <div className="page">
      <div className="page-heading">
        <span className="eyebrow">Search results</span>
        <h1>{query}</h1>
      </div>

      <div className="tabs" role="tablist" aria-label="Search result types">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            className={`tab ${type === tab.key ? 'is-active' : ''}`}
            type="button"
            role="tab"
            aria-selected={type === tab.key}
            onClick={() => setType(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {results.loading ? <Loader label="Searching Deezer…" /> : null}
      {results.error ? <ErrorState message={results.error} onRetry={results.reload} /> : null}
      {results.data ? (
        total === 0 ? (
          <Empty>No results for “{query}”. Try another spelling.</Empty>
        ) : (
          <>
            {results.data.tracks.length > 0 ? (
              <Section title={type === 'all' ? 'Tracks' : `${results.data.tracks.length} tracks`}>
                <TrackList
                  tracks={results.data.tracks}
                  onDownload={onDownload}
                  onPlay={onPlay}
                  onOpenArtist={(id) => open({ kind: 'artist', id })}
                  onOpenAlbum={(id) => open({ kind: 'album', id })}
                />
              </Section>
            ) : null}

            {results.data.albums.length > 0 ? (
              <Section title="Albums">
                <AlbumGrid albums={results.data.albums} onOpen={(id) => open({ kind: 'album', id })} onDownload={onDownload} />
              </Section>
            ) : null}

            {results.data.artists.length > 0 ? (
              <Section title="Artists">
                <ArtistGrid artists={results.data.artists} onOpen={(id) => open({ kind: 'artist', id })} onDownload={onDownload} />
              </Section>
            ) : null}

            {results.data.playlists.length > 0 ? (
              <Section title="Playlists">
                <PlaylistGrid
                  playlists={results.data.playlists}
                  onOpen={(id) => open({ kind: 'playlist', id })}
                  onDownload={onDownload}
                />
              </Section>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}
