export type NavKey = 'charts' | 'search' | 'playlists' | 'library';

export interface SidebarProps {
  active: NavKey;
  onNavigate: (key: 'charts' | 'playlists' | 'library') => void;
  onToggleQueue: () => void;
  queueCount: number;
}

export function Sidebar({ active, onNavigate, onToggleQueue, queueCount }: SidebarProps) {
  return (
    <aside className="sidebar" aria-label="Library">
      <div className="sidebar-group">
        <p className="sidebar-heading">Deezer</p>
        <nav className="nav">
          <button
            className={`nav-item ${active === 'charts' ? 'is-active' : ''}`}
            type="button"
            onClick={() => onNavigate('charts')}
          >
            <span aria-hidden="true">★</span> Charts
          </button>
          <button
            className={`nav-item ${active === 'playlists' ? 'is-active' : ''}`}
            type="button"
            onClick={() => onNavigate('playlists')}
          >
            <span aria-hidden="true">≡</span> My playlists
          </button>
        </nav>
      </div>

      <div className="sidebar-group">
        <p className="sidebar-heading">Library</p>
        <nav className="nav">
          <button
            className={`nav-item ${active === 'library' ? 'is-active' : ''}`}
            type="button"
            onClick={() => onNavigate('library')}
          >
            <span aria-hidden="true">♪</span> My music
          </button>
          <button className="nav-item" type="button" onClick={onToggleQueue}>
            <span aria-hidden="true">↓</span> Downloads
            {queueCount > 0 ? <span className="nav-count">{queueCount}</span> : null}
          </button>
        </nav>
      </div>
    </aside>
  );
}
